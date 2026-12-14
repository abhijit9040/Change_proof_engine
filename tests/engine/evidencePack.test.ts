import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { evaluateRelease } from '../../src/engine/evaluate';
import { APP_BUILD, buildEvidencePack } from '../../src/engine/evidencePack';
import type { ChangeRecord } from '../../src/engine/types';
import {
  cleanChange,
  enrichmentFailedChange,
  linksFailedChange,
  releasedFutureCtx,
  selfApprovedChange,
  unreleasedCtx,
} from '../fixtures/changes';

describe('buildEvidencePack', () => {
  it('14. is deterministic, escapes pipes, lists every non-pass finding, and uses injected generatedAt', () => {
    const pipedFail: ChangeRecord = {
      ...selfApprovedChange,
      key: 'CPDEMO-2',
    };
    const report = evaluateRelease(
      [cleanChange, pipedFail, linksFailedChange],
      {
        versionName: 'v1.0 | RC1',
        released: true,
        releaseDate: '2026-12-10',
      },
    );

    // Inject a pipe into a finding reason copy to guarantee table pipe escaping is tested directly
    const reportWithPipeReason = {
      ...report,
      findings: report.findings.map((f) =>
        f.changeKey === 'CPDEMO-2' && f.control === 'REVIEWER'
          ? { ...f, reason: 'self-approval | author == approver\nneeds second reviewer' }
          : f,
      ),
      matrix: {
        ...report.matrix,
        'CPDEMO-2': {
          ...report.matrix['CPDEMO-2'],
          REVIEWER: {
            ...report.matrix['CPDEMO-2'].REVIEWER,
            reason: 'self-approval | author == approver\nneeds second reviewer',
          },
        },
      },
    };

    const generatedAt = '2026-12-06T12:00:00.000Z';
    const packA = buildEvidencePack(reportWithPipeReason, { ...releasedFutureCtx, versionName: 'v1.0 | RC1' }, { generatedAt });
    const packB = buildEvidencePack(reportWithPipeReason, { ...releasedFutureCtx, versionName: 'v1.0 | RC1' }, { generatedAt });

    assert.equal(packA.markdown, packB.markdown);
    assert.deepEqual(packA.json, packB.json);

    assert.ok(packA.markdown.startsWith('# ProofPack Evidence Pack: v1.0 | RC1\n'));
    assert.ok(packA.markdown.includes(generatedAt));
    assert.ok(packA.markdown.includes('NOT READY'));
    assert.ok(packA.markdown.includes('Control checks: pass=10, fail=1, unknown=1, na=0'));
    assert.ok(packA.markdown.includes('unknown means not verifiable from available data'));
    assert.ok(packA.markdown.includes('self-approval \\| author == approver needs second reviewer'));

    // Every fail/unknown finding appears in the gap list and json.gaps
    const nonPass = reportWithPipeReason.findings.filter(
      (f) => f.status === 'fail' || f.status === 'unknown',
    );
    assert.equal(packA.json.gaps.length, nonPass.length);
    for (const gap of nonPass) {
      assert.ok(
        packA.markdown.includes(`${gap.changeKey}`) && packA.markdown.includes(`${gap.control}`),
        `Expected gap ${gap.changeKey} ${gap.control} in markdown`,
      );
      for (const c of gap.citations) {
        assert.ok(
          packA.markdown.includes(`${c.label} (${c.keyOrUrl})`),
          `Expected citation formatted as "label (keyOrUrl)" for ${gap.changeKey}:${gap.control}`,
        );
      }
    }
  });

  it('excludes na findings from Gaps and emits a single Not applicable summary line', () => {
    const report = evaluateRelease([cleanChange], unreleasedCtx);
    const pack = buildEvidencePack(report, unreleasedCtx, { generatedAt: '2026-12-06T00:00:00Z' });
    assert.equal(pack.json.gaps.length, 0);
    assert.match(pack.markdown, /_No failing or unknown gaps\._/);
    assert.match(pack.markdown, /Not applicable: 1 checks \(release unreleased\)/);
  });

  it('handles empty releases and clean releases with enrichment notes', () => {
    const emptyReport = evaluateRelease([], releasedFutureCtx);
    const emptyPack = buildEvidencePack(emptyReport, releasedFutureCtx, {
      generatedAt: '2026-12-06T00:00:00Z',
    });
    assert.match(emptyPack.markdown, /_No changes found in this release\._/);
    assert.match(emptyPack.markdown, /_No failing or unknown gaps\._/);
    assert.match(emptyPack.markdown, /no changes found in this release/);

    const enrichmentReport = evaluateRelease([enrichmentFailedChange], releasedFutureCtx);
    const enrichmentPack = buildEvidencePack(enrichmentReport, releasedFutureCtx, {
      generatedAt: '2026-12-06T00:00:00Z',
    });
    assert.equal(enrichmentPack.json.ready, true);
    assert.match(enrichmentPack.markdown, /## Notes/);
    assert.match(enrichmentPack.markdown, /enrichment source failed: confluence/);

    const gapWithNotesReport = evaluateRelease(
      [
        {
          ...selfApprovedChange,
          sources: { ...selfApprovedChange.sources, confluence: 'failed' },
        },
      ],
      releasedFutureCtx,
    );
    const gapWithNotesPack = buildEvidencePack(gapWithNotesReport, releasedFutureCtx, {
      generatedAt: '2026-12-06T00:00:00Z',
    });
    assert.match(gapWithNotesPack.markdown, /  - Notes: enrichment source failed: confluence/);
  });

  it('renders Scope line, Status column, UTC timestamps, optional baseUrl links, and Evidence details without summary', () => {
    const report = evaluateRelease([cleanChange, selfApprovedChange], releasedFutureCtx);

    const plainPack = buildEvidencePack(report, releasedFutureCtx, {
      generatedAt: '2026-12-06T12:00:00.000Z',
      changeDetails: {
        [cleanChange.key]: {
          currentStatus: 'Approved\n' + 'S'.repeat(60) + 'TAIL',
          approvedAt: '2026-12-06T01:30:00+05:30',
          transition: 'In Review>Approved',
        },
      },
    });
    assert.match(
      plainPack.markdown,
      /\*\*Scope:\*\* Checks cover Jira status transitions and linked test-evidence issues only\./i,
    );
    assert.match(plainPack.markdown, /\| Change \| Status \| APPROVAL \| REVIEWER \| TESTS \| ORDER \|/);
    assert.match(plainPack.markdown, /## Evidence details/);
    // +05:30 converted cleanly to UTC ...Z
    assert.match(plainPack.markdown, /2026-12-05T20:00:00\.000Z/);
    assert.equal(plainPack.markdown.includes('+05:30'), false);
    assert.match(plainPack.markdown, /In Review>Approved/);
    assert.equal(plainPack.markdown.includes('TAIL'), false);
    assert.equal(plainPack.markdown.includes(`/browse/${cleanChange.key}`), false);
    assert.equal(plainPack.markdown.includes(cleanChange.summary), false);
    assert.equal(plainPack.markdown.includes(cleanChange.authorName ?? 'UNUSED'), false);
    assert.equal(plainPack.markdown.includes(cleanChange.approverName ?? 'UNUSED'), false);

    const linkedPackA = buildEvidencePack(report, releasedFutureCtx, {
      generatedAt: '2026-12-06T12:00:00.000Z',
      baseUrl: 'https://demo.atlassian.net///',
      changeDetails: {
        [cleanChange.key]: {
          currentStatus: 'Done',
          approvedAt: '2026-12-05T09:15:00.000Z',
          transition: 'In Review|Pipe>Approved',
        },
      },
    });
    const linkedPackB = buildEvidencePack(report, releasedFutureCtx, {
      generatedAt: '2026-12-06T12:00:00.000Z',
      baseUrl: 'https://demo.atlassian.net/',
      changeDetails: {
        [cleanChange.key]: {
          currentStatus: 'Done',
          approvedAt: '2026-12-05T09:15:00.000Z',
          transition: 'In Review|Pipe>Approved',
        },
      },
    });
    assert.equal(linkedPackA.markdown, linkedPackB.markdown);
    assert.ok(
      linkedPackA.markdown.includes(
        `[${cleanChange.key}](https://demo.atlassian.net/browse/${cleanChange.key})`,
      ),
    );
    assert.ok(linkedPackA.markdown.includes('In Review\\|Pipe>Approved'));

    const unsafeUrlPack = buildEvidencePack(report, releasedFutureCtx, {
      generatedAt: '2026-12-06T12:00:00.000Z',
      baseUrl: 'javascript:alert(1)',
    });
    assert.equal(unsafeUrlPack.markdown.includes('javascript:'), false);

    assert.equal(APP_BUILD, 'phase-4d');
    const trimmedLines = plainPack.markdown.trimEnd().split('\n');
    assert.equal(trimmedLines[trimmedLines.length - 1], `Build: ${APP_BUILD}`);
  });
});

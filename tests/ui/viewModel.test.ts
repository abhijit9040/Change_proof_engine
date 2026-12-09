import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  APP_BUILD,
  buildChangesTableRows,
  buildGapsViewList,
  buildIssueBrowseHref,
  buildNotApplicableLine,
  buildReadinessBannerModel,
  isSeedConfirmationValid,
  resolveReleaseViewPhase,
  statusToLozengeAppearance,
  truncateVersionDisplay,
} from '../../src/ui/viewModel';

describe('Phase 4b UI viewModel', () => {
  it('maps engine control statuses to exact Forge UI Kit Lozenge appearances', () => {
    assert.equal(statusToLozengeAppearance('pass'), 'success');
    assert.equal(statusToLozengeAppearance('fail'), 'removed');
    assert.equal(statusToLozengeAppearance('unknown'), 'moved');
    assert.equal(statusToLozengeAppearance('na'), 'default');
  });

  it('truncates version names cleanly for display and collapses control chars/whitespace', () => {
    assert.equal(truncateVersionDisplay('probe-1.0'), 'probe-1.0');
    const truncated = truncateVersionDisplay('v' + 'a'.repeat(120));
    assert.equal(truncated.length, 50);
    assert.ok(truncated.endsWith('...'));
    assert.equal(truncateVersionDisplay('v1.0\n  \t  beta\x07'), 'v1.0 beta');
  });

  it('builds readiness banner models for ready and not-ready states with counts', () => {
    const readyBanner = buildReadinessBannerModel({
      versionName: 'demo-clean-1.0',
      released: true,
      releaseDate: '2026-12-12',
      ready: true,
      truncated: false,
      counts: { pass: 12, fail: 0, unknown: 0, na: 0 },
    });
    assert.equal(readyBanner.appearance, 'success');
    assert.match(readyBanner.title, /Ready/);
    assert.match(readyBanner.countsText, /pass=12, fail=0, unknown=0, na=0/);

    const failBanner = buildReadinessBannerModel({
      versionName: 'v' + 'x'.repeat(80),
      released: false,
      ready: false,
      truncated: true,
      counts: { pass: 2, fail: 1, unknown: 1, na: 0 },
    });
    assert.equal(failBanner.appearance, 'warning');
    assert.match(failBanner.title, /Not ready/);
    assert.equal(failBanner.truncated, true);
    assert.ok(failBanner.displayVersion.length <= 50);
  });

  it('builds naturally sorted change table rows with Status column, /browse links, and lozenges', () => {
    const rows = buildChangesTableRows(
      {
        'CPDEM-10': {
          APPROVAL: { status: 'pass', reason: 'approved' },
          REVIEWER: { status: 'fail', reason: 'self-approved' },
          TESTS: { status: 'pass', reason: 'test-evidence linked' },
          ORDER: { status: 'na', reason: 'unreleased' },
        },
        'CPDEM-2': {
          APPROVAL: { status: 'pass', reason: 'approved' },
          REVIEWER: { status: 'pass', reason: 'distinct reviewer' },
          TESTS: { status: 'unknown', reason: 'links unavailable' },
          ORDER: { status: 'na', reason: 'unreleased' },
        },
      },
      {
        'CPDEM-10': 'Approved',
        'CPDEM-2': 'In Review',
      },
    );

    assert.deepEqual(
      rows.map((r) => r.issueKey),
      ['CPDEM-2', 'CPDEM-10'],
    );
    assert.equal(rows[0].currentStatus, 'In Review');
    assert.equal(rows[1].currentStatus, 'Approved');
    assert.equal(rows[0].issueHref, '/browse/CPDEM-2');
    assert.equal(rows[0].cells.TESTS.appearance, 'moved');
    assert.equal(rows[1].cells.REVIEWER.appearance, 'removed');
    assert.equal(rows[1].cells.ORDER.appearance, 'default');
    assert.equal(buildIssueBrowseHref('javascript:evil'), '#');
  });

  it('filters Gaps to fail/unknown only, collapses na into one line, and handles zero gaps + view phases', () => {
    assert.equal(APP_BUILD, 'phase-4d');

    const gaps = buildGapsViewList([
      {
        changeKey: 'CPDEM-1',
        control: 'REVIEWER',
        status: 'fail',
        reason: 'author == approver',
        remediation: 'A person other than the author must approve the change',
      },
      {
        changeKey: 'CPDEM-2',
        control: 'TESTS',
        status: 'unknown',
        reason: 'links failed',
        remediation: 'Required data could not be read; re-run or check permissions',
      },
      {
        changeKey: 'CPDEM-1',
        control: 'ORDER',
        status: 'na',
        reason: 'release unreleased',
        remediation: 'Should be filtered out',
      },
    ]);
    assert.equal(gaps.length, 2);
    assert.deepEqual(
      gaps.map((g) => g.status),
      ['fail', 'unknown'],
    );
    assert.equal(gaps[0].issueHref, '/browse/CPDEM-1');

    const zeroGaps = buildGapsViewList([
      {
        changeKey: 'CPDEM-1',
        control: 'ORDER',
        status: 'na',
        reason: 'release unreleased',
        remediation: 'Should be filtered out',
      },
    ]);
    assert.equal(zeroGaps.length, 0);

    assert.equal(
      buildNotApplicableLine({ pass: 3, fail: 0, unknown: 0, na: 2 }),
      'Not applicable: 2 checks (release unreleased)',
    );
    assert.equal(buildNotApplicableLine({ pass: 4, fail: 0, unknown: 0, na: 0 }), null);

    assert.equal(
      resolveReleaseViewPhase({
        loadingReleases: false,
        loadingEvaluation: true,
        releasesError: null,
        evalError: null,
        selectedVersion: 'v1.0',
        changeCount: 0,
      }).kind,
      'loading',
    );
    assert.equal(
      resolveReleaseViewPhase({
        loadingReleases: false,
        loadingEvaluation: false,
        releasesError: 'boom',
        evalError: null,
        selectedVersion: '',
        changeCount: 0,
      }).kind,
      'error',
    );
    assert.deepEqual(
      resolveReleaseViewPhase({
        loadingReleases: false,
        loadingEvaluation: false,
        releasesError: null,
        evalError: null,
        selectedVersion: '',
        changeCount: 0,
      }),
      { kind: 'initial', message: 'Select a release' },
    );
    assert.deepEqual(
      resolveReleaseViewPhase({
        loadingReleases: false,
        loadingEvaluation: false,
        releasesError: null,
        evalError: null,
        selectedVersion: 'empty-1.0',
        changeCount: 0,
      }),
      { kind: 'empty', message: 'No issues have this Fix version' },
    );
    assert.equal(
      resolveReleaseViewPhase({
        loadingReleases: false,
        loadingEvaluation: false,
        releasesError: null,
        evalError: null,
        selectedVersion: 'demo-clean-1.0',
        changeCount: 3,
      }).kind,
      'ready',
    );

    assert.equal(isSeedConfirmationValid('CPDEM', 'CPDEM'), true);
    assert.equal(isSeedConfirmationValid('  CPDEM ', 'CPDEM'), true);
    assert.equal(isSeedConfirmationValid('cpdem', 'CPDEM'), false);
    assert.equal(isSeedConfirmationValid('', 'CPDEM'), false);
    assert.equal(isSeedConfirmationValid('', ''), false);
  });
});

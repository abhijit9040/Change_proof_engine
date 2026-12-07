import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  APPROVED_STATUSES,
  TEST_LABEL,
  checkApproval,
  checkOrder,
  checkReviewer,
  checkTests,
} from '../../src/engine/controls.ts';
import type { ChangeRecord, Finding, ReleaseContext } from '../../src/engine/types.ts';
import {
  allFixtureChanges,
  changelogFailedChange,
  cleanChange,
  enrichmentFailedChange,
  incompleteTestLinksChange,
  issueFailedChange,
  linksFailedChange,
  missingAuthorChange,
  noApprovalTransitionChange,
  noLinkedIssuesChange,
  releasedFutureCtx,
  releasedMissingDateCtx,
  selfApprovedChange,
  unreleasedCtx,
} from '../fixtures/changes.ts';

function assertFindingInvariants(finding: Finding, change: ChangeRecord): void {
  if (finding.status === 'pass') {
    assert.ok(
      finding.citations.length >= 1,
      `Expected >= 1 citation for passing finding ${finding.changeKey}:${finding.control}`,
    );
  }
  if (finding.citations.length === 0) {
    assert.ok(
      typeof finding.noSourceReason === 'string' && finding.noSourceReason.trim().length > 0,
      `Expected non-empty noSourceReason when citations are empty for ${finding.changeKey}:${finding.control}`,
    );
  }

  const requiredFailed =
    (finding.control === 'APPROVAL' && change.sources.changelog === 'failed') ||
    (finding.control === 'REVIEWER' &&
      (change.sources.issue === 'failed' || change.sources.changelog === 'failed')) ||
    (finding.control === 'TESTS' && change.sources.links === 'failed') ||
    (finding.control === 'ORDER' && change.sources.changelog === 'failed');

  if (requiredFailed) {
    assert.notEqual(
      finding.status,
      'pass',
      `Control ${finding.control} returned pass despite failed required source`,
    );
  }
}

describe('controls', () => {
  it('exposes spec constants', () => {
    assert.deepEqual(APPROVED_STATUSES, ['Approved']);
    assert.equal(TEST_LABEL, 'test-evidence');
  });

  it('1. clean change passes all 4 controls with releaseDate 3+ days after approval', () => {
    const approval = checkApproval(cleanChange);
    const reviewer = checkReviewer(cleanChange);
    const tests = checkTests(cleanChange);
    const order = checkOrder(cleanChange, releasedFutureCtx);

    assert.equal(approval.status, 'pass');
    assert.equal(reviewer.status, 'pass');
    assert.equal(tests.status, 'pass');
    assert.equal(order.status, 'pass');
  });

  it('2. self-approval fails REVIEWER', () => {
    const reviewer = checkReviewer(selfApprovedChange);
    assert.equal(reviewer.status, 'fail');
    assert.match(reviewer.reason, /self-approval/i);
  });

  it('3. no approval transition with ok changelog fails APPROVAL and REVIEWER', () => {
    const approval = checkApproval(noApprovalTransitionChange);
    assert.equal(approval.status, 'fail');
    assert.equal(approval.reason, 'no transition into an approved status found');

    const reviewer = checkReviewer(noApprovalTransitionChange);
    assert.equal(reviewer.status, 'fail');
    assert.equal(reviewer.reason, 'no approver recorded');
  });

  it('3b. transition to non-approved status fails APPROVAL and names transition target', () => {
    const nonApproved: ChangeRecord = {
      ...cleanChange,
      approvalTransition: { from: 'To Do', to: 'In Review' },
    };
    const approval = checkApproval(nonApproved);
    assert.equal(approval.status, 'fail');
    assert.match(approval.reason, /In Review/);
  });

  it('3c. approved-status matching is trimmed and case-insensitive and rejects partial matches', () => {
    const lowerApproved = checkApproval({
      ...cleanChange,
      approvalTransition: { from: 'In Review', to: 'approved' },
    });
    assert.equal(lowerApproved.status, 'pass');

    const paddedApproved = checkApproval({
      ...cleanChange,
      approvalTransition: { from: 'In Review', to: ' Approved ' },
    });
    assert.equal(paddedApproved.status, 'pass');

    const partialApprove = checkApproval({
      ...cleanChange,
      approvalTransition: { from: 'In Review', to: 'Approve' },
    });
    assert.equal(partialApprove.status, 'fail');
    assert.match(partialApprove.reason, /Approve/);

    assert.equal(
      checkOrder(
        { ...cleanChange, approvalTransition: { from: 'In Review', to: ' Approved ' } },
        releasedFutureCtx,
      ).status,
      'pass',
    );
    assert.equal(
      checkOrder(
        { ...cleanChange, approvalTransition: { from: 'In Review', to: 'Approve' } },
        releasedFutureCtx,
      ).status,
      'unknown',
    );
  });

  it('4. changelog failed makes APPROVAL, REVIEWER, ORDER unknown while TESTS still stands', () => {
    const approval = checkApproval(changelogFailedChange);
    const reviewer = checkReviewer(changelogFailedChange);
    const order = checkOrder(changelogFailedChange, releasedFutureCtx);
    const tests = checkTests(changelogFailedChange);

    assert.equal(approval.status, 'unknown');
    assert.equal(reviewer.status, 'unknown');
    assert.equal(order.status, 'unknown');
    assert.equal(tests.status, 'pass');
  });

  it('4b. changelog failed still yields unknown if positive fields happened to be populated', () => {
    const poisoned: ChangeRecord = {
      ...cleanChange,
      sources: { ...cleanChange.sources, changelog: 'failed' },
    };
    assert.equal(checkApproval(poisoned).status, 'unknown');
    assert.equal(checkReviewer(poisoned).status, 'unknown');
    assert.equal(checkOrder(poisoned, releasedFutureCtx).status, 'unknown');
  });

  it('4c. issue failed or missing author yields unknown for REVIEWER', () => {
    assert.equal(checkReviewer(issueFailedChange).status, 'unknown');
    assert.equal(checkReviewer(missingAuthorChange).status, 'unknown');
    assert.equal(checkApproval(issueFailedChange).status, 'pass');
  });

  it('5. links failed makes TESTS unknown and leaves others unaffected', () => {
    assert.equal(checkTests(linksFailedChange).status, 'unknown');
    assert.equal(checkApproval(linksFailedChange).status, 'pass');
    assert.equal(checkReviewer(linksFailedChange).status, 'pass');
    assert.equal(checkOrder(linksFailedChange, releasedFutureCtx).status, 'pass');
  });

  it('6. no test-evidence links vs test-evidence links not Done fail with distinct reasons', () => {
    const noLinks = checkTests(noLinkedIssuesChange);
    const notDone = checkTests(incompleteTestLinksChange);

    assert.equal(noLinks.status, 'fail');
    assert.equal(notDone.status, 'fail');
    assert.notEqual(noLinks.reason, notDone.reason);
    assert.match(noLinks.reason, /no test-evidence links/i);
    assert.match(notDone.reason, /not Done/i);
  });

  it('7. ORDER handles dayDiff -3, -2, -1, 0, +1, +2, +3 and na for released=false', () => {
    const releaseCtx: ReleaseContext = {
      versionName: 'v1.0.0',
      released: true,
      releaseDate: '2026-12-10',
    };

    const cases: Array<{ approvedAt: string; expected: 'pass' | 'fail' | 'unknown'; reason?: string }> = [
      { approvedAt: '2026-12-07T12:00:00Z', expected: 'pass' }, // -3
      { approvedAt: '2026-12-08T12:00:00Z', expected: 'pass' }, // -2
      {
        approvedAt: '2026-12-09T12:00:00Z',
        expected: 'unknown',
        reason: 'within 1 day: release time and timezone not recorded',
      }, // -1
      {
        approvedAt: '2026-12-10T12:00:00Z',
        expected: 'unknown',
        reason: 'within 1 day: release time and timezone not recorded',
      }, // 0
      {
        approvedAt: '2026-12-11T12:00:00Z',
        expected: 'unknown',
        reason: 'within 1 day: release time and timezone not recorded',
      }, // +1
      { approvedAt: '2026-12-12T12:00:00Z', expected: 'fail' }, // +2
      { approvedAt: '2026-12-13T12:00:00Z', expected: 'fail' }, // +3
    ];

    for (const tc of cases) {
      const finding = checkOrder({ ...cleanChange, approvedAt: tc.approvedAt }, releaseCtx);
      assert.equal(finding.status, tc.expected, `Failed for ${tc.approvedAt}`);
      if (tc.reason) {
        assert.equal(finding.reason, tc.reason);
      }
    }

    const unreleased = checkOrder(changelogFailedChange, unreleasedCtx);
    assert.equal(unreleased.status, 'na');
  });

  it('8. released=true with missing or invalid releaseDate gives unknown', () => {
    assert.equal(checkOrder(cleanChange, releasedMissingDateCtx).status, 'unknown');
    assert.equal(
      checkOrder(cleanChange, { versionName: 'v1', released: true, releaseDate: '2026-02-30' }).status,
      'unknown',
    );
    assert.equal(
      checkOrder(cleanChange, { versionName: 'v1', released: true, releaseDate: '2026-12-10T00:00:00Z' })
        .status,
      'unknown',
    );
  });

  it('9. parses Z, +05:30, +0530 and rejects malformed or impossible dates without throwing', () => {
    const releaseCtx: ReleaseContext = {
      versionName: 'v1.0.0',
      released: true,
      releaseDate: '2026-12-10',
    };

    for (const validTs of [
      '2026-12-08T10:15:30Z',
      '2026-12-08T10:15:30.000+05:30',
      '2026-12-08T10:15:30.000+0530',
      '2026-12-08T01:00:00-05:00',
    ]) {
      const res = checkOrder({ ...cleanChange, approvedAt: validTs }, releaseCtx);
      assert.equal(res.status, 'pass', `Expected valid timestamp to pass: ${validTs}`);
    }

    // Leap year Feb 29 vs non-leap century Feb 29
    assert.equal(
      checkOrder(
        { ...cleanChange, approvedAt: '2024-02-29T12:00:00Z' },
        { versionName: 'v-leap', released: true, releaseDate: '2024-03-02' },
      ).status,
      'pass',
    );
    assert.equal(
      checkOrder(
        { ...cleanChange, approvedAt: '2100-02-29T12:00:00Z' },
        { versionName: 'v-nonleap', released: true, releaseDate: '2100-03-02' },
      ).status,
      'unknown',
    );

    for (const invalidTs of [
      'not-a-date',
      '2026-02-30T10:00:00Z',
      '2025-02-29T10:00:00Z',
      '2026-13-01T10:00:00Z',
      '2026-00-10T10:00:00Z',
      '2026-12-08T24:00:00Z',
      '2026-12-08T10:60:00Z',
      '2026-12-08T10:00:60Z',
      '2026-12-08T10:00:00+2500',
      '2026-12-08T10:00:00+0560',
      '',
    ]) {
      const res = checkOrder({ ...cleanChange, approvedAt: invalidTs }, releaseCtx);
      assert.equal(res.status, 'unknown', `Expected invalid timestamp to be unknown: ${invalidTs}`);
    }

    // checkApproval and checkOrder without explicit approvalTransition still pass when approvedAt & approverAccountId exist
    const minimalChange = { ...cleanChange, approvalTransition: undefined };
    assert.equal(checkApproval(minimalChange).status, 'pass');
    assert.equal(checkOrder(minimalChange, releaseCtx).status, 'pass');
  });

  it('10. IST timestamp just after midnight lands on the previous UTC calendar date', () => {
    // 2026-12-09T01:00:00.000+0530 == 2026-12-08T19:30:00Z -> UTC date 2026-12-08 (-2 days vs 2026-12-10)
    const releaseCtx: ReleaseContext = {
      versionName: 'v1.0.0',
      released: true,
      releaseDate: '2026-12-10',
    };
    const res = checkOrder(
      { ...cleanChange, approvedAt: '2026-12-09T01:00:00.000+0530' },
      releaseCtx,
    );
    assert.equal(res.status, 'pass');
  });

  it('11. confluence or graph failed leaves control status unchanged and adds a note', () => {
    const findings = [
      checkApproval(enrichmentFailedChange),
      checkReviewer(enrichmentFailedChange),
      checkTests(enrichmentFailedChange),
      checkOrder(enrichmentFailedChange, releasedFutureCtx),
    ];
    for (const finding of findings) {
      assert.equal(finding.status, 'pass');
      assert.ok(finding.notes.some((n) => /confluence/i.test(n)));
      assert.ok(finding.notes.some((n) => /graph/i.test(n)));
    }
  });

  it('15. enforces invariants across all fixture changes and contexts', () => {
    const contexts = [releasedFutureCtx, unreleasedCtx, releasedMissingDateCtx];
    for (const ctx of contexts) {
      for (const change of allFixtureChanges) {
        const findings = [
          checkApproval(change),
          checkReviewer(change),
          checkTests(change),
          checkOrder(change, ctx),
        ];
        for (const f of findings) {
          assertFindingInvariants(f, change);
        }
      }
    }
  });
});

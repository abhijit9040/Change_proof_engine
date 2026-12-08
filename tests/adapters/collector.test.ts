import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { collectChange, type RawChangeInput } from '../../src/adapters/collector';
import { evaluateRelease } from '../../src/engine/evaluate';
import {
  rawCleanChange,
  rawReapprovedChange,
  rawRevokedChange,
  rawSelfApprovedChange,
} from '../fixtures/jiraRaw';

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const prop of Object.values(value as Record<string, unknown>)) {
      deepFreeze(prop);
    }
  }
  return value;
}

describe('collectChange', () => {
  it('maps a clean Jira change approved once without mutating input', () => {
    const frozen = deepFreeze(structuredClone(rawCleanChange));
    const { record, notes } = collectChange(frozen);

    assert.deepEqual(notes, []);
    assert.equal(record.key, 'CPDEMO-1');
    assert.equal(record.summary, 'Implement audit log export');
    assert.equal(record.authorAccountId, 'acc-author-1');
    assert.equal(record.authorName, 'Alice Author');
    assert.equal(record.approverAccountId, 'acc-approver-2');
    assert.equal(record.approverName, 'Bob Approver');
    assert.equal(record.approvedAt, '2026-12-06T10:15:30.000+0530');
    assert.deepEqual(record.approvalTransition, { from: 'In Review', to: 'Approved' });
    assert.deepEqual(record.linkedIssues, [
      { key: 'CPDEMO-101', labels: ['test-evidence', 'regression'], statusCategory: 'done' },
    ]);
    assert.deepEqual(record.sources, {
      issue: 'ok',
      changelog: 'ok',
      links: 'ok',
      confluence: 'ok',
      graph: 'ok',
    });
  });

  it('picks latest approval when approved, reopened, and re-approved', () => {
    const { record, notes } = collectChange(rawReapprovedChange);
    assert.deepEqual(notes, []);
    assert.equal(record.approverAccountId, 'acc-approver-2');
    assert.equal(record.approverName, 'Second Approver');
    assert.equal(record.approvedAt, '2026-12-06T12:00:00.000+0000');
    assert.deepEqual(record.approvalTransition, { from: 'In Review', to: ' approved ' });
  });

  it('revokes approval when a later status transition moves to a non-approved status', () => {
    const { record, notes } = collectChange(rawRevokedChange);
    assert.equal(record.approvedAt, undefined);
    assert.equal(record.approverAccountId, undefined);
    assert.equal(record.approverName, undefined);
    assert.equal(record.approvalTransition, undefined);
    assert.ok(notes.includes('approval revoked by later transition to In Review'));
  });

  it('handles no status transitions at all and ignores non-status changelog items', () => {
    const input: RawChangeInput = {
      issue: { key: 'CPDEMO-5', fields: { summary: 'Only summary edited', assignee: { accountId: 'a1' } } },
      changelog: {
        complete: true,
        values: [
          {
            created: '2026-12-06T10:00:00.000+0000',
            author: { accountId: 'a1' },
            items: [{ field: 'summary', fromString: 'Old', toString: 'New' }],
          },
        ],
      },
      linkedIssues: [],
    };
    const { record, notes } = collectChange(input);
    assert.deepEqual(notes, []);
    assert.equal(record.approvedAt, undefined);
    assert.equal(record.approverAccountId, undefined);
    assert.equal(record.approvalTransition, undefined);
  });

  it('sorts out-of-order changelog entries ascending by created timestamp', () => {
    const input: RawChangeInput = {
      issue: { key: 'CPDEMO-6', fields: { assignee: { accountId: 'a1' } } },
      changelog: {
        complete: true,
        values: [
          {
            created: '2026-12-06T12:00:00.000Z',
            author: { accountId: 'approver-late' },
            items: [{ field: 'status', fromString: 'In Review', toString: 'Approved' }],
          },
          {
            created: '2026-12-04T12:00:00.000Z',
            author: { accountId: 'approver-early' },
            items: [{ field: 'status', fromString: 'To Do', toString: 'Approved' }],
          },
        ],
      },
      linkedIssues: [],
    };
    const { record } = collectChange(input);
    assert.equal(record.approverAccountId, 'approver-late');
    assert.equal(record.approvedAt, '2026-12-06T12:00:00.000Z');
  });

  it('preserves self-approval for the engine to evaluate', () => {
    const { record } = collectChange(rawSelfApprovedChange);
    assert.equal(record.authorAccountId, 'acc-same-1');
    assert.equal(record.approverAccountId, 'acc-same-1');
  });

  it('falls back to reporter when assignee is null and leaves undefined when both are null', () => {
    const reporterOnly = collectChange({
      issue: {
        key: 'CPDEMO-7',
        fields: {
          assignee: null,
          reporter: { accountId: 'rep-1', displayName: 'Reporter One' },
        },
      },
      changelog: { complete: true, values: [] },
      linkedIssues: [],
    });
    assert.equal(reporterOnly.record.authorAccountId, 'rep-1');
    assert.equal(reporterOnly.record.authorName, 'Reporter One');

    const neither = collectChange({
      issue: {
        key: 'CPDEMO-8',
        fields: { assignee: null, reporter: null },
      },
      changelog: { complete: true, values: [] },
      linkedIssues: [],
    });
    assert.equal(neither.record.authorAccountId, undefined);
    assert.equal(neither.record.authorName, undefined);
  });

  it('marks sources failed when issue is null, changelog is null or incomplete, or linkedIssues is null', () => {
    const issueFailed = collectChange({
      issue: null,
      changelog: { complete: true, values: [] },
      linkedIssues: [],
    });
    assert.equal(issueFailed.record.sources.issue, 'failed');
    assert.equal(issueFailed.record.authorAccountId, undefined);

    const incompleteChangelog = collectChange({
      issue: { key: 'CPDEMO-9', fields: {} },
      changelog: {
        complete: false,
        values: [
          {
            created: '2026-12-06T10:00:00.000Z',
            author: { accountId: 'approver-1' },
            items: [{ field: 'status', fromString: 'In Review', toString: 'Approved' }],
          },
        ],
      },
      linkedIssues: [],
    });
    assert.equal(incompleteChangelog.record.sources.changelog, 'failed');
    assert.equal(incompleteChangelog.record.approvedAt, undefined);

    const nullChangelog = collectChange({
      issue: { key: 'CPDEMO-9b', fields: {} },
      changelog: null,
      linkedIssues: [],
    });
    assert.equal(nullChangelog.record.sources.changelog, 'failed');

    const nullLinks = collectChange({
      issue: { key: 'CPDEMO-10', fields: {} },
      changelog: { complete: true, values: [] },
      linkedIssues: null,
      confluenceOk: false,
      graphOk: undefined,
    });
    assert.equal(nullLinks.record.sources.links, 'failed');
    assert.deepEqual(nullLinks.record.linkedIssues, []);
    assert.equal(nullLinks.record.sources.confluence, 'failed');
    assert.equal(nullLinks.record.sources.graph, 'not_requested');
  });

  it('maps statusCategoryKey variants to engine statusCategory values', () => {
    const { record } = collectChange({
      issue: { key: 'CPDEMO-11', fields: {} },
      changelog: { complete: true, values: [] },
      linkedIssues: [
        { key: 'L-1', labels: ['test-evidence'], statusCategoryKey: 'done' },
        { key: 'L-2', labels: ['test-evidence'], statusCategoryKey: 'new' },
        { key: 'L-3', labels: ['test-evidence'], statusCategoryKey: 'indeterminate' },
        { key: 'L-4', labels: ['a'], statusCategoryKey: 'custom-weird' },
        { key: 'L-5', labels: [] },
      ],
    });
    assert.deepEqual(
      record.linkedIssues.map((l) => l.statusCategory),
      ['done', 'new', 'indeterminate', 'unknown', 'unknown'],
    );
  });

  it('orders IST timestamps across midnight by true UTC instant, not lexical string', () => {
    // 2026-12-09T23:30:00.000+0530 == 2026-12-09T18:00:00.000Z (EARLIER)
    // 2026-12-09T19:00:00.000Z     == 2026-12-09T19:00:00.000Z (LATER, revokes approval!)
    const revokedByUtcOrder = collectChange({
      issue: { key: 'CPDEMO-12', fields: { assignee: { accountId: 'a1' } } },
      changelog: {
        complete: true,
        values: [
          {
            created: '2026-12-09T19:00:00.000Z',
            author: { accountId: 'a1' },
            items: [{ field: 'status', fromString: 'Approved', toString: 'In Review' }],
          },
          {
            created: '2026-12-09T23:30:00.000+0530',
            author: { accountId: 'approver-2' },
            items: [{ field: 'status', fromString: 'In Review', toString: 'Approved' }],
          },
        ],
      },
      linkedIssues: [],
    });
    assert.equal(revokedByUtcOrder.record.approvedAt, undefined);
    assert.ok(
      revokedByUtcOrder.notes.includes('approval revoked by later transition to In Review'),
    );

    // Reverse: 2026-12-10T00:30:00.000+0530 == 2026-12-09T19:00:00.000Z (EARLIER)
    //          2026-12-09T20:00:00.000Z     == 2026-12-09T20:00:00.000Z (LATER, re-approves!)
    const reapprovedAcrossMidnight = collectChange({
      issue: { key: 'CPDEMO-13', fields: { assignee: { accountId: 'a1' } } },
      changelog: {
        complete: true,
        values: [
          {
            created: '2026-12-10T00:30:00.000+0530',
            author: { accountId: 'approver-1' },
            items: [{ field: 'status', fromString: 'In Review', toString: 'Approved' }],
          },
          {
            created: '2026-12-09T20:00:00.000Z',
            author: { accountId: 'approver-2' },
            items: [{ field: 'status', fromString: 'To Do', toString: 'Approved' }],
          },
        ],
      },
      linkedIssues: [],
    });
    assert.equal(reapprovedAcrossMidnight.record.approverAccountId, 'approver-2');
    assert.equal(reapprovedAcrossMidnight.record.approvedAt, '2026-12-09T20:00:00.000Z');
  });

  it('skips invalid status timestamps with a note and breaks equal-timestamp ties by input order', () => {
    const { record, notes } = collectChange({
      issue: { key: 'CPDEMO-14', fields: { assignee: { accountId: 'a1' } } },
      changelog: {
        complete: true,
        values: [
          {
            created: 'not-a-timestamp',
            author: { accountId: 'approver-bad' },
            items: [{ field: 'status', fromString: 'In Review', toString: 'Approved' }],
          },
          {
            created: '2026-12-06T10:00:00.000Z',
            author: { accountId: 'approver-first' },
            items: [{ field: 'status', fromString: 'To Do', toString: 'Approved' }],
          },
          {
            created: '2026-12-06T10:00:00.000Z',
            author: { accountId: 'approver-second' },
            items: [
              { field: 'status', fromString: 'Approved', toString: 'In Review' },
              { field: 'status', fromString: 'In Review', toString: 'Approved' },
            ],
          },
        ],
      },
      linkedIssues: [],
    });

    assert.ok(notes.some((n) => /invalid timestamp/i.test(n)));
    assert.equal(record.approverAccountId, 'approver-second');
    assert.deepEqual(record.approvalTransition, { from: 'In Review', to: 'Approved' });
  });

  it('keeps approval when transitioning Approved -> Done', () => {
    const { record, notes } = collectChange({
      issue: {
        key: 'CPDEM-100',
        fields: { assignee: { accountId: 'acc-author-1' } },
      },
      changelog: {
        complete: true,
        values: [
          {
            created: '2026-12-05T09:00:00.000+0000',
            author: { accountId: 'acc-author-1' },
            items: [{ field: 'status', fromString: 'To Do', toString: 'In Review' }],
          },
          {
            created: '2026-12-06T10:00:00.000+0000',
            author: { accountId: 'acc-approver-2' },
            items: [{ field: 'status', fromString: 'In Review', toString: 'Approved' }],
          },
          {
            created: '2026-12-07T10:00:00.000+0000',
            author: { accountId: 'acc-author-1' },
            items: [{ field: 'status', fromString: 'Approved', toString: 'Done' }],
          },
        ],
      },
      linkedIssues: [],
    });

    assert.deepEqual(notes, []);
    assert.equal(record.approvedAt, '2026-12-06T10:00:00.000+0000');
    assert.equal(record.approverAccountId, 'acc-approver-2');
    assert.deepEqual(record.approvalTransition, { from: 'In Review', to: 'Approved' });
  });

  it('keeps approval and adds note on unknown later status after approval', () => {
    const { record, notes } = collectChange({
      issue: {
        key: 'CPDEM-101',
        fields: { assignee: { accountId: 'acc-author-1' } },
      },
      changelog: {
        complete: true,
        values: [
          {
            created: '2026-12-06T10:00:00.000+0000',
            author: { accountId: 'acc-approver-2' },
            items: [{ field: 'status', fromString: 'In Review', toString: 'Approved' }],
          },
          {
            created: '2026-12-07T10:00:00.000+0000',
            author: { accountId: 'acc-author-1' },
            items: [{ field: 'status', fromString: 'Approved', toString: 'Ready for Deploy' }],
          },
        ],
      },
      linkedIssues: [],
    });

    assert.equal(record.approvedAt, '2026-12-06T10:00:00.000+0000');
    assert.equal(record.approverAccountId, 'acc-approver-2');
    assert.ok(notes.includes('status changed after approval: Ready for Deploy'));
  });

  it('revokes approval when transitioning to a pre-approval status (trimmed, case-insensitive)', () => {
    const reopenedTrimmed = collectChange({
      issue: { key: 'CPDEM-102', fields: { assignee: { accountId: 'a1' } } },
      changelog: {
        complete: true,
        values: [
          {
            created: '2026-12-06T10:00:00.000Z',
            author: { accountId: 'approver-1' },
            items: [{ field: 'status', fromString: 'In Review', toString: 'Approved' }],
          },
          {
            created: '2026-12-07T10:00:00.000Z',
            author: { accountId: 'a1' },
            items: [{ field: 'status', fromString: 'Approved', toString: ' reopened ' }],
          },
        ],
      },
      linkedIssues: [],
    });
    assert.equal(reopenedTrimmed.record.approvedAt, undefined);
    assert.ok(
      reopenedTrimmed.notes.includes('approval revoked by later transition to  reopened '),
    );
  });

  it('picks latest approval across two consecutive approvals', () => {
    const { record, notes } = collectChange({
      issue: { key: 'CPDEM-103', fields: { assignee: { accountId: 'a1' } } },
      changelog: {
        complete: true,
        values: [
          {
            created: '2026-12-05T10:00:00.000Z',
            author: { accountId: 'approver-first' },
            items: [{ field: 'status', fromString: 'In Review', toString: 'Approved' }],
          },
          {
            created: '2026-12-06T10:00:00.000Z',
            author: { accountId: 'approver-second' },
            items: [{ field: 'status', fromString: 'Approved', toString: 'Approved' }],
          },
        ],
      },
      linkedIssues: [],
    });
    assert.deepEqual(notes, []);
    assert.equal(record.approverAccountId, 'approver-second');
    assert.equal(record.approvedAt, '2026-12-06T10:00:00.000Z');
  });

  it('handles changelog items with null to/toString without crashing or counting as approval', () => {
    const { record, notes } = collectChange({
      issue: {
        key: 'CPDEM-104',
        fields: { assignee: { accountId: 'acc-author-1' } },
      },
      changelog: {
        complete: true,
        values: [
          {
            created: '2026-12-06T09:00:00.000Z',
            author: { accountId: 'acc-author-1' },
            items: [{ field: 'assignee', fromString: 'Alice', toString: null }],
          },
          {
            created: '2026-12-06T10:00:00.000Z',
            author: { accountId: 'acc-approver-2' },
            items: [{ field: 'status', fromString: 'In Review', toString: null }],
          },
        ],
      },
      linkedIssues: [],
    });

    assert.deepEqual(notes, []);
    assert.equal(record.approvedAt, undefined);
    assert.equal(record.approverAccountId, undefined);
    assert.equal(record.approvalTransition, undefined);
  });

  it('feeds collector output end-to-end into evaluateRelease', () => {
    const clean = collectChange(rawCleanChange).record;
    const selfApproved = collectChange(rawSelfApprovedChange).record;

    const cleanReport = evaluateRelease([clean], {
      versionName: 'v1.0.0',
      released: true,
      releaseDate: '2026-12-10',
    });
    assert.equal(cleanReport.ready, true);
    assert.equal(cleanReport.matrix['CPDEMO-1'].APPROVAL.status, 'pass');
    assert.equal(cleanReport.matrix['CPDEMO-1'].REVIEWER.status, 'pass');
    assert.equal(cleanReport.matrix['CPDEMO-1'].TESTS.status, 'pass');
    assert.equal(cleanReport.matrix['CPDEMO-1'].ORDER.status, 'pass');

    const failReport = evaluateRelease([selfApproved], {
      versionName: 'v1.0.0',
      released: true,
      releaseDate: '2026-12-10',
    });
    assert.equal(failReport.ready, false);
    assert.equal(failReport.matrix['CPDEMO-4'].REVIEWER.status, 'fail');
    assert.equal(failReport.matrix['CPDEMO-4'].APPROVAL.status, 'pass');
  });
});

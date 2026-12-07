/**
 * Raw Jira REST v3 fixture shapes for pure collector tests.
 * Note: documented shape, verify against the Phase 0.5 probe.
 */
import type { RawChangeInput } from '../../src/adapters/collector.ts';

export const rawCleanChange: RawChangeInput = {
  issue: {
    key: 'CPDEMO-1',
    fields: {
      summary: 'Implement audit log export',
      assignee: { accountId: 'acc-author-1', displayName: 'Alice Author' },
      reporter: { accountId: 'acc-reporter-9', displayName: 'Rita Reporter' },
    },
  },
  changelog: {
    complete: true,
    values: [
      {
        created: '2026-12-05T09:00:00.000+0000',
        author: { accountId: 'acc-author-1', displayName: 'Alice Author' },
        items: [{ field: 'status', fromString: 'To Do', toString: 'In Review' }],
      },
      {
        created: '2026-12-06T10:15:30.000+0530',
        author: { accountId: 'acc-approver-2', displayName: 'Bob Approver' },
        items: [{ field: 'status', fromString: 'In Review', toString: 'Approved' }],
      },
    ],
  },
  linkedIssues: [
    {
      key: 'CPDEMO-101',
      labels: ['test-evidence', 'regression'],
      statusCategoryKey: 'done',
    },
  ],
  confluenceOk: true,
  graphOk: true,
};

export const rawReapprovedChange: RawChangeInput = {
  issue: {
    key: 'CPDEMO-2',
    fields: {
      summary: 'Approved, reopened, then re-approved',
      assignee: { accountId: 'acc-author-1', displayName: 'Alice Author' },
      reporter: { accountId: 'acc-author-1', displayName: 'Alice Author' },
    },
  },
  changelog: {
    complete: true,
    values: [
      {
        created: '2026-12-04T10:00:00.000+0000',
        author: { accountId: 'acc-approver-1', displayName: 'First Approver' },
        items: [{ field: 'status', fromString: 'In Review', toString: 'Approved' }],
      },
      {
        created: '2026-12-05T10:00:00.000+0000',
        author: { accountId: 'acc-author-1', displayName: 'Alice Author' },
        items: [{ field: 'status', fromString: 'Approved', toString: 'To Do' }],
      },
      {
        created: '2026-12-06T12:00:00.000+0000',
        author: { accountId: 'acc-approver-2', displayName: 'Second Approver' },
        items: [{ field: 'status', fromString: 'In Review', toString: ' approved ' }],
      },
    ],
  },
  linkedIssues: [],
};

export const rawRevokedChange: RawChangeInput = {
  issue: {
    key: 'CPDEMO-3',
    fields: {
      summary: 'Approved then moved back to In Review',
      assignee: { accountId: 'acc-author-1' },
    },
  },
  changelog: {
    complete: true,
    values: [
      {
        created: '2026-12-05T10:00:00.000+0000',
        author: { accountId: 'acc-approver-2' },
        items: [{ field: 'status', fromString: 'In Review', toString: 'Approved' }],
      },
      {
        created: '2026-12-06T10:00:00.000+0000',
        author: { accountId: 'acc-author-1' },
        items: [{ field: 'status', fromString: 'Approved', toString: 'In Review' }],
      },
    ],
  },
  linkedIssues: [],
};

export const rawSelfApprovedChange: RawChangeInput = {
  issue: {
    key: 'CPDEMO-4',
    fields: {
      summary: 'Self-approved change',
      assignee: { accountId: 'acc-same-1', displayName: 'Sam Same' },
    },
  },
  changelog: {
    complete: true,
    values: [
      {
        created: '2026-12-06T08:00:00.000+0000',
        author: { accountId: 'acc-same-1', displayName: 'Sam Same' },
        items: [{ field: 'status', fromString: 'In Review', toString: 'Approved' }],
      },
    ],
  },
  linkedIssues: [
    {
      key: 'CPDEMO-102',
      labels: ['test-evidence'],
      statusCategoryKey: 'done',
    },
  ],
};

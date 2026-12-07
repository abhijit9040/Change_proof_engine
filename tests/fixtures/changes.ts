import type { ChangeRecord, ReleaseContext } from '../../src/engine/types.ts';

export const releasedFutureCtx: ReleaseContext = {
  versionName: 'v1.0.0',
  released: true,
  releaseDate: '2026-12-10',
};

export const unreleasedCtx: ReleaseContext = {
  versionName: 'v1.1.0-next',
  released: false,
};

export const releasedMissingDateCtx: ReleaseContext = {
  versionName: 'v1.0.1',
  released: true,
};

export const cleanChange: ChangeRecord = {
  key: 'CPDEMO-1',
  summary: 'Add audit export endpoint',
  authorAccountId: 'user-author-1',
  authorName: 'Alice Author',
  approverAccountId: 'user-approver-2',
  approverName: 'Bob Approver',
  approvedAt: '2026-12-06T10:15:30.000+0000',
  approvalTransition: { from: 'In Review', to: 'Approved' },
  linkedIssues: [
    {
      key: 'CPDEMO-101',
      labels: ['test-evidence'],
      statusCategory: 'done',
    },
  ],
  sources: {
    issue: 'ok',
    changelog: 'ok',
    links: 'ok',
    confluence: 'ok',
    graph: 'ok',
  },
};

export const selfApprovedChange: ChangeRecord = {
  ...cleanChange,
  key: 'CPDEMO-2',
  summary: 'Self-approved change',
  authorAccountId: 'user-same-1',
  approverAccountId: 'user-same-1',
};

export const noApprovalTransitionChange: ChangeRecord = {
  key: 'CPDEMO-3',
  summary: 'Missing approval transition',
  authorAccountId: 'user-author-1',
  linkedIssues: [
    {
      key: 'CPDEMO-102',
      labels: ['test-evidence'],
      statusCategory: 'done',
    },
  ],
  sources: {
    issue: 'ok',
    changelog: 'ok',
    links: 'ok',
    confluence: 'not_requested',
    graph: 'not_requested',
  },
};

export const changelogFailedChange: ChangeRecord = {
  ...cleanChange,
  key: 'CPDEMO-4',
  summary: 'Changelog request failed',
  approverAccountId: undefined,
  approvedAt: undefined,
  approvalTransition: undefined,
  sources: {
    issue: 'ok',
    changelog: 'failed',
    links: 'ok',
    confluence: 'ok',
    graph: 'ok',
  },
};

export const linksFailedChange: ChangeRecord = {
  ...cleanChange,
  key: 'CPDEMO-5',
  summary: 'Links request failed',
  linkedIssues: [],
  sources: {
    issue: 'ok',
    changelog: 'ok',
    links: 'failed',
    confluence: 'ok',
    graph: 'ok',
  },
};

export const noLinkedIssuesChange: ChangeRecord = {
  ...cleanChange,
  key: 'CPDEMO-6',
  summary: 'No linked issues',
  linkedIssues: [
    {
      key: 'CPDEMO-200',
      labels: ['unrelated-label'],
      statusCategory: 'done',
    },
  ],
};

export const incompleteTestLinksChange: ChangeRecord = {
  ...cleanChange,
  key: 'CPDEMO-7',
  summary: 'Test evidence still in progress',
  linkedIssues: [
    {
      key: 'CPDEMO-201',
      labels: ['test-evidence'],
      statusCategory: 'indeterminate',
    },
  ],
};

export const missingAuthorChange: ChangeRecord = {
  ...cleanChange,
  key: 'CPDEMO-8',
  summary: 'Missing author',
  authorAccountId: undefined,
  authorName: undefined,
};

export const issueFailedChange: ChangeRecord = {
  ...cleanChange,
  key: 'CPDEMO-9',
  summary: 'Issue request failed',
  authorAccountId: undefined,
  sources: {
    issue: 'failed',
    changelog: 'ok',
    links: 'ok',
    confluence: 'ok',
    graph: 'ok',
  },
};

export const enrichmentFailedChange: ChangeRecord = {
  ...cleanChange,
  key: 'CPDEMO-10',
  summary: 'Confluence and graph enrichment failed',
  sources: {
    issue: 'ok',
    changelog: 'ok',
    links: 'ok',
    confluence: 'failed',
    graph: 'failed',
  },
};

export const pipeSummaryChange: ChangeRecord = {
  ...cleanChange,
  key: 'CPDEMO-11',
  summary: 'Fix pipe | handling in parser',
  linkedIssues: [],
};

export const allFixtureChanges: ChangeRecord[] = [
  cleanChange,
  selfApprovedChange,
  noApprovalTransitionChange,
  changelogFailedChange,
  linksFailedChange,
  noLinkedIssuesChange,
  incompleteTestLinksChange,
  missingAuthorChange,
  issueFailedChange,
  enrichmentFailedChange,
  pipeSummaryChange,
];

/**
 * Jira REST v3 response fixtures for adapter tests.
 * - search/jql, changelog, issuelinks, and user PII shapes: verified by Phase 0.5 probe on CPDEM.
 * - versions list shape (id, name, released, releaseDate, archived, projectId): documented, not yet live-verified.
 */

// documented, not yet live-verified
export const rawVersionsResponse = [
  {
    self: 'https://example.atlassian.net/rest/api/3/version/10001',
    id: '10001',
    name: 'v1.0.0',
    archived: false,
    released: true,
    releaseDate: '2026-12-10',
    projectId: 10000,
  },
  {
    self: 'https://example.atlassian.net/rest/api/3/version/10002',
    id: '10002',
    name: 'probe-1.0',
    archived: false,
    released: false,
    projectId: 10000,
  },
];

export const rawUserAlicePii = {
  self: 'https://example.atlassian.net/rest/api/3/user?accountId=acc-alice-1',
  accountId: 'acc-alice-1',
  accountType: 'atlassian',
  emailAddress: 'alice@example.com',
  avatarUrls: { '48x48': 'https://avatar.example.com/alice.png' },
  displayName: 'Alice Author',
  active: true,
  timeZone: 'Asia/Kolkata',
};

export const rawUserBobPii = {
  self: 'https://example.atlassian.net/rest/api/3/user?accountId=acc-bob-2',
  accountId: 'acc-bob-2',
  accountType: 'atlassian',
  emailAddress: 'bob@example.com',
  avatarUrls: { '48x48': 'https://avatar.example.com/bob.png' },
  displayName: 'Bob Approver',
  active: true,
  timeZone: 'UTC',
};

export const rawSearchPage1 = {
  isLast: false,
  nextPageToken: 'token-page-2',
  issues: [
    {
      id: '10101',
      key: 'CPDEM-1',
      fields: {
        summary: 'Clean approved change',
        assignee: rawUserAlicePii,
        reporter: rawUserBobPii,
        labels: ['release-candidate'],
        status: {
          name: 'Approved',
          statusCategory: { key: 'done' },
        },
        fixVersions: [rawVersionsResponse[0]],
        issuelinks: [
          {
            id: '20001',
            type: { name: 'Relates', inward: 'relates to', outward: 'relates to' },
            inwardIssue: {
              id: '10102',
              key: 'CPDEM-2',
              fields: {
                summary: 'Test evidence item',
                status: { name: 'Done', statusCategory: { key: 'done' } },
                issuetype: { name: 'Task' },
                priority: { name: 'Medium' },
              },
            },
          },
        ],
      },
    },
  ],
};

export const rawSearchPage2 = {
  isLast: true,
  issues: [
    {
      id: '10103',
      key: 'CPDEM-3',
      fields: {
        summary: 'Self-approved change',
        assignee: null,
        reporter: rawUserAlicePii,
        labels: [],
        status: {
          name: 'Approved',
          statusCategory: { key: 'done' },
        },
        fixVersions: [rawVersionsResponse[0]],
        issuelinks: [
          {
            id: '20002',
            type: { name: 'Relates', inward: 'relates to', outward: 'relates to' },
            outwardIssue: {
              id: '10102',
              key: 'CPDEM-2',
              fields: {
                summary: 'Test evidence item',
                status: { name: 'Done', statusCategory: { key: 'done' } },
              },
            },
          },
        ],
      },
    },
  ],
};

export const rawChangelogPage1 = {
  isLast: false,
  maxResults: 1,
  startAt: 0,
  total: 2,
  values: [
    {
      id: '30001',
      created: '2026-12-05T10:00:00.000+0000',
      author: rawUserAlicePii,
      items: [
        {
          field: 'status',
          fieldtype: 'jira',
          from: '10000',
          fromString: 'To Do',
          to: '10001',
          toString: 'In Review',
        },
      ],
    },
  ],
};

export const rawChangelogPage2 = {
  isLast: true,
  maxResults: 1,
  startAt: 1,
  total: 2,
  values: [
    {
      id: '30002',
      created: '2026-12-06T10:00:00.000+0000',
      author: rawUserBobPii,
      items: [
        {
          field: 'status',
          fieldtype: 'jira',
          from: '10001',
          fromString: 'In Review',
          to: '10002',
          toString: 'Approved',
        },
      ],
    },
  ],
};

export const rawSelfApprovalChangelog = {
  isLast: true,
  maxResults: 100,
  startAt: 0,
  total: 1,
  values: [
    {
      id: '30003',
      created: '2026-12-06T11:00:00.000+0000',
      author: rawUserAlicePii,
      items: [
        {
          field: 'status',
          fieldtype: 'jira',
          from: '10001',
          fromString: 'In Review',
          to: '10002',
          toString: 'Approved',
        },
      ],
    },
  ],
};

export const rawLinkedDetailsLookup = {
  isLast: true,
  issues: [
    {
      id: '10102',
      key: 'CPDEM-2',
      fields: {
        labels: ['test-evidence'],
        status: {
          name: 'Done',
          statusCategory: { key: 'done' },
        },
      },
    },
  ],
};

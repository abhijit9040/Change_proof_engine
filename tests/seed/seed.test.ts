import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findRedactionViolation } from '../../src/actions/redactionGuard';
import { buildSeedPlan, DEMO_LABEL, TEST_EVIDENCE_LABEL } from '../../src/seed/plan';
import { seedVersionForProject, type SeedJiraRequester, type SeedRequestInit } from '../../src/seed/run';

type RecordedCall = {
  actor: 'asUser' | 'asApp';
  method: string;
  path: string;
  body?: unknown;
};

type FakeJiraOptions = {
  existingVersions?: Array<{ id: string; name: string; released: boolean; releaseDate?: string }>;
  statuses?: string[];
  projectExists?: boolean;
  appCanCreateIssue?: boolean;
  assignableUsers?: Array<{ accountId: string; displayName: string; accountType?: string }>;
  rejectFutureReleasedVersion?: boolean;
  linkTypes?: Array<{ id: string; name: string }>;
};

function jsonRes(status: number, body: unknown) {
  return {
    status,
    json: async () => body,
  };
}

function makeFakeJira(opts: FakeJiraOptions = {}): {
  asUser: SeedJiraRequester;
  asApp: SeedJiraRequester;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const projectKey = 'CPDEM';
  const statuses = opts.statuses ?? ['To Do', 'In Review', 'Approved', 'Done'];
  const existingVersions = [...(opts.existingVersions ?? [])];
  const assignableUsers = opts.assignableUsers ?? [
    { accountId: 'acc-current-user-123', displayName: 'Current User', accountType: 'atlassian' },
    { accountId: 'acc-second-human-456', displayName: 'Second Human', accountType: 'atlassian' },
  ];
  const linkTypes = opts.linkTypes ?? [
    { id: '10000', name: 'Blocks' },
    { id: '10003', name: 'Relates' },
  ];
  let issueSeq = 100;
  let versionSeq = 500;

  const handler =
    (actor: 'asUser' | 'asApp'): SeedJiraRequester =>
    async (path: string, init?: SeedRequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase();
      calls.push({ actor, method, path, ...(init?.body !== undefined ? { body: init.body } : {}) });

      if (method === 'GET' && path === `/rest/api/3/project/${projectKey}`) {
        if (opts.projectExists === false) return jsonRes(404, { errorMessages: ['No project'] });
        return jsonRes(200, { id: '10001', key: projectKey });
      }

      if (method === 'GET' && path === `/rest/api/3/project/${projectKey}/statuses`) {
        return jsonRes(200, [
          {
            id: '10010',
            name: 'Task',
            subtask: false,
            statuses: statuses.map((name, i) => ({ id: String(i + 1), name })),
          },
        ]);
      }

      if (method === 'GET' && path === '/rest/api/3/issueLinkType') {
        return jsonRes(200, { issueLinkTypes: linkTypes });
      }

      if (method === 'GET' && path === `/rest/api/3/project/${projectKey}/versions`) {
        return jsonRes(200, existingVersions);
      }

      if (method === 'GET' && path === '/rest/api/3/myself') {
        return jsonRes(200, {
          accountId: 'acc-current-user-123',
          displayName: 'Current User',
          emailAddress: 'current@example.com',
        });
      }

      if (
        method === 'GET' &&
        path.startsWith('/rest/api/3/user/assignable/search') &&
        path.includes(`project=${projectKey}`)
      ) {
        return jsonRes(200, assignableUsers);
      }

      if (method === 'POST' && path === '/rest/api/3/version') {
        const body = (init?.body ?? {}) as { name?: string; released?: boolean; releaseDate?: string };
        if (opts.rejectFutureReleasedVersion && body.released === true) {
          return jsonRes(400, {
            errorMessages: ['Cannot set release date in the future when released is true'],
          });
        }
        versionSeq += 1;
        existingVersions.push({
          id: String(versionSeq),
          name: body.name ?? '',
          released: Boolean(body.released),
          ...(body.releaseDate ? { releaseDate: body.releaseDate } : {}),
        });
        return jsonRes(201, { id: String(versionSeq), name: body.name });
      }

      if (method === 'POST' && path === '/rest/api/3/issue') {
        if (actor === 'asApp' && opts.appCanCreateIssue === false) {
          return jsonRes(403, { errorMessages: ['App user cannot create issues'] });
        }
        issueSeq += 1;
        return jsonRes(201, { id: String(10000 + issueSeq), key: `${projectKey}-${issueSeq}` });
      }

      if (method === 'GET' && /\/rest\/api\/3\/issue\/[A-Z0-9-]+\/transitions$/.test(path)) {
        return jsonRes(200, {
          transitions: [
            { id: '11', name: 'Start Review', to: { name: 'In Review' } },
            { id: '21', name: 'Approve', to: { name: 'Approved' } },
            { id: '31', name: 'Complete', to: { name: 'Done' } },
          ],
        });
      }

      if (method === 'POST' && /\/rest\/api\/3\/issue\/[A-Z0-9-]+\/transitions$/.test(path)) {
        return jsonRes(204, null);
      }

      if (method === 'POST' && path === '/rest/api/3/issueLink') {
        return jsonRes(204, null);
      }

      return jsonRes(404, {});
    };

  return {
    asUser: handler('asUser'),
    asApp: handler('asApp'),
    calls,
  };
}

describe('Phase 4a demo seeder', () => {
  it('computes plan dates accurately across month boundaries and tags every issue with changeproof-demo', () => {
    const planRes = buildSeedPlan('2026-01-30');
    assert.equal(planRes.ok, true);
    if (!planRes.ok) return;

    const byName = Object.fromEntries(planRes.value.map((v) => [v.versionName, v]));
    assert.equal(byName['demo-clean-1.0'].released, true);
    assert.equal(byName['demo-clean-1.0'].releaseDate, '2026-02-02');
    assert.equal(byName['demo-clean-1.0'].changes.length, 3);
    assert.ok(
      byName['demo-clean-1.0'].changes.every((c) => c.summary.startsWith('[ProofPack Demo]')),
      'Seeded issue summaries should carry ProofPack Demo branding',
    );

    assert.equal(byName['demo-violations-1.1'].released, false);
    assert.equal(byName['demo-violations-1.1'].releaseDate, '2026-02-06');
    assert.equal(byName['demo-violations-1.1'].changes.length, 4);

    assert.equal(byName['demo-late-1.2'].released, true);
    assert.equal(byName['demo-late-1.2'].releaseDate, '2026-01-27');
    assert.equal(byName['demo-late-1.2'].changes.length, 1);

    assert.equal(byName['demo-sameday-1.3'].released, true);
    assert.equal(byName['demo-sameday-1.3'].releaseDate, '2026-01-30');
    assert.equal(byName['demo-sameday-1.3'].changes.length, 1);

    const badPlan = buildSeedPlan('2026-02-30');
    assert.equal(badPlan.ok, false);
  });

  it('uses Strategy A first, adds changeproof-demo label to every issue, transitions by target name, and stays scoped to CPDEM', async () => {
    const fake = makeFakeJira({ appCanCreateIssue: true });
    const res = await seedVersionForProject(
      { asUser: fake.asUser, asApp: fake.asApp },
      { projectKey: 'CPDEM', versionName: 'demo-clean-1.0', today: '2026-12-09' },
    );

    assert.equal(res.status, 'created');
    assert.equal(res.strategy, 'A');
    assert.equal(res.issuesCreated, 6);
    assert.equal(findRedactionViolation(res, 'seed', true), null);

    const issueCreates = fake.calls.filter(
      (c) => c.method === 'POST' && c.path === '/rest/api/3/issue',
    );
    assert.equal(issueCreates.length, 6);
    for (const c of issueCreates) {
      const fields = (c.body as { fields: { project: { key: string }; labels: string[] } }).fields;
      assert.equal(fields.project.key, 'CPDEM');
      assert.ok(fields.labels.includes(DEMO_LABEL));
    }

    const appChangeCreates = issueCreates.filter(
      (c) =>
        c.actor === 'asApp' &&
        !(c.body as { fields: { labels: string[] } }).fields.labels.includes(TEST_EVIDENCE_LABEL),
    );
    assert.equal(appChangeCreates.length, 3);

    const transitionPosts = fake.calls.filter(
      (c) => c.method === 'POST' && c.path.endsWith('/transitions'),
    );
    assert.ok(transitionPosts.length >= 6);
    for (const tp of transitionPosts) {
      assert.equal(tp.actor, 'asUser');
      assert.ok(['11', '21', '31'].includes((tp.body as { transition: { id: string } }).transition.id));
    }

    const linkPosts = fake.calls.filter((c) => c.method === 'POST' && c.path === '/rest/api/3/issueLink');
    assert.equal(linkPosts.length, 3);
    for (const lp of linkPosts) {
      assert.equal((lp.body as { type: { name: string } }).type.name, 'Relates');
    }

    for (const c of fake.calls) {
      if (c.path.includes('/project/')) {
        assert.ok(c.path.startsWith('/rest/api/3/project/CPDEM'));
      }
    }
  });

  it('falls back to Strategy B when asApp returns 403 and assignable second human exists', async () => {
    const fake = makeFakeJira({ appCanCreateIssue: false });
    const res = await seedVersionForProject(
      { asUser: fake.asUser, asApp: fake.asApp },
      { projectKey: 'CPDEM', versionName: 'demo-violations-1.1', today: '2026-12-09' },
    );

    assert.equal(res.status, 'created');
    assert.equal(res.strategy, 'B');
    // 4 changes + 3 test-evidence links (missing on case b) = 7 issues
    assert.equal(res.issuesCreated, 7);
    assert.equal(findRedactionViolation(res, 'seed', true), null);

    const issueCreates = fake.calls.filter(
      (c) => c.method === 'POST' && c.path === '/rest/api/3/issue' && c.actor === 'asUser',
    );
    const assignees = issueCreates.map(
      (c) => (c.body as { fields: { assignee?: { accountId: string } } }).fields.assignee?.accountId,
    );
    assert.ok(assignees.includes('acc-second-human-456'));
    assert.ok(assignees.includes('acc-current-user-123'));
  });

  it('falls back to Strategy C when asApp returns 403 and no second assignable human exists', async () => {
    const fake = makeFakeJira({
      appCanCreateIssue: false,
      assignableUsers: [
        { accountId: 'acc-current-user-123', displayName: 'Current User', accountType: 'atlassian' },
      ],
    });

    const resViolations = await seedVersionForProject(
      { asUser: fake.asUser, asApp: fake.asApp },
      { projectKey: 'CPDEM', versionName: 'demo-violations-1.1', today: '2026-12-09' },
    );
    assert.equal(resViolations.status, 'partial');
    assert.equal(resViolations.strategy, 'C');
    // Case (d) is clean and skipped; (a)+link, (b), (c)+link = 5 issues
    assert.equal(resViolations.issuesCreated, 5);
    assert.ok(resViolations.notes.some((n) => /Strategy C/i.test(n)));
    assert.equal(findRedactionViolation(resViolations, 'seed', true), null);

    const resClean = await seedVersionForProject(
      { asUser: fake.asUser, asApp: fake.asApp },
      { projectKey: 'CPDEM', versionName: 'demo-clean-1.0', today: '2026-12-09' },
    );
    assert.equal(resClean.status, 'partial');
    assert.equal(resClean.strategy, 'C');
    assert.equal(resClean.issuesCreated, 0);
  });

  it('skips idempotently with "already seeded" when version already exists', async () => {
    const fake = makeFakeJira({
      existingVersions: [{ id: '1', name: 'demo-clean-1.0', released: true }],
    });
    const res = await seedVersionForProject(
      { asUser: fake.asUser, asApp: fake.asApp },
      { projectKey: 'CPDEM', versionName: 'demo-clean-1.0', today: '2026-12-09' },
    );

    assert.equal(res.status, 'skipped');
    assert.equal(res.issuesCreated, 0);
    assert.ok(res.notes.some((n) => /already seeded/i.test(n)));
    assert.equal(fake.calls.some((c) => c.method === 'POST'), false);
    assert.equal(findRedactionViolation(res, 'seed', true), null);
  });

  it('fails fast with actionable message when Approved status is missing and rejects hostile projectKey', async () => {
    const fakeMissingStatus = makeFakeJira({ statuses: ['To Do', 'In Progress', 'Done'] });
    const missingRes = await seedVersionForProject(
      { asUser: fakeMissingStatus.asUser, asApp: fakeMissingStatus.asApp },
      { projectKey: 'CPDEM', versionName: 'demo-clean-1.0', today: '2026-12-09' },
    );
    assert.equal(missingRes.status, 'failed');
    assert.equal(missingRes.issuesCreated, 0);
    assert.ok(missingRes.notes.some((n) => /Approved/i.test(n)));
    assert.equal(fakeMissingStatus.calls.some((c) => c.method === 'POST'), false);

    const fakeHostile = makeFakeJira();
    const hostileRes = await seedVersionForProject(
      { asUser: fakeHostile.asUser, asApp: fakeHostile.asApp },
      { projectKey: '../bad!', versionName: 'demo-clean-1.0', today: '2026-12-09' },
    );
    assert.equal(hostileRes.status, 'failed');
    assert.equal(fakeHostile.calls.length, 0);
    assert.equal(findRedactionViolation(hostileRes, 'seed', true), null);
  });

  it('reports and falls back to released=false when version API rejects released=true with future date', async () => {
    const fake = makeFakeJira({ rejectFutureReleasedVersion: true });
    const res = await seedVersionForProject(
      { asUser: fake.asUser, asApp: fake.asApp },
      { projectKey: 'CPDEM', versionName: 'demo-clean-1.0', today: '2026-12-09' },
    );
    assert.equal(res.status, 'created');
    assert.ok(res.notes.some((n) => /released=false/i.test(n) && /future/i.test(n)));
    assert.equal(findRedactionViolation(res, 'seed', true), null);
  });
});

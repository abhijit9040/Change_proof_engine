import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findRedactionViolation } from '../../src/actions/redactionGuard';
import type { SeedJiraRequester, SeedRequestInit } from '../../src/seed/run';
import { checkProjectSetup } from '../../src/seed/setupCheck';

type FakeSetupOpts = {
  features?: Array<{ feature: string; localisedName?: string; state: string }>;
  featuresStatus?: number;
  versionsStatus?: number;
  statuses?: Array<{ id?: string; name?: string; subtask?: boolean; statuses?: Array<{ name: string }> }>;
  createMetaFields?: Array<{ fieldId: string; key: string; name: string }>;
  createMetaStatus?: number;
  fieldsList?: Array<{ id: string; name: string }>;
  appCanCreate?: boolean;
  appPermStatus?: number;
};

function jsonRes(status: number, body: unknown) {
  return {
    status,
    json: async () => body,
  };
}

function makeFakeSetupRequesters(opts: FakeSetupOpts = {}): {
  asUser: SeedJiraRequester;
  asApp: SeedJiraRequester;
  calls: Array<{ actor: 'asUser' | 'asApp'; method: string; path: string }>;
} {
  const calls: Array<{ actor: 'asUser' | 'asApp'; method: string; path: string }> = [];
  const projectKey = 'CPDEM';

  const makeActor =
    (actor: 'asUser' | 'asApp'): SeedJiraRequester =>
    async (path: string, init?: SeedRequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase();
      calls.push({ actor, method, path });

      if (path === `/rest/api/3/project/${projectKey}/features`) {
        if ((opts.featuresStatus ?? 200) !== 200) return jsonRes(opts.featuresStatus!, {});
        return jsonRes(200, {
          features: opts.features ?? [
            { feature: 'jsw.classic.releases', localisedName: 'Releases', state: 'ENABLED' },
          ],
        });
      }

      if (path === `/rest/api/3/project/${projectKey}/versions`) {
        return jsonRes(opts.versionsStatus ?? 200, []);
      }

      if (path === `/rest/api/3/project/${projectKey}/statuses`) {
        return jsonRes(
          200,
          opts.statuses ?? [
            {
              id: '10001',
              name: 'Task',
              subtask: false,
              statuses: [
                { name: 'To Do' },
                { name: 'In Review' },
                { name: 'Approved' },
                { name: 'Done' },
              ],
            },
          ],
        );
      }

      if (path.startsWith(`/rest/api/3/issue/createmeta/${projectKey}/issuetypes/`)) {
        if ((opts.createMetaStatus ?? 200) !== 200) return jsonRes(opts.createMetaStatus!, {});
        return jsonRes(200, {
          fields: opts.createMetaFields ?? [
            { fieldId: 'summary', key: 'summary', name: 'Summary' },
            { fieldId: 'fixVersions', key: 'fixVersions', name: 'Fix versions' },
          ],
        });
      }

      if (path === '/rest/api/3/field') {
        return jsonRes(
          200,
          opts.fieldsList ?? [{ id: 'fixVersions', name: 'Fix versions' }],
        );
      }

      if (
        actor === 'asApp' &&
        path.startsWith(`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=CREATE_ISSUES`)
      ) {
        if ((opts.appPermStatus ?? 200) !== 200) return jsonRes(opts.appPermStatus!, {});
        return jsonRes(200, {
          permissions: {
            CREATE_ISSUES: {
              key: 'CREATE_ISSUES',
              havePermission: opts.appCanCreate ?? true,
            },
          },
        });
      }

      return jsonRes(404, {});
    };

  return {
    asUser: makeActor('asUser'),
    asApp: makeActor('asApp'),
    calls,
  };
}

describe('Phase 4b setup check', () => {
  it('passes all 4 checks read-only when features, statuses, issue types, and app permission are present', async () => {
    const fake = makeFakeSetupRequesters();
    const res = await checkProjectSetup(
      { asUser: fake.asUser, asApp: fake.asApp },
      { projectKey: 'CPDEM' },
    );

    assert.equal(res.projectKey, 'CPDEM');
    assert.equal(res.readyToSeed, true);
    assert.equal(res.checks.length, 4);
    assert.deepEqual(
      res.checks.map((c) => c.status),
      ['pass', 'pass', 'pass', 'pass'],
    );
    assert.equal(
      fake.calls.some((c) => c.method !== 'GET'),
      false,
    );
    assert.equal(findRedactionViolation(res, 'setupCheck', true), null);
  });

  it('fails check 1 and blocks seeding when Releases feature is DISABLED or fixVersions is absent in createmeta', async () => {
    const expectedReleasesFix =
      'Click "+" at the end of the space tab row, select Releases, then click Add to navigation.';

    const disabledFeatures = makeFakeSetupRequesters({
      features: [{ feature: 'jsw.classic.releases', localisedName: 'Releases', state: 'DISABLED' }],
    });
    const resDisabled = await checkProjectSetup(
      { asUser: disabledFeatures.asUser, asApp: disabledFeatures.asApp },
      { projectKey: 'CPDEM' },
    );
    assert.equal(resDisabled.checks[0].status, 'fail');
    assert.equal(resDisabled.checks[0].fix, expectedReleasesFix);
    assert.equal(resDisabled.readyToSeed, false);
    assert.equal(findRedactionViolation(resDisabled, 'setupCheck', true), null);

    const missingVersions = makeFakeSetupRequesters({
      featuresStatus: 404,
      versionsStatus: 404,
    });
    const resMissingVersions = await checkProjectSetup(
      { asUser: missingVersions.asUser, asApp: missingVersions.asApp },
      { projectKey: 'CPDEM' },
    );
    assert.equal(resMissingVersions.checks[0].status, 'fail');
    assert.equal(resMissingVersions.checks[0].fix, expectedReleasesFix);
    assert.equal(resMissingVersions.readyToSeed, false);

    const missingField = makeFakeSetupRequesters({
      featuresStatus: 404,
      createMetaFields: [{ fieldId: 'summary', key: 'summary', name: 'Summary' }],
    });
    const resMissingField = await checkProjectSetup(
      { asUser: missingField.asUser, asApp: missingField.asApp },
      { projectKey: 'CPDEM' },
    );
    assert.equal(resMissingField.checks[0].status, 'fail');
    assert.equal(resMissingField.checks[0].fix, expectedReleasesFix);
    assert.equal(resMissingField.readyToSeed, false);
  });

  it('fails check 2 with exact board instruction when Approved is missing and blocks seeding', async () => {
    const fake = makeFakeSetupRequesters({
      statuses: [
        {
          id: '10001',
          name: 'Task',
          subtask: false,
          statuses: [{ name: 'To Do' }, { name: 'In Review' }, { name: 'Done' }],
        },
      ],
    });
    const res = await checkProjectSetup(
      { asUser: fake.asUser, asApp: fake.asApp },
      { projectKey: 'CPDEM' },
    );
    assert.equal(res.checks[1].status, 'fail');
    assert.equal(
      res.checks[1].fix,
      'Rename the middle column to "Approved" (or add one with that exact name), keeping To Do, In Review, and Done.',
    );
    assert.equal(res.readyToSeed, false);
    assert.equal(findRedactionViolation(res, 'setupCheck', true), null);
  });

  it('fails check 3 when no usable non-subtask issue type exists', async () => {
    const fake = makeFakeSetupRequesters({
      statuses: [
        {
          id: '10002',
          name: 'Subtask',
          subtask: true,
          statuses: [{ name: 'To Do' }, { name: 'In Review' }, { name: 'Approved' }, { name: 'Done' }],
        },
      ],
    });
    const res = await checkProjectSetup(
      { asUser: fake.asUser, asApp: fake.asApp },
      { projectKey: 'CPDEM' },
    );
    assert.equal(res.checks[2].status, 'fail');
    assert.equal(res.readyToSeed, false);
    assert.equal(findRedactionViolation(res, 'setupCheck', true), null);
  });

  it('fails check 4 with fallback note when app user cannot create issues, without blocking seed if checks 1 and 2 pass', async () => {
    const fake = makeFakeSetupRequesters({ appCanCreate: false });
    const res = await checkProjectSetup(
      { asUser: fake.asUser, asApp: fake.asApp },
      { projectKey: 'CPDEM' },
    );
    assert.equal(res.checks[3].status, 'fail');
    assert.match(res.checks[3].fix, /will try strategy A, then fall back to B or C/i);
    assert.equal(res.readyToSeed, true);
    assert.equal(findRedactionViolation(res, 'setupCheck', true), null);
  });

  it('rejects hostile projectKey without making API calls and stays free of names/ids/emails', async () => {
    const fake = makeFakeSetupRequesters();
    const res = await checkProjectSetup(
      { asUser: fake.asUser, asApp: fake.asApp },
      { projectKey: '../bad!' },
    );
    assert.equal(fake.calls.length, 0);
    assert.equal(res.readyToSeed, false);
    assert.ok(res.checks.every((c) => c.status === 'fail'));
    assert.equal(findRedactionViolation(res, 'setupCheck', true), null);
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { guardProbeSections } from '../../src/actions/redactionGuard';

describe('guardProbeSections', () => {
  it('allows shape objects with keys named accountId or emailAddress whose values are "string"', () => {
    const input = {
      env: { nodeVersion: 'v24.22.3' },
      canary: { ready: true },
      pipeline: {
        ok: true,
        ready: false,
        counts: { pass: 2, fail: 1, unknown: 1, na: 0 },
        truncated: false,
        changes: {
          'CPDEM-1': {
            APPROVAL: { status: 'pass', reason: 'approved status transition recorded' },
            ORDER: {
              status: 'pass',
              reason: 'approved on 2026-12-06T10:15:30.000+0530 before release 2026-12-10',
            },
          },
        },
      },
      calls: [
        {
          name: 'c_jql_search',
          ok: true,
          httpStatus: 200,
          shape: {
            assignee: {
              accountId: 'string',
              emailAddress: 'string',
              displayName: 'string',
            },
          },
        },
      ],
    };

    const guarded = guardProbeSections(input);
    assert.deepEqual(guarded, input);
  });

  it('redacts only the offending section for @, UUID, and Atlassian account-id values with exact jsonPath', () => {
    const secretEmail = 'alice@secret-corp.example';
    const secretUuid = '9f4f45f3-8e4b-45e9-863a-2a6bc98642b9';
    const secretHexAccount = '5b10ac8d82e05b22cc7d4ef5';
    const secretColonAccount = '712020:abcdef12-3456-7890-abcd-ef1234567890';

    const input = {
      env: { nodeVersion: 'v24.22.3' },
      canary: { ready: true, detail: `leaked ${secretEmail}` },
      pipeline: {
        ok: true,
        changes: {
          'CPDEM-1': {
            REVIEWER: { status: 'fail', reason: `actor ${secretHexAccount} matched` },
          },
        },
      },
      calls: [
        { name: 'ok_call', shape: { ok: 'boolean' } },
        {
          name: 'bad_uuid_call',
          nested: { items: ['clean', 'also-clean', `id=${secretUuid}`] },
        },
      ],
      extraColon: { list: [{ user: secretColonAccount }] },
    };

    const guarded = guardProbeSections(input);
    const serialized = JSON.stringify(guarded);

    // Offending values must never appear anywhere in output
    assert.equal(serialized.includes(secretEmail), false);
    assert.equal(serialized.includes(secretUuid), false);
    assert.equal(serialized.includes(secretHexAccount), false);
    assert.equal(serialized.includes(secretColonAccount), false);

    // Non-offending sections remain untouched
    assert.deepEqual(guarded.env, { nodeVersion: 'v24.22.3' });

    // Offending sections replaced with exact redaction metadata
    assert.deepEqual(guarded.canary, {
      redacted: true,
      jsonPath: 'canary.detail',
      pattern: 'at_sign',
    });
    assert.deepEqual(guarded.pipeline, {
      redacted: true,
      jsonPath: 'pipeline.changes["CPDEM-1"].REVIEWER.reason',
      pattern: 'account_id',
    });
    assert.deepEqual(guarded.calls, {
      redacted: true,
      jsonPath: 'calls[1].nested.items[2]',
      pattern: 'uuid',
    });
    assert.deepEqual(guarded.extraColon, {
      redacted: true,
      jsonPath: 'extraColon.list[0].user',
      pattern: 'uuid',
    });
  });

  it('detects colon-separated non-UUID accountId and forbids "accountId" substring inside pipeline values', () => {
    const colonId = '712020:1234abcd5678ef';
    const guarded = guardProbeSections({
      env: { nodeVersion: 'v24.22.3' },
      calls: [{ message: `user=${colonId}` }],
      pipeline: { note: 'check accountId field' },
    });

    const serialized = JSON.stringify(guarded);
    assert.equal(serialized.includes(colonId), false);
    assert.deepEqual(guarded.env, { nodeVersion: 'v24.22.3' });
    assert.deepEqual(guarded.calls, {
      redacted: true,
      jsonPath: 'calls[0].message',
      pattern: 'account_id',
    });
    assert.deepEqual(guarded.pipeline, {
      redacted: true,
      jsonPath: 'pipeline.note',
      pattern: 'account_id',
    });
  });

  it('allows GraphQL classification strings with @ in calls while blocking real emails in calls and any @ in pipeline', () => {
    const guarded = guardProbeSections({
      calls: [
        {
          name: 'f_teamwork_graph_attempt1',
          graphqlErrors: [{ message: 'Validation error of type FieldUndefined@[jiraWorkItem]', classification: 'ValidationError' }],
        },
      ],
      pipeline: {
        ok: true,
        note: 'FieldUndefined@[jiraWorkItem]',
      },
    });

    assert.deepEqual(guarded.calls, [
      {
        name: 'f_teamwork_graph_attempt1',
        graphqlErrors: [{ message: 'Validation error of type FieldUndefined@[jiraWorkItem]', classification: 'ValidationError' }],
      },
    ]);
    assert.deepEqual(guarded.pipeline, {
      redacted: true,
      jsonPath: 'pipeline.note',
      pattern: 'at_sign',
    });

    const emailInCalls = guardProbeSections({
      calls: [{ message: 'contact alice@example.com for access' }],
    });
    assert.deepEqual(emailInCalls.calls, {
      redacted: true,
      jsonPath: 'calls[0].message',
      pattern: 'at_sign',
    });
  });
});

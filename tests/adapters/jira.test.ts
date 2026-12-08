import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_PROJECT_KEY,
  escapeJqlString,
  fetchChangelog,
  fetchLinkedIssueDetails,
  listVersions,
  searchIssuesByFixVersion,
  validateProjectKey,
  type JiraRequester,
  type JiraResponse,
} from '../../src/adapters/jira';
import {
  rawChangelogPage1,
  rawChangelogPage2,
  rawLinkedDetailsLookup,
  rawSearchPage1,
  rawSearchPage2,
  rawVersionsResponse,
} from '../fixtures/jiraVerified';

function jsonRes(status: number, body: unknown, headers?: Record<string, string>): JiraResponse {
  return {
    status,
    ...(headers
      ? {
          headers: {
            get: (name: string) => headers[name.toLowerCase()] ?? headers[name] ?? null,
          },
        }
      : {}),
    json: async () => body,
  };
}

function assertNoPiiKeys(value: unknown): void {
  const serialized = JSON.stringify(value);
  assert.equal(serialized.includes('emailAddress'), false, 'emailAddress leaked');
  assert.equal(serialized.includes('avatarUrls'), false, 'avatarUrls leaked');
  assert.equal(serialized.includes('"self"'), false, 'self URL leaked');
  assert.equal(serialized.includes('example.com'), false, 'email/avatar domain leaked');
}

describe('jira adapter', () => {
  it('validates project keys and escapes hostile JQL literals', () => {
    assert.equal(DEFAULT_PROJECT_KEY, 'CPDEM');
    assert.equal(validateProjectKey('CPDEM').ok, true);
    assert.equal(validateProjectKey('A1').ok, true);
    assert.equal(validateProjectKey('A123456789').ok, true);

    for (const bad of ['', 'A', 'cpdem', '1ABC', 'ABCDEFGHIJK', 'CPDEM; DROP', 'CPDEM" OR 1=1']) {
      const res = validateProjectKey(bad);
      assert.equal(res.ok, false, `Expected invalid project key: ${bad}`);
    }

    const hostile = 'v1.0" OR project = "SECRET\\';
    const escaped = escapeJqlString(hostile);
    assert.equal(escaped, 'v1.0\\" OR project = \\"SECRET\\\\');
    assert.equal(escapeJqlString('line1\nline2\r\0'), 'line1 line2  ');
  });

  it('lists versions and strips self URLs', async () => {
    const requester: JiraRequester = async (path) => {
      assert.equal(path, '/rest/api/3/project/CPDEM/versions');
      return jsonRes(200, rawVersionsResponse);
    };

    const res = await listVersions(requester, 'CPDEM');
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.value.length, 2);
    assert.equal(res.value[0].name, 'v1.0.0');
    assert.equal(res.value[0].released, true);
    assert.equal(res.value[0].releaseDate, '2026-12-10');
    assertNoPiiKeys(res.value);
  });

  it('pages searchIssuesByFixVersion via nextPageToken and strips PII', async () => {
    const seenPaths: string[] = [];
    const requester: JiraRequester = async (path) => {
      seenPaths.push(path);
      if (!path.includes('nextPageToken=')) {
        return jsonRes(200, rawSearchPage1);
      }
      assert.ok(path.includes('nextPageToken=token-page-2'));
      return jsonRes(200, rawSearchPage2);
    };

    const res = await searchIssuesByFixVersion(requester, 'CPDEM', 'v1.0"test');
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(seenPaths.length, 2);
    const decodedJql = new URL(`https://example.local${seenPaths[0]}`).searchParams.get('jql') ?? '';
    assert.ok(decodedJql.includes('fixVersion = "v1.0\\"test"'));
    assert.equal(res.value.truncated, false);
    assert.equal(res.value.issues.length, 2);
    assert.deepEqual(res.value.issues[0].assignee, {
      accountId: 'acc-alice-1',
      displayName: 'Alice Author',
    });
    assertNoPiiKeys(res.value);
  });

  it('caps searchIssuesByFixVersion at 50 issues and marks truncated=true', async () => {
    const page1Issues = Array.from({ length: 30 }, (_, idx) => ({
      id: String(1000 + idx),
      key: `CPDEM-${idx + 1}`,
      fields: { summary: `Issue ${idx + 1}`, issuelinks: [] },
    }));
    const page2Issues = Array.from({ length: 30 }, (_, idx) => ({
      id: String(2000 + idx),
      key: `CPDEM-${idx + 31}`,
      fields: { summary: `Issue ${idx + 31}`, issuelinks: [] },
    }));

    const requester: JiraRequester = async (path) => {
      if (!path.includes('nextPageToken=')) {
        return jsonRes(200, { isLast: false, nextPageToken: 'p2', issues: page1Issues });
      }
      return jsonRes(200, { isLast: false, nextPageToken: 'p3', issues: page2Issues });
    };

    const res = await searchIssuesByFixVersion(requester, 'CPDEM', 'v1.0.0');
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.value.issues.length, 50);
    assert.equal(res.value.truncated, true);
  });

  it('pages fetchChangelog across all pages and strips author PII', async () => {
    const requester: JiraRequester = async (path) => {
      if (path.includes('startAt=0')) {
        return jsonRes(200, rawChangelogPage1);
      }
      assert.ok(path.includes('startAt=1'));
      return jsonRes(200, rawChangelogPage2);
    };

    const res = await fetchChangelog(requester, 'CPDEM-1');
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.value.complete, true);
    assert.equal(res.value.values.length, 2);
    assert.deepEqual(res.value.values[0].author, {
      accountId: 'acc-alice-1',
      displayName: 'Alice Author',
    });
    assertNoPiiKeys(res.value);
  });

  it('batches fetchLinkedIssueDetails into chunks of at most 50 keys and rejects hostile keys', async () => {
    const keys = Array.from({ length: 65 }, (_, i) => `CPDEM-${i + 1}`);
    const seenPaths: string[] = [];
    const requester: JiraRequester = async (path) => {
      seenPaths.push(path);
      return jsonRes(200, rawLinkedDetailsLookup);
    };

    const hostileRes = await fetchLinkedIssueDetails(requester, ['CPDEM-1', 'BAD"KEY']);
    assert.equal(hostileRes.ok, false);

    const res = await fetchLinkedIssueDetails(requester, [...keys, 'CPDEM-1']);
    assert.equal(res.ok, true);
    assert.equal(seenPaths.length, 2);
    if (!res.ok) return;
    assert.deepEqual(res.value['CPDEM-2'], {
      key: 'CPDEM-2',
      labels: ['test-evidence'],
      statusCategoryKey: 'done',
    });
  });

  it('retries once on HTTP 429 honoring Retry-After capped at 5s, and fails on second 429', async () => {
    const slept: number[] = [];
    const sleep = async (ms: number): Promise<void> => {
      slept.push(ms);
    };

    let attempts1 = 0;
    const retryThenSuccess: JiraRequester = async () => {
      attempts1 += 1;
      if (attempts1 === 1) {
        return jsonRes(429, { errorMessages: ['rate limit'] }, { 'retry-after': '12' });
      }
      return jsonRes(200, rawVersionsResponse);
    };

    const okRes = await listVersions(retryThenSuccess, 'CPDEM', { sleep });
    assert.equal(okRes.ok, true);
    assert.deepEqual(slept, [5000]);

    slept.length = 0;
    const always429: JiraRequester = async () =>
      jsonRes(429, { errorMessages: ['rate limit'] }, { 'retry-after': '2' });

    const failRes = await listVersions(always429, 'CPDEM', { sleep });
    assert.equal(failRes.ok, false);
    assert.deepEqual(slept, [2000]);
  });
});

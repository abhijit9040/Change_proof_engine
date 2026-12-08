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
      const jql = new URL(`https://example.local${path}`).searchParams.get('jql') ?? '';
      const matchedKeys = jql.match(/CPDEM-\d+/g) ?? [];
      return jsonRes(200, {
        isLast: true,
        issues: matchedKeys.map((k) => ({
          key: k,
          fields: {
            labels: k === 'CPDEM-2' ? ['test-evidence'] : [],
            status: { statusCategory: { key: 'done' } },
          },
        })),
      });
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

  it('rejects hostile project/issue keys before calling requester and encodes hostile query values safely', async () => {
    let called = 0;
    const neverCalled: JiraRequester = async () => {
      called += 1;
      return jsonRes(200, {});
    };

    const hostileKeys = [
      'CPDEM/../other',
      'CPDEM?a=1',
      'CPDEM#frag',
      'CPDEM&x=1',
      'CPDEM%0A',
      'CPDEM café',
      'CPDEM 🚀',
      'CPDEM"quote',
    ];
    for (const bad of hostileKeys) {
      assert.equal((await listVersions(neverCalled, bad)).ok, false);
      assert.equal((await searchIssuesByFixVersion(neverCalled, bad, 'v1')).ok, false);
      assert.equal((await fetchChangelog(neverCalled, `${bad}-1`)).ok, false);
      assert.equal((await fetchLinkedIssueDetails(neverCalled, [`${bad}-1`])).ok, false);
    }
    for (const badIssue of [
      'CPDEM-1/../2',
      'CPDEM-1?x=1',
      'CPDEM-1#frag',
      'CPDEM-1&b=2',
      'CPDEM-1%0A',
      'CPDEM-1 café',
      'CPDEM-1 🚀',
    ]) {
      assert.equal((await fetchChangelog(neverCalled, badIssue)).ok, false);
      assert.equal((await fetchLinkedIssueDetails(neverCalled, [badIssue])).ok, false);
    }
    assert.equal(called, 0, 'Hostile keys must never reach requester');

    const hostileVersion = 'v(1,0) &evil=1 #frag ?q=2 %25 ../up %0A \n "OR\\1 café 🚀';
    const hostileToken = 'tok(1,2)&evil=1#frag?x=%25/../%0A café 🚀';
    const seenPaths: string[] = [];

    const requester: JiraRequester = async (path) => {
      seenPaths.push(path);
      if (seenPaths.length === 1) {
        return jsonRes(200, { isLast: false, nextPageToken: hostileToken, issues: [] });
      }
      return jsonRes(200, { isLast: true, issues: [] });
    };

    const searchRes = await searchIssuesByFixVersion(requester, 'CPDEM', hostileVersion);
    assert.equal(searchRes.ok, true);
    assert.equal(seenPaths.length, 2);

    for (const path of seenPaths) {
      assert.ok(path.startsWith('/rest/api/3/search/jql?'));
      assert.equal(path.includes('#'), false, 'Path must not contain raw # fragment');
      assert.equal(path.indexOf('?', path.indexOf('?') + 1), -1, 'Only one ? allowed');
      assert.equal(path.includes(' '), false, 'Spaces must be %20-encoded');
      assert.equal(path.includes('+'), false, 'Should use %20 via encodeURIComponent, not +');
      const rawParams = path.slice(path.indexOf('?') + 1).split('&');
      const paramNames = rawParams.map((p) => decodeURIComponent(p.split('=')[0]));
      for (const name of paramNames) {
        assert.ok(
          ['jql', 'fields', 'maxResults', 'nextPageToken'].includes(name),
          `Unexpected query parameter injected: ${name}`,
        );
      }
    }

    const parsedPage2 = new URL(`https://example.local${seenPaths[1]}`).searchParams;
    assert.equal(parsedPage2.get('nextPageToken'), hostileToken);
  });

  it('returns ok:false on network throw, non-200 statuses, malformed JSON, invalid shapes, and partial pages', async () => {
    const throwingRequester: JiraRequester = async () => {
      throw new Error('ECONNRESET');
    };
    const thrownRes = await listVersions(throwingRequester, 'CPDEM');
    assert.equal(thrownRes.ok, false);
    if (!thrownRes.ok) assert.equal(thrownRes.error.code, 'request_failed');

    const badJsonRes = await listVersions(
      async () => ({
        status: 200,
        json: async () => {
          throw new SyntaxError('Unexpected token');
        },
      }),
      'CPDEM',
    );
    assert.equal(badJsonRes.ok, false);
    if (!badJsonRes.ok) assert.equal(badJsonRes.error.code, 'invalid_json');

    const status404 = await listVersions(async () => jsonRes(404, {}), 'CPDEM');
    assert.equal(status404.ok, false);
    if (!status404.ok) assert.equal(status404.error.code, 'not_found');

    const status500 = await listVersions(async () => jsonRes(500, {}), 'CPDEM');
    assert.equal(status500.ok, false);
    if (!status500.ok) assert.equal(status500.error.code, 'http_error');

    // listVersions invalid shape + coercive filtering
    assert.equal((await listVersions(async () => jsonRes(200, { not: 'array' }), 'CPDEM')).ok, false);
    const partialVersions = await listVersions(
      async () =>
        jsonRes(200, [
          null,
          { name: 'missing-released' },
          { id: 42, name: 'v2', released: false, archived: true, projectId: 99 },
        ]),
      'CPDEM',
    );
    assert.equal(partialVersions.ok, true);
    if (partialVersions.ok) {
      assert.equal(partialVersions.value.length, 1);
      assert.equal(partialVersions.value[0].id, '42');
    }

    // searchIssuesByFixVersion error & partial page branches
    assert.equal((await searchIssuesByFixVersion(async () => jsonRes(200, {}), 'CPDEM', '   ')).ok, false);
    assert.equal((await searchIssuesByFixVersion(async () => jsonRes(200, null), 'CPDEM', 'v1')).ok, false);
    assert.equal((await searchIssuesByFixVersion(async () => jsonRes(200, { isLast: true }), 'CPDEM', 'v1')).ok, false);
    const partialSearchNoToken = await searchIssuesByFixVersion(
      async () => jsonRes(200, { isLast: false, issues: [] }),
      'CPDEM',
      'v1',
    );
    assert.equal(partialSearchNoToken.ok, false);
    const missingIsLastSearch = await searchIssuesByFixVersion(
      async () => jsonRes(200, { issues: [] }),
      'CPDEM',
      'v1',
    );
    assert.equal(missingIsLastSearch.ok, false);

    // fetchChangelog error & partial page branches
    assert.equal((await fetchChangelog(async () => jsonRes(200, null), 'CPDEM-1')).ok, false);
    assert.equal((await fetchChangelog(async () => jsonRes(200, { isLast: true }), 'CPDEM-1')).ok, false);
    assert.equal(
      (await fetchChangelog(async () => jsonRes(200, { values: [] }), 'CPDEM-1')).ok,
      false,
    );
    assert.equal(
      (await fetchChangelog(async () => jsonRes(200, { isLast: false, values: [] }), 'CPDEM-1')).ok,
      false,
    );
    const weirdChangelog = await fetchChangelog(
      async () =>
        jsonRes(200, {
          isLast: true,
          values: [
            null,
            { created: 123, items: [] },
            {
              created: '2026-12-06T10:00:00.000Z',
              author: { accountId: '' },
              items: [null, { field: 123 }, { field: 'status', fromString: null, toString: 'Approved' }],
            },
          ],
        }),
      'CPDEM-1',
    );
    assert.equal(weirdChangelog.ok, true);
    if (weirdChangelog.ok) {
      assert.equal(weirdChangelog.value.values.length, 1);
      assert.equal(weirdChangelog.value.values[0].author, undefined);
      assert.equal(weirdChangelog.value.values[0].items.length, 1);
    }

    // fetchLinkedIssueDetails empty, invalid shapes, and partial page
    let emptyCalled = false;
    const emptyLinks = await fetchLinkedIssueDetails(async () => {
      emptyCalled = true;
      return jsonRes(200, {});
    }, []);
    assert.equal(emptyLinks.ok, true);
    assert.equal(emptyCalled, false);

    assert.equal((await fetchLinkedIssueDetails(async () => jsonRes(200, null), ['CPDEM-2'])).ok, false);
    assert.equal(
      (await fetchLinkedIssueDetails(async () => jsonRes(200, { isLast: true }), ['CPDEM-2'])).ok,
      false,
    );
    // Missing requested key (e.g. deleted or invisible) -> incomplete_linked_lookup
    assert.equal(
      (await fetchLinkedIssueDetails(async () => jsonRes(200, { isLast: false, issues: [] }), ['CPDEM-2'])).ok,
      false,
    );
    assert.equal(
      (await fetchLinkedIssueDetails(async () => jsonRes(200, { isLast: true, issues: [] }), ['CPDEM-2'])).ok,
      false,
    );
    const partialLinked = await fetchLinkedIssueDetails(
      async () =>
        jsonRes(200, {
          isLast: true,
          issues: [null, { key: 999 }, { key: 'CPDEM-2', fields: { labels: [123, 'test-evidence'] } }],
        }),
      ['CPDEM-2'],
    );
    assert.equal(partialLinked.ok, true);
    if (partialLinked.ok) {
      assert.deepEqual(partialLinked.value['CPDEM-2'].labels, ['test-evidence']);
      assert.equal(partialLinked.value['CPDEM-2'].statusCategoryKey, undefined);
    }
  });

  it('sizes linked lookup maxResults to 50, follows nextPageToken across pages, and checks completeness', async () => {
    // Repro: 1 requested key, page 1 returns the issue with isLast:false + nextPageToken, page 2 isLast:true
    const seenReproPaths: string[] = [];
    const reproRes = await fetchLinkedIssueDetails(
      async (path) => {
        seenReproPaths.push(path);
        const params = new URL(`https://example.local${path}`).searchParams;
        assert.equal(params.get('maxResults'), '50');
        if (!params.get('nextPageToken')) {
          return jsonRes(200, {
            isLast: false,
            nextPageToken: 'tok-2',
            issues: rawLinkedDetailsLookup.issues,
          });
        }
        assert.equal(params.get('nextPageToken'), 'tok-2');
        return jsonRes(200, { isLast: true, issues: [] });
      },
      ['CPDEM-2'],
    );
    assert.equal(reproRes.ok, true);
    assert.equal(seenReproPaths.length, 2);
    if (reproRes.ok) {
      assert.deepEqual(reproRes.value['CPDEM-2'].labels, ['test-evidence']);
    }

    // Complete over two pages for two keys
    const twoPageRes = await fetchLinkedIssueDetails(
      async (path) => {
        const params = new URL(`https://example.local${path}`).searchParams;
        if (!params.get('nextPageToken')) {
          return jsonRes(200, {
            isLast: false,
            nextPageToken: 'p2',
            issues: rawLinkedDetailsLookup.issues,
          });
        }
        return jsonRes(200, {
          isLast: true,
          issues: [
            {
              key: 'CPDEM-3',
              fields: { labels: ['regression'], status: { statusCategory: { key: 'new' } } },
            },
          ],
        });
      },
      ['CPDEM-2', 'CPDEM-3'],
    );
    assert.equal(twoPageRes.ok, true);
    if (twoPageRes.ok) {
      assert.equal(Object.keys(twoPageRes.value).length, 2);
      assert.deepEqual(twoPageRes.value['CPDEM-3'].labels, ['regression']);
    }

    // Missing key makes lookup incomplete
    const missingKeyRes = await fetchLinkedIssueDetails(
      async () => jsonRes(200, rawLinkedDetailsLookup),
      ['CPDEM-2', 'CPDEM-99'],
    );
    assert.equal(missingKeyRes.ok, false);
    if (!missingKeyRes.ok) {
      assert.equal(missingKeyRes.error.code, 'incomplete_linked_lookup');
    }
  });

  it('retries once on HTTP 429 honoring plain-record headers, missing headers, and non-numeric Retry-After', async () => {
    const slept: number[] = [];
    const sleep = async (ms: number): Promise<void> => {
      slept.push(ms);
    };

    let attemptPlain = 0;
    const plainHeaderRes = await listVersions(
      async () => {
        attemptPlain += 1;
        if (attemptPlain === 1) {
          return {
            status: 429,
            headers: { 'Retry-After': '0.5' },
            json: async () => ({}),
          };
        }
        return jsonRes(500, {});
      },
      'CPDEM',
      { sleep },
    );
    assert.equal(plainHeaderRes.ok, false);
    assert.deepEqual(slept, [500]);

    slept.length = 0;
    await listVersions(async () => jsonRes(429, {}), 'CPDEM', { sleep });
    assert.deepEqual(slept, [1000]);

    slept.length = 0;
    await listVersions(
      async () => jsonRes(429, {}, { 'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT' }),
      'CPDEM',
      { sleep },
    );
    assert.deepEqual(slept, [1000]);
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

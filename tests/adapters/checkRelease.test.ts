import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkReleaseForProject } from '../../src/adapters/checkRelease';
import type { JiraRequester, JiraResponse } from '../../src/adapters/jira';
import {
  rawChangelogPage1,
  rawChangelogPage2,
  rawLinkedDetailsLookup,
  rawSearchPage1,
  rawSearchPage2,
  rawSelfApprovalChangelog,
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

describe('checkReleaseForProject', () => {
  it('returns version_not_found when the Fix Version does not exist', async () => {
    const requester: JiraRequester = async (path) => {
      if (path.endsWith('/versions')) return jsonRes(200, rawVersionsResponse);
      throw new Error(`Unexpected path: ${path}`);
    };

    const res = await checkReleaseForProject(requester, {
      projectKey: 'CPDEM',
      versionName: 'missing-version',
    });
    assert.equal(res.ok, false);
    if (res.ok) return;
    assert.equal(res.error.code, 'version_not_found');
  });

  it('evaluates clean release end-to-end as ready=true with case-insensitive version match', async () => {
    const requester: JiraRequester = async (path) => {
      if (path === '/rest/api/3/project/CPDEM/versions') {
        return jsonRes(200, rawVersionsResponse);
      }
      if (path === '/rest/api/3/project/CPDEM/statuses') {
        return jsonRes(200, [
          {
            name: 'Task',
            statuses: [
              { name: 'To Do' },
              { name: 'In Review' },
              { name: 'Approved' },
              { name: 'Done' },
            ],
          },
        ]);
      }
      const jqlParam = new URL(`https://example.local${path}`).searchParams.get('jql') ?? '';
      if (jqlParam.includes('fixVersion')) {
        return jsonRes(200, { isLast: true, issues: rawSearchPage1.issues });
      }
      if (path.includes('/issue/CPDEM-1/changelog?startAt=0')) {
        return jsonRes(200, rawChangelogPage1);
      }
      if (path.includes('/issue/CPDEM-1/changelog?startAt=1')) {
        return jsonRes(200, rawChangelogPage2);
      }
      if (jqlParam.startsWith('key in')) {
        return jsonRes(200, rawLinkedDetailsLookup);
      }
      return jsonRes(404, {});
    };

    const res = await checkReleaseForProject(requester, {
      projectKey: 'CPDEM',
      versionName: 'V1.0.0',
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.value.truncated, false);
    assert.equal(res.value.report.ready, true);
    assert.equal(res.value.report.matrix['CPDEM-1'].APPROVAL.status, 'pass');
    assert.equal(res.value.report.matrix['CPDEM-1'].REVIEWER.status, 'pass');
    assert.equal(res.value.report.matrix['CPDEM-1'].TESTS.status, 'pass');
    assert.equal(res.value.report.matrix['CPDEM-1'].ORDER.status, 'pass');

    // Verify per-change diagnostics (shapes/states/transitions only, no IDs or emails)
    const diag = res.value.diagnostics.changes['CPDEM-1'];
    assert.equal(diag.sources.issue.state, 'ok');
    assert.equal(diag.sources.changelog.state, 'ok');
    assert.equal(diag.sources.links.state, 'ok');
    assert.equal(diag.changelogPagesFetched, 2);
    assert.equal(diag.statusItemsCount, 2);
    assert.deepEqual(diag.statusTransitions, ['To Do>In Review', 'In Review>Approved']);
    assert.equal(diag.issuelinksCount, 1);
    assert.equal(diag.linkedKeysCount, 1);
    assert.equal(res.value.diagnostics.linkedBatchRequestPaths.length, 1);
    assert.ok(res.value.diagnostics.linkedBatchRequestPaths[0].includes('%3CKEY_1%3E'));
    assert.equal(res.value.diagnostics.linkedBatchRequestPaths[0].includes('CPDEM-2'), false);
    assert.ok(res.value.diagnostics.linkedBatchRequestPaths[0].includes('%20'));
    assert.deepEqual(res.value.diagnostics.linkedLookup, {
      requestedCount: 1,
      returnedCount: 1,
      nextPageTokenPresent: false,
      isLast: true,
      missingCount: 0,
    });
    assert.deepEqual(res.value.diagnostics.projectStatusNames, [
      'To Do',
      'In Review',
      'Approved',
      'Done',
    ]);
    assert.deepEqual(res.value.diagnostics.notes, []);
  });

  it('evaluates self-approved issue as REVIEWER=fail', async () => {
    const requester: JiraRequester = async (path) => {
      if (path.endsWith('/versions')) return jsonRes(200, rawVersionsResponse);
      const jqlParam = new URL(`https://example.local${path}`).searchParams.get('jql') ?? '';
      if (jqlParam.includes('fixVersion')) {
        return jsonRes(200, { isLast: true, issues: rawSearchPage2.issues });
      }
      if (path.includes('/issue/CPDEM-3/changelog')) {
        return jsonRes(200, rawSelfApprovalChangelog);
      }
      if (jqlParam.startsWith('key in')) {
        return jsonRes(200, rawLinkedDetailsLookup);
      }
      return jsonRes(404, {});
    };

    const res = await checkReleaseForProject(requester, {
      projectKey: 'CPDEM',
      versionName: 'v1.0.0',
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.value.report.ready, false);
    assert.equal(res.value.report.matrix['CPDEM-3'].REVIEWER.status, 'fail');
    assert.equal(res.value.report.matrix['CPDEM-3'].APPROVAL.status, 'pass');
  });

  it('produces unknown (never pass) when changelog fails after 429 twice or is incomplete', async () => {
    const slept: number[] = [];
    const requester429: JiraRequester = async (path) => {
      if (path.endsWith('/versions')) return jsonRes(200, rawVersionsResponse);
      const jqlParam = new URL(`https://example.local${path}`).searchParams.get('jql') ?? '';
      if (jqlParam.includes('fixVersion')) {
        return jsonRes(200, { isLast: true, issues: rawSearchPage1.issues });
      }
      if (path.includes('/issue/CPDEM-1/changelog')) {
        return jsonRes(429, {}, { 'retry-after': '1' });
      }
      if (jqlParam.startsWith('key in')) {
        return jsonRes(200, rawLinkedDetailsLookup);
      }
      return jsonRes(404, {});
    };

    const res429 = await checkReleaseForProject(
      requester429,
      { projectKey: 'CPDEM', versionName: 'v1.0.0' },
      { sleep: async (ms) => { slept.push(ms); } },
    );
    assert.equal(res429.ok, true);
    if (!res429.ok) return;
    assert.deepEqual(slept, [1000]);
    assert.equal(res429.value.report.ready, false);
    assert.equal(res429.value.report.matrix['CPDEM-1'].APPROVAL.status, 'unknown');
    assert.equal(res429.value.report.matrix['CPDEM-1'].REVIEWER.status, 'unknown');
    assert.equal(res429.value.report.matrix['CPDEM-1'].ORDER.status, 'unknown');
    assert.equal(res429.value.report.matrix['CPDEM-1'].TESTS.status, 'pass');

    // Incomplete changelog (isLast=false with empty values page) -> unknown
    const requesterIncomplete: JiraRequester = async (path) => {
      if (path.endsWith('/versions')) return jsonRes(200, rawVersionsResponse);
      const jqlParam = new URL(`https://example.local${path}`).searchParams.get('jql') ?? '';
      if (jqlParam.includes('fixVersion')) {
        return jsonRes(200, { isLast: true, issues: rawSearchPage1.issues });
      }
      if (path.includes('/issue/CPDEM-1/changelog')) {
        return jsonRes(200, { isLast: false, startAt: 0, maxResults: 100, values: [] });
      }
      if (jqlParam.startsWith('key in')) {
        return jsonRes(200, rawLinkedDetailsLookup);
      }
      return jsonRes(404, {});
    };

    const resInc = await checkReleaseForProject(requesterIncomplete, {
      projectKey: 'CPDEM',
      versionName: 'v1.0.0',
    });
    assert.equal(resInc.ok, true);
    if (!resInc.ok) return;
    assert.equal(resInc.value.report.matrix['CPDEM-1'].APPROVAL.status, 'unknown');
    assert.equal(resInc.value.report.matrix['CPDEM-1'].REVIEWER.status, 'unknown');
    assert.equal(resInc.value.report.matrix['CPDEM-1'].ORDER.status, 'unknown');
  });

  it('produces TESTS=unknown when linked-details lookup fails', async () => {
    const requester: JiraRequester = async (path) => {
      if (path.endsWith('/versions')) return jsonRes(200, rawVersionsResponse);
      const jqlParam = new URL(`https://example.local${path}`).searchParams.get('jql') ?? '';
      if (jqlParam.includes('fixVersion')) {
        return jsonRes(200, { isLast: true, issues: rawSearchPage1.issues });
      }
      if (path.includes('/issue/CPDEM-1/changelog?startAt=0')) {
        return jsonRes(200, rawChangelogPage1);
      }
      if (path.includes('/issue/CPDEM-1/changelog?startAt=1')) {
        return jsonRes(200, rawChangelogPage2);
      }
      if (jqlParam.startsWith('key in')) {
        return jsonRes(500, { errorMessages: ['server error'] });
      }
      return jsonRes(404, {});
    };

    const res = await checkReleaseForProject(requester, {
      projectKey: 'CPDEM',
      versionName: 'v1.0.0',
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.value.report.ready, false);
    assert.equal(res.value.report.matrix['CPDEM-1'].TESTS.status, 'unknown');
    assert.equal(res.value.report.matrix['CPDEM-1'].APPROVAL.status, 'pass');
    assert.equal(res.value.diagnostics.changes['CPDEM-1'].sources.links.state, 'failed');
    assert.equal(res.value.diagnostics.changes['CPDEM-1'].sources.links.errorCode, 'http_error');
    assert.equal(res.value.diagnostics.changes['CPDEM-1'].sources.links.httpStatus, 500);
  });

  it('returns ready=false on empty release and marks ready=false when truncated at 50', async () => {
    const emptyRequester: JiraRequester = async (path) => {
      if (path.endsWith('/versions')) return jsonRes(200, rawVersionsResponse);
      if (path.includes('fixVersion')) return jsonRes(200, { isLast: true, issues: [] });
      return jsonRes(404, {});
    };
    const emptyRes = await checkReleaseForProject(emptyRequester, {
      projectKey: 'CPDEM',
      versionName: 'v1.0.0',
    });
    assert.equal(emptyRes.ok, true);
    if (!emptyRes.ok) return;
    assert.equal(emptyRes.value.report.ready, false);
    assert.ok(emptyRes.value.report.notes.includes('no changes found in this release'));

    // Truncated clean release -> report.ready must be overridden to false with a note
    const fiftyCleanIssues = Array.from({ length: 50 }, (_, idx) => ({
      id: String(3000 + idx),
      key: `CPDEM-${idx + 1}`,
      fields: {
        summary: `Clean ${idx + 1}`,
        assignee: rawSearchPage1.issues[0].fields.assignee,
        reporter: rawSearchPage1.issues[0].fields.reporter,
        labels: [],
        status: { name: 'Approved', statusCategory: { key: 'done' } },
        fixVersions: [rawVersionsResponse[0]],
        issuelinks: rawSearchPage1.issues[0].fields.issuelinks,
      },
    }));

    const truncatedRequester: JiraRequester = async (path) => {
      if (path.endsWith('/versions')) return jsonRes(200, rawVersionsResponse);
      const jqlParam = new URL(`https://example.local${path}`).searchParams.get('jql') ?? '';
      if (jqlParam.includes('fixVersion')) {
        return jsonRes(200, { isLast: false, nextPageToken: 'more', issues: fiftyCleanIssues });
      }
      if (path.includes('/changelog')) {
        return jsonRes(200, { isLast: true, startAt: 0, maxResults: 100, values: rawChangelogPage2.values });
      }
      if (jqlParam.startsWith('key in')) {
        return jsonRes(200, rawLinkedDetailsLookup);
      }
      return jsonRes(404, {});
    };

    const truncRes = await checkReleaseForProject(truncatedRequester, {
      projectKey: 'CPDEM',
      versionName: 'v1.0.0',
    });
    assert.equal(truncRes.ok, true);
    if (!truncRes.ok) return;
    assert.equal(truncRes.value.truncated, true);
    assert.equal(truncRes.value.report.ready, false);
    assert.ok(truncRes.value.report.notes.some((n) => /truncated/i.test(n)));
  });

  it('marks TESTS=unknown when linked lookup misses a requested key and notes missing Approved status in project', async () => {
    const requester: JiraRequester = async (path) => {
      if (path.endsWith('/versions')) return jsonRes(200, rawVersionsResponse);
      if (path.endsWith('/statuses')) {
        return jsonRes(200, [
          {
            name: 'Task',
            statuses: [{ name: 'To Do' }, { name: 'In Review' }, { name: 'Done' }],
          },
        ]);
      }
      const jqlParam = new URL(`https://example.local${path}`).searchParams.get('jql') ?? '';
      if (jqlParam.includes('fixVersion')) {
        return jsonRes(200, { isLast: true, issues: rawSearchPage1.issues });
      }
      if (path.includes('/issue/CPDEM-1/changelog?startAt=0')) {
        return jsonRes(200, rawChangelogPage1);
      }
      if (path.includes('/issue/CPDEM-1/changelog?startAt=1')) {
        return jsonRes(200, rawChangelogPage2);
      }
      if (jqlParam.startsWith('key in')) {
        // Missing CPDEM-2 (e.g. deleted or not visible to user)
        return jsonRes(200, { isLast: true, issues: [] });
      }
      return jsonRes(404, {});
    };

    const res = await checkReleaseForProject(requester, {
      projectKey: 'CPDEM',
      versionName: 'v1.0.0',
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.value.report.ready, false);
    assert.equal(res.value.report.matrix['CPDEM-1'].TESTS.status, 'unknown');
    assert.deepEqual(res.value.diagnostics.linkedLookup, {
      requestedCount: 1,
      returnedCount: 0,
      nextPageTokenPresent: false,
      isLast: true,
      missingCount: 1,
    });
    assert.deepEqual(res.value.diagnostics.projectStatusNames, ['To Do', 'In Review', 'Done']);
    assert.ok(
      res.value.diagnostics.notes.includes("no status named 'Approved' exists in this project"),
    );
  });

  it('respects concurrency limit 5 when fetching changelogs', async () => {
    let active = 0;
    let maxActive = 0;
    const twelveIssues = Array.from({ length: 12 }, (_, idx) => ({
      id: String(4000 + idx),
      key: `CPDEM-${idx + 1}`,
      fields: {
        summary: `Item ${idx + 1}`,
        assignee: rawSearchPage1.issues[0].fields.assignee,
        issuelinks: [],
      },
    }));

    const requester: JiraRequester = async (path) => {
      if (path.endsWith('/versions')) return jsonRes(200, rawVersionsResponse);
      if (path.includes('fixVersion')) {
        return jsonRes(200, { isLast: true, issues: twelveIssues });
      }
      if (path.includes('/changelog')) {
        active += 1;
        if (active > maxActive) maxActive = active;
        await new Promise((r) => setTimeout(r, 10));
        active -= 1;
        return jsonRes(200, { isLast: true, startAt: 0, maxResults: 100, values: [] });
      }
      return jsonRes(404, {});
    };

    const res = await checkReleaseForProject(requester, {
      projectKey: 'CPDEM',
      versionName: 'v1.0.0',
    });
    assert.equal(res.ok, true);
    assert.ok(maxActive <= 5 && maxActive >= 2, `Expected concurrency 2..5, got ${maxActive}`);
  });
});

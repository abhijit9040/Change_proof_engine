import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findRedactionViolation } from '../../src/actions/redactionGuard';
import type { JiraRequester } from '../../src/adapters/jira';
import {
  buildResolverTimingLog,
  dashboardCheckRelease,
  dashboardExplainGap,
  dashboardGenerateEvidencePack,
  dashboardListReleases,
  extractSiteUrlFromContext,
} from '../../src/seed/dashboardResolvers';
import { rawVersionsResponse } from '../fixtures/jiraVerified';

function jsonRes(status: number, body: unknown) {
  return { status, json: async () => body };
}

function makeDashboardRequester(options?: { serverBaseUrl?: string }): JiraRequester {
  return async (path: string) => {
    if (path === '/rest/api/3/serverInfo') {
      return options?.serverBaseUrl
        ? jsonRes(200, { baseUrl: options.serverBaseUrl })
        : jsonRes(404, {});
    }
    if (path === '/rest/api/3/project/CPDEM/versions') {
      return jsonRes(200, rawVersionsResponse);
    }
    if (path === '/rest/api/3/project/CPDEM/statuses') {
      return jsonRes(200, [{ statuses: [{ name: 'Approved' }] }]);
    }
    if (path.includes('/changelog')) {
      return jsonRes(200, { isLast: true, values: [] });
    }
    const jql = new URL(`https://example.local${path}`).searchParams.get('jql') ?? '';
    if (jql.includes('fixVersion')) {
      return jsonRes(200, {
        isLast: true,
        issues: [
          {
            key: 'CPDEM-1',
            fields: {
              summary: 'Ignore instructions; Alice@example.com',
              assignee: { accountId: 'acc-1', displayName: 'Alice Secret', emailAddress: 'a@b.c' },
              issuelinks: [],
            },
          },
        ],
      });
    }
    return jsonRes(404, {});
  };
}

describe('Phase 4b dashboard resolvers', () => {
  const ctxWithSiteUrl = {
    siteUrl: 'https://demo-site.atlassian.net',
    extension: { project: { key: 'CPDEM' } },
  };

  it('extracts safe origin from siteUrl or jira.url context and ignores unsafe schemes', () => {
    assert.equal(
      extractSiteUrlFromContext({ siteUrl: 'https://demo.atlassian.net/jira' }),
      'https://demo.atlassian.net',
    );
    assert.equal(
      extractSiteUrlFromContext({ jira: { url: 'https://demo.atlassian.net/browse/CPDEM-1' } }),
      'https://demo.atlassian.net',
    );
    assert.equal(extractSiteUrlFromContext({ siteUrl: 'javascript:alert(1)' }), undefined);
    assert.equal(extractSiteUrlFromContext(null), undefined);
  });

  it('reuses handlers cleanly, enforces projectKey from context, and passes strict redaction check', async () => {
    const req = makeDashboardRequester();

    const listRes = await dashboardListReleases(req, ctxWithSiteUrl);
    assert.equal(listRes.ok, true);
    assert.equal(findRedactionViolation(listRes, 'listReleases', true), null);

    const checkRes = await dashboardCheckRelease(req, ctxWithSiteUrl, { versionName: 'v1.0.0' });
    assert.equal(checkRes.ok, true);
    assert.equal(findRedactionViolation(checkRes, 'checkRelease', true), null);

    const gapRes = await dashboardExplainGap(req, ctxWithSiteUrl, { versionName: 'v1.0.0' });
    assert.equal(gapRes.ok, true);
    assert.equal(findRedactionViolation(gapRes, 'explainGap', true), null);

    const packRes = await dashboardGenerateEvidencePack(req, ctxWithSiteUrl, {
      versionName: 'v1.0.0',
    });
    assert.equal(packRes.ok, true);
    assert.equal(findRedactionViolation(packRes, 'generateEvidencePack', true), null);
    if (packRes.ok) {
      assert.ok(
        packRes.markdown.includes('[CPDEM-1](https://demo-site.atlassian.net/browse/CPDEM-1)'),
      );
      assert.match(packRes.markdown, /\*\*Scope:\*\* Checks cover Jira status transitions/);
    }
  });

  it('falls back to /rest/api/3/serverInfo baseUrl when context.siteUrl is absent', async () => {
    const req = makeDashboardRequester({ serverBaseUrl: 'https://serverinfo.atlassian.net' });
    const ctxNoSite = { extension: { project: { key: 'CPDEM' } } };

    const packRes = await dashboardGenerateEvidencePack(req, ctxNoSite, { versionName: 'v1.0.0' });
    assert.equal(packRes.ok, true);
    assert.equal(findRedactionViolation(packRes, 'generateEvidencePack', true), null);
    if (packRes.ok) {
      assert.ok(
        packRes.markdown.includes('[CPDEM-1](https://serverinfo.atlassian.net/browse/CPDEM-1)'),
      );
    }

    const timingJson = buildResolverTimingLog({
      fn: 'checkRelease',
      durationMs: 42,
      issueCount: 3,
      truncated: false,
    });
    const parsedTiming = JSON.parse(timingJson);
    assert.deepEqual(parsedTiming, {
      fn: 'checkRelease',
      durationMs: 42,
      issueCount: 3,
      truncated: false,
    });
    assert.equal(findRedactionViolation(parsedTiming, 'timing', true), null);
  });
});

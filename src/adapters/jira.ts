import type { RawChangeInput, RawJiraUser } from './collector';
import type { AdapterResult } from './types';

export const DEFAULT_PROJECT_KEY = 'CPDEM';
export const MAX_SEARCH_ISSUES = 50;
export const MAX_LINKED_BATCH = 50;
export const CHANGELOG_CONCURRENCY = 5;
const MAX_RETRY_AFTER_MS = 5000;
const DEFAULT_RETRY_AFTER_MS = 1000;

const PROJECT_KEY_RE = /^[A-Z][A-Z0-9]{1,9}$/;
const ISSUE_KEY_RE = /^[A-Z][A-Z0-9]{1,9}-\d+$/;

export type JiraResponse = {
  status: number;
  headers?: { get: (name: string) => string | null } | Record<string, string | undefined>;
  json: () => Promise<unknown>;
};

export type JiraRequester = (path: string) => Promise<JiraResponse>;

export type JiraAdapterOptions = {
  sleep?: (ms: number) => Promise<void>;
};

export type JiraVersion = {
  id: string;
  name: string;
  released: boolean;
  releaseDate?: string;
  archived?: boolean;
  projectId?: number;
};

export type JiraIssueRecord = {
  key: string;
  summary: string;
  statusName?: string;
  assignee: RawJiraUser | null;
  reporter: RawJiraUser | null;
  linkedIssueKeys: string[];
  issuelinksCount: number;
};

export type SearchIssuesResult = {
  issues: JiraIssueRecord[];
  truncated: boolean;
};

export type JiraChangelog = NonNullable<RawChangeInput['changelog']> & {
  pagesFetched?: number;
};

export type LinkedIssueDetail = {
  key: string;
  labels: string[];
  statusCategoryKey?: string;
};

export type LinkedLookupDiagnostics = {
  requestedCount: number;
  returnedCount: number;
  nextPageTokenPresent: boolean;
  isLast: boolean | null;
  missingCount: number;
};

function buildQueryPath(basePath: string, params: Record<string, string>): string {
  const query = Object.entries(params)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&');
  return `${basePath}?${query}`;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function validateProjectKey(projectKey: string): AdapterResult<string> {
  if (typeof projectKey !== 'string' || !PROJECT_KEY_RE.test(projectKey)) {
    return {
      ok: false,
      error: {
        code: 'invalid_project_key',
        message: 'Project key must match ^[A-Z][A-Z0-9]{1,9}$',
      },
    };
  }
  return { ok: true, value: projectKey };
}

export function validateIssueKey(issueKey: string): AdapterResult<string> {
  if (typeof issueKey !== 'string' || !ISSUE_KEY_RE.test(issueKey)) {
    return {
      ok: false,
      error: {
        code: 'invalid_issue_key',
        message: 'Issue key must match ^[A-Z][A-Z0-9]{1,9}-\\d+$',
      },
    };
  }
  return { ok: true, value: issueKey };
}

/**
 * Escapes backslashes and double quotes for JQL double-quoted string literals,
 * and replaces control/newline characters with spaces.
 */
export function escapeJqlString(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/[\r\n\0]/g, ' ');
}

function sanitizeUser(raw: unknown): RawJiraUser | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as { accountId?: unknown; displayName?: unknown };
  if (typeof candidate.accountId !== 'string' || candidate.accountId.length === 0) {
    return null;
  }
  return {
    accountId: candidate.accountId,
    ...(typeof candidate.displayName === 'string' ? { displayName: candidate.displayName } : {}),
  };
}

function readHeader(headers: JiraResponse['headers'], name: string): string | null {
  if (!headers) return null;
  if (typeof (headers as { get?: unknown }).get === 'function') {
    return (headers as { get: (n: string) => string | null }).get(name);
  }
  const record = headers as Record<string, string | undefined>;
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(record)) {
    if (k.toLowerCase() === target && typeof v === 'string') {
      return v;
    }
  }
  return null;
}

function parseRetryAfterMs(headers: JiraResponse['headers']): number {
  const raw = readHeader(headers, 'retry-after');
  if (!raw) return DEFAULT_RETRY_AFTER_MS;

  const trimmed = raw.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const ms = Math.round(Number(trimmed) * 1000);
    return Math.max(0, Math.min(MAX_RETRY_AFTER_MS, ms));
  }
  return DEFAULT_RETRY_AFTER_MS;
}

async function requestJson(
  requester: JiraRequester,
  path: string,
  options?: JiraAdapterOptions,
): Promise<AdapterResult<unknown>> {
  const sleep = options?.sleep ?? defaultSleep;

  const attempt = async (): Promise<
    { kind: 'ok'; data: unknown } | { kind: '429'; retryMs: number } | { kind: 'err'; res: AdapterResult<never> }
  > => {
    let response: JiraResponse;
    try {
      response = await requester(path);
    } catch {
      return {
        kind: 'err',
        res: {
          ok: false,
          error: { code: 'request_failed', message: 'Jira API request failed' },
        },
      };
    }

    if (response.status === 429) {
      return { kind: '429', retryMs: parseRetryAfterMs(response.headers) };
    }

    if (response.status < 200 || response.status >= 300) {
      return {
        kind: 'err',
        res: {
          ok: false,
          error: {
            code: response.status === 404 ? 'not_found' : 'http_error',
            message: `Jira API returned HTTP ${response.status}`,
            httpStatus: response.status,
          },
        },
      };
    }

    try {
      const data = await response.json();
      return { kind: 'ok', data };
    } catch {
      return {
        kind: 'err',
        res: {
          ok: false,
          error: {
            code: 'invalid_json',
            message: 'Jira API returned invalid JSON',
            httpStatus: response.status,
          },
        },
      };
    }
  };

  const first = await attempt();
  if (first.kind === 'ok') return { ok: true, value: first.data };
  if (first.kind === 'err') return first.res;

  await sleep(first.retryMs);

  const second = await attempt();
  if (second.kind === 'ok') return { ok: true, value: second.data };
  if (second.kind === 'err') return second.res;
  return {
    ok: false,
    error: {
      code: 'rate_limited',
      message: 'Jira API rate limited (HTTP 429) after retry',
      httpStatus: 429,
    },
  };
}

export async function listVersions(
  requester: JiraRequester,
  projectKey: string,
  options?: JiraAdapterOptions,
): Promise<AdapterResult<JiraVersion[]>> {
  const validKey = validateProjectKey(projectKey);
  if (!validKey.ok) return validKey;

  const res = await requestJson(
    requester,
    `/rest/api/3/project/${encodeURIComponent(validKey.value)}/versions`,
    options,
  );
  if (!res.ok) return res;

  if (!Array.isArray(res.value)) {
    return {
      ok: false,
      error: { code: 'invalid_shape', message: 'Expected array from project versions endpoint' },
    };
  }

  const versions: JiraVersion[] = [];
  for (const item of res.value) {
    if (!item || typeof item !== 'object') continue;
    const v = item as Record<string, unknown>;
    if (typeof v.name !== 'string' || typeof v.released !== 'boolean') continue;
    versions.push({
      id: typeof v.id === 'string' ? v.id : String(v.id ?? ''),
      name: v.name,
      released: v.released,
      ...(typeof v.releaseDate === 'string' ? { releaseDate: v.releaseDate } : {}),
      ...(typeof v.archived === 'boolean' ? { archived: v.archived } : {}),
      ...(typeof v.projectId === 'number' ? { projectId: v.projectId } : {}),
    });
  }

  return { ok: true, value: versions };
}

function extractLinkedKeys(issuelinks: unknown): string[] {
  if (!Array.isArray(issuelinks)) return [];
  const keys = new Set<string>();
  for (const link of issuelinks) {
    if (!link || typeof link !== 'object') continue;
    const l = link as {
      outwardIssue?: { key?: unknown };
      inwardIssue?: { key?: unknown };
    };
    if (typeof l.outwardIssue?.key === 'string' && ISSUE_KEY_RE.test(l.outwardIssue.key)) {
      keys.add(l.outwardIssue.key);
    }
    if (typeof l.inwardIssue?.key === 'string' && ISSUE_KEY_RE.test(l.inwardIssue.key)) {
      keys.add(l.inwardIssue.key);
    }
  }
  return [...keys];
}

export async function searchIssuesByFixVersion(
  requester: JiraRequester,
  projectKey: string,
  versionName: string,
  options?: JiraAdapterOptions,
): Promise<AdapterResult<SearchIssuesResult>> {
  const validKey = validateProjectKey(projectKey);
  if (!validKey.ok) return validKey;

  if (typeof versionName !== 'string' || versionName.trim().length === 0) {
    return {
      ok: false,
      error: { code: 'invalid_version_name', message: 'Version name must be non-empty' },
    };
  }

  const jql = `project = ${validKey.value} AND fixVersion = "${escapeJqlString(versionName)}" ORDER BY key ASC`;
  // Never fetch issue summary over JQL: Jira free text is untrusted and excluded from outputs.
  const fields = 'assignee,reporter,labels,status,fixVersions,issuelinks';
  const issues: JiraIssueRecord[] = [];
  const seenTokens = new Set<string>();
  let nextPageToken: string | undefined;
  let truncated = false;

  while (issues.length < MAX_SEARCH_ISSUES) {
    const remaining = MAX_SEARCH_ISSUES - issues.length;
    const queryParams: Record<string, string> = {
      jql,
      fields,
      maxResults: String(remaining),
    };
    if (nextPageToken !== undefined) {
      queryParams.nextPageToken = nextPageToken;
    }

    const res = await requestJson(
      requester,
      buildQueryPath('/rest/api/3/search/jql', queryParams),
      options,
    );
    if (!res.ok) return res;

    if (!res.value || typeof res.value !== 'object') {
      return {
        ok: false,
        error: { code: 'invalid_shape', message: 'Invalid search response shape' },
      };
    }

    const page = res.value as {
      isLast?: unknown;
      nextPageToken?: unknown;
      issues?: unknown;
    };
    if (!Array.isArray(page.issues)) {
      return {
        ok: false,
        error: { code: 'invalid_shape', message: 'Search response missing issues array' },
      };
    }
    if (typeof page.isLast !== 'boolean') {
      return {
        ok: false,
        error: { code: 'incomplete_search', message: 'Search response missing isLast flag' },
      };
    }

    for (const rawIssue of page.issues) {
      if (issues.length >= MAX_SEARCH_ISSUES) {
        truncated = true;
        break;
      }
      if (!rawIssue || typeof rawIssue !== 'object') continue;
      const item = rawIssue as { key?: unknown; fields?: Record<string, unknown> };
      if (typeof item.key !== 'string') continue;

      const f = item.fields ?? {};
      const statusObj = f.status as { name?: unknown } | undefined;
      issues.push({
        key: item.key,
        // Summary is intentionally omitted (blanked) to prevent Jira free-text prompt injection.
        summary: '',
        ...(typeof statusObj?.name === 'string' ? { statusName: statusObj.name } : {}),
        assignee: sanitizeUser(f.assignee),
        reporter: sanitizeUser(f.reporter),
        linkedIssueKeys: extractLinkedKeys(f.issuelinks),
        issuelinksCount: Array.isArray(f.issuelinks) ? f.issuelinks.length : 0,
      });
    }

    const token =
      typeof page.nextPageToken === 'string' && page.nextPageToken.length > 0
        ? page.nextPageToken
        : undefined;

    if (page.isLast === true) {
      break;
    }

    if (issues.length >= MAX_SEARCH_ISSUES) {
      truncated = true;
      break;
    }

    if (!token || seenTokens.has(token)) {
      return {
        ok: false,
        error: {
          code: 'incomplete_search',
          message: 'Search response reported isLast=false without a new nextPageToken',
        },
      };
    }

    seenTokens.add(token);
    nextPageToken = token;
  }

  return {
    ok: true,
    value: { issues, truncated },
  };
}

export async function fetchChangelog(
  requester: JiraRequester,
  issueKey: string,
  options?: JiraAdapterOptions,
): Promise<AdapterResult<JiraChangelog>> {
  const validKey = validateIssueKey(issueKey);
  if (!validKey.ok) return validKey;

  const values: JiraChangelog['values'] = [];
  let startAt = 0;
  let pagesFetched = 0;

  while (true) {
    pagesFetched += 1;
    const res = await requestJson(
      requester,
      buildQueryPath(`/rest/api/3/issue/${encodeURIComponent(validKey.value)}/changelog`, {
        startAt: String(startAt),
        maxResults: '100',
      }),
      options,
    );
    if (!res.ok) return res;

    if (!res.value || typeof res.value !== 'object') {
      return {
        ok: false,
        error: { code: 'invalid_shape', message: 'Invalid changelog response shape' },
      };
    }

    const page = res.value as {
      isLast?: unknown;
      values?: unknown;
    };
    if (!Array.isArray(page.values)) {
      return {
        ok: false,
        error: { code: 'invalid_shape', message: 'Changelog response missing values array' },
      };
    }
    if (typeof page.isLast !== 'boolean') {
      return {
        ok: false,
        error: {
          code: 'incomplete_changelog',
          message: 'Changelog response missing isLast flag',
        },
      };
    }

    for (const rawEntry of page.values) {
      if (!rawEntry || typeof rawEntry !== 'object') continue;
      const entry = rawEntry as {
        created?: unknown;
        author?: unknown;
        items?: unknown;
      };
      if (typeof entry.created !== 'string' || !Array.isArray(entry.items)) continue;

      const author = sanitizeUser(entry.author);
      const items = entry.items
        .filter((i): i is { field?: unknown; fromString?: unknown; toString?: unknown } =>
          Boolean(i && typeof i === 'object'),
        )
        .filter((i): i is { field: string; fromString?: unknown; toString?: unknown } =>
          typeof i.field === 'string',
        )
        .map((i) => ({
          field: i.field,
          fromString:
            typeof i.fromString === 'string' || i.fromString === null ? i.fromString : undefined,
          toString:
            typeof i.toString === 'string' || i.toString === null ? i.toString : undefined,
        }));

      values.push({
        created: entry.created,
        ...(author ? { author } : {}),
        items,
      });
    }

    if (page.isLast === true) {
      return {
        ok: true,
        value: { complete: true, values, pagesFetched },
      };
    }

    if (page.values.length === 0) {
      return {
        ok: false,
        error: {
          code: 'incomplete_changelog',
          message: 'Changelog pagination reported isLast=false with empty values page',
        },
      };
    }

    startAt += page.values.length;
  }
}

export async function listProjectStatusNames(
  requester: JiraRequester,
  projectKey: string,
  options?: JiraAdapterOptions,
): Promise<AdapterResult<string[]>> {
  const validKey = validateProjectKey(projectKey);
  if (!validKey.ok) return validKey;

  const res = await requestJson(
    requester,
    `/rest/api/3/project/${encodeURIComponent(validKey.value)}/statuses`,
    options,
  );
  if (!res.ok) return res;

  if (!Array.isArray(res.value)) {
    return {
      ok: false,
      error: { code: 'invalid_shape', message: 'Expected array from project statuses endpoint' },
    };
  }

  const names = new Set<string>();
  for (const issueTypeEntry of res.value) {
    if (!issueTypeEntry || typeof issueTypeEntry !== 'object') continue;
    const statuses = (issueTypeEntry as { statuses?: unknown }).statuses;
    if (!Array.isArray(statuses)) continue;
    for (const statusEntry of statuses) {
      if (!statusEntry || typeof statusEntry !== 'object') continue;
      const name = (statusEntry as { name?: unknown }).name;
      if (typeof name === 'string' && name.trim().length > 0) {
        names.add(name);
      }
    }
  }

  return { ok: true, value: [...names] };
}

export function buildLinkedIssueBatchPath(
  keys: readonly string[],
  nextPageToken?: string,
): string {
  const jql = `key in (${keys.map((k) => `"${k}"`).join(',')})`;
  const params: Record<string, string> = {
    jql,
    fields: 'labels,status',
    maxResults: String(MAX_LINKED_BATCH),
  };
  if (nextPageToken !== undefined) {
    params.nextPageToken = nextPageToken;
  }
  return buildQueryPath('/rest/api/3/search/jql', params);
}

export function buildRedactedLinkedBatchPaths(keys: readonly string[]): string[] {
  const uniqueKeys: string[] = [];
  const seen = new Set<string>();
  for (const key of keys) {
    if (ISSUE_KEY_RE.test(key) && !seen.has(key)) {
      seen.add(key);
      uniqueKeys.push(key);
    }
  }
  const paths: string[] = [];
  for (let i = 0; i < uniqueKeys.length; i += MAX_LINKED_BATCH) {
    const chunk = uniqueKeys.slice(i, i + MAX_LINKED_BATCH);
    const placeholders = chunk.map((_, idx) => `<KEY_${idx + 1}>`);
    paths.push(buildLinkedIssueBatchPath(placeholders));
  }
  return paths;
}

export async function fetchLinkedIssueDetailsDetailed(
  requester: JiraRequester,
  keys: readonly string[],
  options?: JiraAdapterOptions,
): Promise<{
  result: AdapterResult<Record<string, LinkedIssueDetail>>;
  diagnostics: LinkedLookupDiagnostics;
}> {
  const uniqueKeys: string[] = [];
  const seen = new Set<string>();

  for (const key of keys) {
    const valid = validateIssueKey(key);
    if (!valid.ok) {
      return {
        result: valid,
        diagnostics: {
          requestedCount: keys.length,
          returnedCount: 0,
          nextPageTokenPresent: false,
          isLast: null,
          missingCount: keys.length,
        },
      };
    }
    if (!seen.has(valid.value)) {
      seen.add(valid.value);
      uniqueKeys.push(valid.value);
    }
  }

  const result: Record<string, LinkedIssueDetail> = {};
  if (uniqueKeys.length === 0) {
    return {
      result: { ok: true, value: result },
      diagnostics: {
        requestedCount: 0,
        returnedCount: 0,
        nextPageTokenPresent: false,
        isLast: true,
        missingCount: 0,
      },
    };
  }

  let anyNextPageToken = false;
  let lastIsLast: boolean | null = null;

  const makeDiagnostics = (): LinkedLookupDiagnostics => {
    const returnedCount = uniqueKeys.filter((k) => k in result).length;
    return {
      requestedCount: uniqueKeys.length,
      returnedCount,
      nextPageTokenPresent: anyNextPageToken,
      isLast: lastIsLast,
      missingCount: uniqueKeys.length - returnedCount,
    };
  };

  for (let i = 0; i < uniqueKeys.length; i += MAX_LINKED_BATCH) {
    const chunk = uniqueKeys.slice(i, i + MAX_LINKED_BATCH);
    const seenTokens = new Set<string>();
    let nextPageToken: string | undefined;

    while (true) {
      const res = await requestJson(
        requester,
        buildLinkedIssueBatchPath(chunk, nextPageToken),
        options,
      );
      if (!res.ok) {
        return { result: res, diagnostics: makeDiagnostics() };
      }

      if (!res.value || typeof res.value !== 'object') {
        return {
          result: {
            ok: false,
            error: { code: 'invalid_shape', message: 'Invalid linked-issues response shape' },
          },
          diagnostics: makeDiagnostics(),
        };
      }

      const page = res.value as { isLast?: unknown; nextPageToken?: unknown; issues?: unknown };
      if (!Array.isArray(page.issues)) {
        return {
          result: {
            ok: false,
            error: { code: 'invalid_shape', message: 'Linked-issues response missing issues array' },
          },
          diagnostics: makeDiagnostics(),
        };
      }

      const token =
        typeof page.nextPageToken === 'string' && page.nextPageToken.length > 0
          ? page.nextPageToken
          : undefined;
      if (token !== undefined) {
        anyNextPageToken = true;
      }
      lastIsLast = typeof page.isLast === 'boolean' ? page.isLast : null;

      for (const rawIssue of page.issues) {
        if (!rawIssue || typeof rawIssue !== 'object') continue;
        const item = rawIssue as { key?: unknown; fields?: Record<string, unknown> };
        if (typeof item.key !== 'string') continue;

        const f = item.fields ?? {};
        const labels = Array.isArray(f.labels)
          ? f.labels.filter((l): l is string => typeof l === 'string')
          : [];
        const status = f.status as { statusCategory?: { key?: unknown } } | undefined;
        const statusCategoryKey =
          typeof status?.statusCategory?.key === 'string' ? status.statusCategory.key : undefined;

        result[item.key] = {
          key: item.key,
          labels,
          ...(statusCategoryKey !== undefined ? { statusCategoryKey } : {}),
        };
      }

      if (page.isLast === true || !token) {
        break;
      }

      if (seenTokens.has(token)) {
        return {
          result: {
            ok: false,
            error: {
              code: 'incomplete_linked_lookup',
              message: 'Linked-issues lookup repeated nextPageToken',
            },
          },
          diagnostics: makeDiagnostics(),
        };
      }

      seenTokens.add(token);
      nextPageToken = token;
    }
  }

  const diagnostics = makeDiagnostics();
  if (diagnostics.missingCount > 0) {
    return {
      result: {
        ok: false,
        error: {
          code: 'incomplete_linked_lookup',
          message: `Linked-issues lookup missing ${diagnostics.missingCount} requested issue(s)`,
        },
      },
      diagnostics,
    };
  }

  return {
    result: { ok: true, value: result },
    diagnostics,
  };
}

export async function fetchLinkedIssueDetails(
  requester: JiraRequester,
  keys: readonly string[],
  options?: JiraAdapterOptions,
): Promise<AdapterResult<Record<string, LinkedIssueDetail>>> {
  const { result } = await fetchLinkedIssueDetailsDetailed(requester, keys, options);
  return result;
}

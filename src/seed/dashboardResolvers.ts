import {
  handleCheckRelease,
  handleExplainGap,
  handleGenerateEvidencePack,
  handleListReleases,
  type CheckReleaseOutput,
  type ExplainGapOutput,
  type GenerateEvidencePackOutput,
  type ListReleasesOutput,
} from '../actions/handlers';
import { findRedactionViolation } from '../actions/redactionGuard';
import type { JiraRequester } from '../adapters/jira';

function extractOrigin(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
    return parsed.origin;
  } catch {
    return undefined;
  }
}

/**
 * Extracts a safe site origin from UI Kit, resolver, or Rovo action context if present.
 */
export function extractSiteUrlFromContext(contextOrPayload: unknown): string | undefined {
  if (!contextOrPayload || typeof contextOrPayload !== 'object') return undefined;
  const record = contextOrPayload as Record<string, unknown>;

  const direct = extractOrigin(record.siteUrl);
  if (direct) return direct;

  if (record.jira && typeof record.jira === 'object') {
    const jiraUrl = extractOrigin((record.jira as Record<string, unknown>).url);
    if (jiraUrl) return jiraUrl;
  }

  if (record.context && typeof record.context === 'object') {
    const nested = extractSiteUrlFromContext(record.context);
    if (nested) return nested;
  }

  return undefined;
}

/**
 * Extracts projectKey authoritatively from Forge resolver context.
 */
export function extractProjectKeyFromContext(context: unknown): string {
  if (!context || typeof context !== 'object') return '';
  const ext = (context as Record<string, unknown>).extension;
  if (!ext || typeof ext !== 'object') return '';
  const project = (ext as Record<string, unknown>).project;
  if (!project || typeof project !== 'object') return '';
  const key = (project as Record<string, unknown>).key;
  return typeof key === 'string' ? key : '';
}

/**
 * Queries /rest/api/3/serverInfo (requires no OAuth scopes) as a fallback for baseUrl.
 */
export async function resolveServerBaseUrl(
  requester: JiraRequester,
): Promise<string | undefined> {
  try {
    const res = await requester('/rest/api/3/serverInfo');
    if (res.status < 200 || res.status >= 300) return undefined;
    const data = (await res.json()) as { baseUrl?: unknown } | null;
    return extractOrigin(data?.baseUrl);
  } catch {
    return undefined;
  }
}

function guardOutput<T extends Record<string, unknown>>(
  actionName: string,
  output: T,
): T | { ok: false; error: { code: string; message: string } } {
  const violation = findRedactionViolation(output, actionName, true);
  if (violation) {
    return {
      ok: false,
      error: {
        code: 'redaction_guard_triggered',
        message: `Resolver output blocked by redaction guard (${violation.pattern})`,
      },
    };
  }
  return output;
}

export type ResolverTimingEntry = {
  fn: string;
  durationMs: number;
  issueCount: number;
  truncated: boolean;
};

/**
 * Formats one structured JSON timing log line without ids, names, or emails.
 */
export function buildResolverTimingLog(entry: ResolverTimingEntry): string {
  return JSON.stringify({
    fn: entry.fn,
    durationMs: entry.durationMs,
    issueCount: entry.issueCount,
    truncated: entry.truncated,
  });
}

export async function dashboardListReleases(
  requester: JiraRequester,
  context: unknown,
): Promise<ListReleasesOutput> {
  const projectKey = extractProjectKeyFromContext(context);
  const res = await handleListReleases(requester, { projectKey });
  return guardOutput('dashboardListReleases', res);
}

export async function dashboardCheckRelease(
  requester: JiraRequester,
  context: unknown,
  payload?: { versionName?: unknown },
): Promise<CheckReleaseOutput> {
  const projectKey = extractProjectKeyFromContext(context);
  const res = await handleCheckRelease(requester, {
    projectKey,
    versionName: payload?.versionName,
  });
  return guardOutput('dashboardCheckRelease', res);
}

export async function dashboardExplainGap(
  requester: JiraRequester,
  context: unknown,
  payload?: { versionName?: unknown; issueKey?: unknown },
): Promise<ExplainGapOutput> {
  const projectKey = extractProjectKeyFromContext(context);
  const res = await handleExplainGap(requester, {
    projectKey,
    versionName: payload?.versionName,
    issueKey: payload?.issueKey,
  });
  return guardOutput('dashboardExplainGap', res);
}

export async function dashboardGenerateEvidencePack(
  requester: JiraRequester,
  context: unknown,
  payload?: { versionName?: unknown },
): Promise<GenerateEvidencePackOutput> {
  const projectKey = extractProjectKeyFromContext(context);
  const baseUrl =
    extractSiteUrlFromContext(context) ?? (await resolveServerBaseUrl(requester));
  const res = await handleGenerateEvidencePack(
    requester,
    {
      projectKey,
      versionName: payload?.versionName,
    },
    { baseUrl },
  );
  return guardOutput('dashboardGenerateEvidencePack', res);
}

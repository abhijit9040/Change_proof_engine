import { isApprovedStatus } from '../engine/controls';
import { evaluateRelease } from '../engine/evaluate';
import type { ReleaseContext, ReleaseReport } from '../engine/types';
import { collectChange, type RawChangeInput } from './collector';
import {
  buildRedactedLinkedBatchPaths,
  CHANGELOG_CONCURRENCY,
  fetchChangelog,
  fetchLinkedIssueDetailsDetailed,
  listProjectStatusNames,
  listVersions,
  searchIssuesByFixVersion,
  validateProjectKey,
  type JiraAdapterOptions,
  type JiraChangelog,
  type JiraRequester,
  type LinkedIssueDetail,
  type LinkedLookupDiagnostics,
} from './jira';
import type { AdapterError, AdapterResult } from './types';

export type CheckReleaseParams = {
  projectKey: string;
  versionName: string;
};

export type SourceDiagnostic = {
  state: 'ok' | 'failed';
  errorCode?: string;
  httpStatus?: number | null;
};

export type ChangeDiagnostics = {
  sources: {
    issue: SourceDiagnostic;
    changelog: SourceDiagnostic;
    links: SourceDiagnostic;
  };
  changelogPagesFetched: number;
  statusItemsCount: number;
  statusTransitions: string[];
  collectorNotes: string[];
  issuelinksCount: number;
  linkedKeysCount: number;
};

export type CheckReleaseDiagnostics = {
  linkedBatchRequestPaths: string[];
  linkedLookup: LinkedLookupDiagnostics;
  projectStatusNames: string[];
  notes: string[];
  changes: Record<string, ChangeDiagnostics>;
};

export type ChangeEvidenceDetail = {
  currentStatus?: string;
  approvedAt?: string;
  transition?: string;
};

function sanitizeStatusForOutput(raw?: string): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 50);
  return cleaned || undefined;
}

export type CheckReleaseOutcome = {
  report: ReleaseReport;
  ctx: ReleaseContext;
  truncated: boolean;
  notes: string[];
  diagnostics: CheckReleaseDiagnostics;
  evidenceDetails: Record<string, ChangeEvidenceDetail>;
};

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      results[current] = await worker(items[current]);
    }
  }

  const workerCount = Math.min(limit, items.length);
  const runners = Array.from({ length: workerCount }, () => runWorker());
  await Promise.all(runners);
  return results;
}

export async function checkReleaseForProject(
  requester: JiraRequester,
  params: CheckReleaseParams,
  options?: JiraAdapterOptions,
): Promise<AdapterResult<CheckReleaseOutcome>> {
  const validProject = validateProjectKey(params.projectKey);
  if (!validProject.ok) return validProject;

  if (typeof params.versionName !== 'string' || params.versionName.trim().length === 0) {
    return {
      ok: false,
      error: { code: 'invalid_version_name', message: 'Version name must be non-empty' },
    };
  }

  const versionsRes = await listVersions(requester, validProject.value, options);
  if (!versionsRes.ok) return versionsRes;

  const targetLower = params.versionName.trim().toLowerCase();
  const matchedVersion = versionsRes.value.find(
    (v) => v.name.trim().toLowerCase() === targetLower,
  );
  if (!matchedVersion) {
    return {
      ok: false,
      error: {
        code: 'version_not_found',
        message: `Fix version "${params.versionName.trim()}" was not found in project ${validProject.value}`,
      },
    };
  }

  const ctx: ReleaseContext = {
    versionName: matchedVersion.name,
    released: matchedVersion.released,
    ...(matchedVersion.releaseDate !== undefined ? { releaseDate: matchedVersion.releaseDate } : {}),
  };

  const searchRes = await searchIssuesByFixVersion(
    requester,
    validProject.value,
    matchedVersion.name,
    options,
  );
  if (!searchRes.ok) return searchRes;

  const { issues, truncated } = searchRes.value;
  const allLinkedKeys = issues.flatMap((issue) => issue.linkedIssueKeys);
  const linkedBatchRequestPaths = buildRedactedLinkedBatchPaths(allLinkedKeys);
  const [statusesRes, linkedLookup] = await Promise.all([
    listProjectStatusNames(requester, validProject.value, options),
    fetchLinkedIssueDetailsDetailed(requester, allLinkedKeys, options),
  ]);
  const linkedDetailsRes = linkedLookup.result;
  const linkedDetailsMap: Record<string, LinkedIssueDetail> | null = linkedDetailsRes.ok
    ? linkedDetailsRes.value
    : null;

  const projectStatusNames = statusesRes.ok ? statusesRes.value : [];
  const diagnosticNotes: string[] = [];
  if (!statusesRes.ok) {
    diagnosticNotes.push(`project statuses lookup failed: ${statusesRes.error.code}`);
  } else if (!projectStatusNames.some((name) => isApprovedStatus(name))) {
    diagnosticNotes.push("no status named 'Approved' exists in this project");
  }

  const changelogResults = await mapWithConcurrency(
    issues,
    CHANGELOG_CONCURRENCY,
    async (issue): Promise<AdapterResult<JiraChangelog>> =>
      fetchChangelog(requester, issue.key, options),
  );

  const collectorNotes: string[] = [];
  if (!linkedDetailsRes.ok && allLinkedKeys.length > 0) {
    collectorNotes.push(`linked issue lookup failed: ${linkedDetailsRes.error.code}`);
  }

  const changeDiagnostics: Record<string, ChangeDiagnostics> = {};
  const evidenceDetails: Record<string, ChangeEvidenceDetail> = {};

  const records = issues.map((issue, idx) => {
    let linkedIssues: RawChangeInput['linkedIssues'];
    let linksDiag: SourceDiagnostic;
    if (issue.linkedIssueKeys.length === 0) {
      linkedIssues = [];
      linksDiag = { state: 'ok' };
    } else if (linkedDetailsMap === null) {
      linkedIssues = null;
      const err: AdapterError | undefined = linkedDetailsRes.ok
        ? undefined
        : linkedDetailsRes.error;
      linksDiag = {
        state: 'failed',
        ...(err ? { errorCode: err.code, httpStatus: err.httpStatus ?? null } : {}),
      };
    } else {
      linksDiag = { state: 'ok' };
      linkedIssues = issue.linkedIssueKeys.map((key) => {
        const detail = linkedDetailsMap[key];
        return detail
          ? {
              key: detail.key,
              labels: detail.labels,
              statusCategoryKey: detail.statusCategoryKey,
            }
          : { key, labels: [], statusCategoryKey: 'unknown' };
      });
    }

    const clRes = changelogResults[idx];
    const rawChangelog = clRes.ok ? clRes.value : null;
    // Sanitize Jira status names before passing into the collector so no >50-char or control-char status enters citations or notes.
    const changelog = rawChangelog
      ? {
          ...rawChangelog,
          values: rawChangelog.values.map((entry) => ({
            ...entry,
            items: entry.items.map((item) =>
              item.field === 'status'
                ? {
                    ...item,
                    ...(typeof item.fromString === 'string'
                      ? { fromString: sanitizeStatusForOutput(item.fromString) ?? '' }
                      : {}),
                    ...(typeof item.toString === 'string'
                      ? { toString: sanitizeStatusForOutput(item.toString) ?? '' }
                      : {}),
                  }
                : item,
            ),
          })),
        }
      : null;
    const changelogDiag: SourceDiagnostic = clRes.ok
      ? { state: 'ok' }
      : {
          state: 'failed',
          errorCode: clRes.error.code,
          httpStatus: clRes.error.httpStatus ?? null,
        };

    const rawInput: RawChangeInput = {
      issue: {
        key: issue.key,
        fields: {
          // Pass an empty string for ChangeRecord.summary (required by engine types): free text is never rendered.
          summary: '',
          assignee: issue.assignee,
          reporter: issue.reporter,
        },
      },
      changelog,
      linkedIssues,
    };

    const collected = collectChange(rawInput);
    for (const note of collected.notes) {
      collectorNotes.push(`${issue.key}: ${note}`);
    }

    const statusItemsCount = changelog
      ? changelog.values.reduce(
          (sum, entry) => sum + entry.items.filter((item) => item.field === 'status').length,
          0,
        )
      : 0;

    changeDiagnostics[issue.key] = {
      sources: {
        issue: { state: 'ok' },
        changelog: changelogDiag,
        links: linksDiag,
      },
      changelogPagesFetched: changelog?.pagesFetched ?? 0,
      statusItemsCount,
      statusTransitions: collected.statusTransitions,
      collectorNotes: [...collected.notes],
      issuelinksCount: issue.issuelinksCount,
      linkedKeysCount: issue.linkedIssueKeys.length,
    };

    const safeCurrentStatus = sanitizeStatusForOutput(issue.statusName);
    const safeTransitionFrom = sanitizeStatusForOutput(collected.record.approvalTransition?.from);
    const safeTransitionTo = sanitizeStatusForOutput(collected.record.approvalTransition?.to);

    evidenceDetails[issue.key] = {
      ...(safeCurrentStatus ? { currentStatus: safeCurrentStatus } : {}),
      ...(collected.record.approvedAt ? { approvedAt: collected.record.approvedAt } : {}),
      ...(safeTransitionFrom && safeTransitionTo
        ? { transition: `${safeTransitionFrom}>${safeTransitionTo}` }
        : {}),
    };

    return collected.record;
  });

  const engineReport = evaluateRelease(records, ctx);
  const truncationNote = 'release truncated at 50 issues; full evaluation required before sign-off';

  const report: ReleaseReport = truncated
    ? {
        ...engineReport,
        ready: false,
        notes: [...engineReport.notes, truncationNote],
      }
    : engineReport;

  const notes = truncated ? [...collectorNotes, truncationNote] : collectorNotes;

  return {
    ok: true,
    value: {
      report,
      ctx,
      truncated,
      notes,
      diagnostics: {
        linkedBatchRequestPaths,
        linkedLookup: linkedLookup.diagnostics,
        projectStatusNames,
        notes: diagnosticNotes,
        changes: changeDiagnostics,
      },
      evidenceDetails,
    },
  };
}

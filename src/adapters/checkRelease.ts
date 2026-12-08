import { evaluateRelease } from '../engine/evaluate';
import type { ReleaseContext, ReleaseReport } from '../engine/types';
import { collectChange, type RawChangeInput } from './collector';
import {
  CHANGELOG_CONCURRENCY,
  fetchChangelog,
  fetchLinkedIssueDetails,
  listVersions,
  searchIssuesByFixVersion,
  validateProjectKey,
  type JiraAdapterOptions,
  type JiraChangelog,
  type JiraRequester,
  type LinkedIssueDetail,
} from './jira';
import type { AdapterResult } from './types';

export type CheckReleaseParams = {
  projectKey: string;
  versionName: string;
};

export type CheckReleaseOutcome = {
  report: ReleaseReport;
  ctx: ReleaseContext;
  truncated: boolean;
  notes: string[];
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
  const linkedDetailsRes = await fetchLinkedIssueDetails(requester, allLinkedKeys, options);
  const linkedDetailsMap: Record<string, LinkedIssueDetail> | null = linkedDetailsRes.ok
    ? linkedDetailsRes.value
    : null;

  const changelogs = await mapWithConcurrency(
    issues,
    CHANGELOG_CONCURRENCY,
    async (issue): Promise<JiraChangelog | null> => {
      const clRes = await fetchChangelog(requester, issue.key, options);
      return clRes.ok ? clRes.value : null;
    },
  );

  const collectorNotes: string[] = [];
  if (!linkedDetailsRes.ok && allLinkedKeys.length > 0) {
    collectorNotes.push(`linked issue lookup failed: ${linkedDetailsRes.error.code}`);
  }

  const records = issues.map((issue, idx) => {
    let linkedIssues: RawChangeInput['linkedIssues'];
    if (issue.linkedIssueKeys.length === 0) {
      linkedIssues = [];
    } else if (linkedDetailsMap === null) {
      linkedIssues = null;
    } else {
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

    const rawInput: RawChangeInput = {
      issue: {
        key: issue.key,
        fields: {
          summary: issue.summary,
          assignee: issue.assignee,
          reporter: issue.reporter,
        },
      },
      changelog: changelogs[idx],
      linkedIssues,
    };

    const collected = collectChange(rawInput);
    for (const note of collected.notes) {
      collectorNotes.push(`${issue.key}: ${note}`);
    }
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
    },
  };
}

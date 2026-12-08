import { isApprovedStatus, parseIsoTimestampToUtcMs } from '../engine/controls';
import type { ChangeRecord, LinkedIssue, SourceState } from '../engine/types';

export type RawJiraUser = {
  accountId: string;
  displayName?: string;
};

export type RawChangeInput = {
  issue: {
    key: string;
    fields: {
      summary?: string;
      assignee?: RawJiraUser | null;
      reporter?: RawJiraUser | null;
    };
  } | null;
  changelog: {
    complete: boolean;
    values: Array<{
      created: string;
      author?: RawJiraUser;
      items: Array<{
        field: string;
        fromString?: string | null;
        toString?: string | null;
      }>;
    }>;
  } | null;
  linkedIssues: Array<{
    key: string;
    labels: string[];
    statusCategoryKey?: string;
  }> | null;
  confluenceOk?: boolean;
  graphOk?: boolean;
};

export const PRE_APPROVAL_STATUSES: readonly string[] = [
  'To Do',
  'Backlog',
  'In Progress',
  'In Review',
  'Reopened',
];
export const POST_APPROVAL_STATUSES: readonly string[] = ['Done'];

export type CollectResult = {
  record: ChangeRecord;
  notes: string[];
  statusTransitions: string[];
};

type StatusTransition = {
  created: string;
  createdMs: number;
  entryIndex: number;
  itemIndex: number;
  authorAccountId?: string;
  authorName?: string;
  from: string;
  to: string;
};

function mapEnrichmentSource(ok: boolean | undefined): SourceState {
  if (ok === undefined) return 'not_requested';
  return ok ? 'ok' : 'failed';
}

function mapStatusCategory(key?: string): LinkedIssue['statusCategory'] {
  if (key === 'done' || key === 'new' || key === 'indeterminate') {
    return key;
  }
  return 'unknown';
}

function extractAuthor(
  issue: RawChangeInput['issue'],
): { authorAccountId?: string; authorName?: string } {
  if (!issue) return {};
  const actor = issue.fields.assignee?.accountId
    ? issue.fields.assignee
    : issue.fields.reporter?.accountId
      ? issue.fields.reporter
      : null;

  if (!actor) return {};
  return {
    authorAccountId: actor.accountId,
    ...(actor.displayName !== undefined ? { authorName: actor.displayName } : {}),
  };
}

function matchesStatusList(status: string, list: readonly string[]): boolean {
  const normalized = status.trim().toLowerCase();
  return list.some((candidate) => candidate.trim().toLowerCase() === normalized);
}

function extractApprovalFromChangelog(
  changelog: NonNullable<RawChangeInput['changelog']>,
): {
  approvedAt?: string;
  approverAccountId?: string;
  approverName?: string;
  approvalTransition?: { from: string; to: string };
  notes: string[];
  statusTransitions: string[];
} {
  const transitions: StatusTransition[] = [];
  const notes: string[] = [];

  for (let entryIndex = 0; entryIndex < changelog.values.length; entryIndex += 1) {
    const entry = changelog.values[entryIndex];
    const statusItems = entry.items.filter((item) => item.field === 'status');
    if (statusItems.length === 0) continue;

    const createdMs = parseIsoTimestampToUtcMs(entry.created);
    if (createdMs === null) {
      notes.push(`ignored status transition with invalid timestamp: ${entry.created}`);
      continue;
    }

    for (let itemIndex = 0; itemIndex < statusItems.length; itemIndex += 1) {
      const item = statusItems[itemIndex];
      transitions.push({
        created: entry.created,
        createdMs,
        entryIndex,
        itemIndex,
        ...(entry.author?.accountId ? { authorAccountId: entry.author.accountId } : {}),
        ...(entry.author?.displayName !== undefined
          ? { authorName: entry.author.displayName }
          : {}),
        from: item.fromString ?? '',
        to: item.toString ?? '',
      });
    }
  }

  transitions.sort((a, b) => {
    if (a.createdMs !== b.createdMs) return a.createdMs - b.createdMs;
    if (a.entryIndex !== b.entryIndex) return a.entryIndex - b.entryIndex;
    return a.itemIndex - b.itemIndex;
  });

  const statusTransitions = transitions.map((t) => `${t.from}>${t.to}`);

  let latestApproval: StatusTransition | null = null;
  let revokedTarget: string | null = null;
  let postApprovalNote: string | null = null;

  for (const t of transitions) {
    if (isApprovedStatus(t.to)) {
      latestApproval = t;
      revokedTarget = null;
      postApprovalNote = null;
    } else if (latestApproval !== null) {
      if (matchesStatusList(t.to, PRE_APPROVAL_STATUSES)) {
        latestApproval = null;
        revokedTarget = t.to;
        postApprovalNote = null;
      } else if (!matchesStatusList(t.to, POST_APPROVAL_STATUSES)) {
        postApprovalNote = `status changed after approval: ${t.to}`;
      }
    }
  }

  if (revokedTarget !== null) {
    notes.push(`approval revoked by later transition to ${revokedTarget}`);
    return { notes, statusTransitions };
  }

  if (postApprovalNote !== null) {
    notes.push(postApprovalNote);
  }

  if (!latestApproval) {
    return { notes, statusTransitions };
  }

  return {
    approvedAt: latestApproval.created,
    ...(latestApproval.authorAccountId !== undefined
      ? { approverAccountId: latestApproval.authorAccountId }
      : {}),
    ...(latestApproval.authorName !== undefined
      ? { approverName: latestApproval.authorName }
      : {}),
    approvalTransition: {
      from: latestApproval.from,
      to: latestApproval.to,
    },
    notes,
    statusTransitions,
  };
}

/**
 * Maps pre-fetched raw Jira REST v3 payloads into the pure engine's ChangeRecord.
 * Never guesses missing data and never mutates input objects or arrays.
 */
export function collectChange(input: RawChangeInput): CollectResult {
  const issueOk = input.issue !== null;
  const changelogOk = input.changelog !== null && input.changelog.complete;
  const linksOk = input.linkedIssues !== null;

  const author = extractAuthor(input.issue);
  const approval =
    changelogOk && input.changelog !== null
      ? extractApprovalFromChangelog(input.changelog)
      : { notes: [], statusTransitions: [] };

  const linkedIssues: LinkedIssue[] = input.linkedIssues
    ? input.linkedIssues.map((li) => ({
        key: li.key,
        labels: [...li.labels],
        statusCategory: mapStatusCategory(li.statusCategoryKey),
      }))
    : [];

  const record: ChangeRecord = {
    key: input.issue ? input.issue.key : 'UNKNOWN',
    summary: input.issue?.fields.summary ?? '',
    ...author,
    ...(approval.approvedAt !== undefined ? { approvedAt: approval.approvedAt } : {}),
    ...(approval.approverAccountId !== undefined
      ? { approverAccountId: approval.approverAccountId }
      : {}),
    ...(approval.approverName !== undefined ? { approverName: approval.approverName } : {}),
    ...(approval.approvalTransition !== undefined
      ? { approvalTransition: approval.approvalTransition }
      : {}),
    linkedIssues,
    sources: {
      issue: issueOk ? 'ok' : 'failed',
      changelog: changelogOk ? 'ok' : 'failed',
      links: linksOk ? 'ok' : 'failed',
      confluence: mapEnrichmentSource(input.confluenceOk),
      graph: mapEnrichmentSource(input.graphOk),
    },
  };

  return {
    record,
    notes: approval.notes,
    statusTransitions: approval.statusTransitions,
  };
}

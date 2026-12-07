import type { ChangeRecord, Finding, ReleaseContext } from './types.ts';

export const APPROVED_STATUSES: readonly string[] = ['Approved'];
export const TEST_LABEL = 'test-evidence';

const MS_PER_DAY = 86_400_000;
const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_TS_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):?(\d{2}))$/;

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  const days = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return days[month - 1];
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12) return false;
  const maxDay = daysInMonth(year, month);
  return day >= 1 && day <= maxDay;
}

function parseDateOnly(value: string): { dayNumber: number; normalized: string } | null {
  const match = DATE_ONLY_RE.exec(value);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isValidCalendarDate(year, month, day)) return null;

  const dayNumber = Math.floor(Date.UTC(year, month - 1, day) / MS_PER_DAY);
  return { dayNumber, normalized: value };
}

/**
 * Parses an ISO-8601 timestamp (accepting Z, +HH:MM, or +HHMM offsets) into UTC
 * epoch milliseconds, rejecting malformed or impossible calendar dates.
 */
export function parseIsoTimestampToUtcMs(value: string): number | null {
  const match = ISO_TS_RE.exec(value);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const ms = match[7] ? Number(match[7].slice(0, 3).padEnd(3, '0')) : 0;
  const tz = match[8];

  if (!isValidCalendarDate(year, month, day)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;

  let offsetMinutes = 0;
  if (tz !== 'Z') {
    const sign = match[9] === '+' ? 1 : -1;
    const offHour = Number(match[10]);
    const offMin = Number(match[11]);
    if (offHour > 23 || offMin > 59) return null;
    offsetMinutes = sign * (offHour * 60 + offMin);
  }

  return Date.UTC(year, month - 1, day, hour, minute, second, ms) - offsetMinutes * 60_000;
}

function parseIsoTimestampToUtcDay(
  value: string,
): { dayNumber: number; utcDate: string } | null {
  const utcMs = parseIsoTimestampToUtcMs(value);
  if (utcMs === null) return null;

  const utc = new Date(utcMs);
  const utcYear = utc.getUTCFullYear();
  const utcMonth = utc.getUTCMonth() + 1;
  const utcDay = utc.getUTCDate();

  const dayNumber = Math.floor(Date.UTC(utcYear, utcMonth - 1, utcDay) / MS_PER_DAY);
  const utcDate = `${String(utcYear).padStart(4, '0')}-${String(utcMonth).padStart(2, '0')}-${String(utcDay).padStart(2, '0')}`;
  return { dayNumber, utcDate };
}

function collectEnrichmentNotes(change: ChangeRecord): string[] {
  const notes: string[] = [];
  if (change.sources.confluence === 'failed') {
    notes.push('enrichment source failed: confluence');
  }
  if (change.sources.graph === 'failed') {
    notes.push('enrichment source failed: graph');
  }
  return notes;
}

/**
 * Returns true if the given status matches APPROVED_STATUSES (trimmed, case-insensitive).
 */
export function isApprovedStatus(status: string): boolean {
  const normalized = status.trim().toLowerCase();
  return APPROVED_STATUSES.some((s) => s.trim().toLowerCase() === normalized);
}

function hasApprovedTransitionStatus(change: ChangeRecord): boolean {
  if (!change.approvalTransition) return true;
  return isApprovedStatus(change.approvalTransition.to);
}

/**
 * Evaluates APPROVAL: requires changelog; passes when a transition into an approved
 * status provides both approvedAt and approverAccountId.
 */
export function checkApproval(change: ChangeRecord): Finding {
  const notes = collectEnrichmentNotes(change);

  if (change.sources.changelog !== 'ok') {
    return {
      changeKey: change.key,
      control: 'APPROVAL',
      status: 'unknown',
      reason: `changelog source ${change.sources.changelog}`,
      citations: [],
      noSourceReason: `no source available: changelog source ${change.sources.changelog}`,
      notes,
    };
  }

  if (change.approvalTransition && !isApprovedStatus(change.approvalTransition.to)) {
    return {
      changeKey: change.key,
      control: 'APPROVAL',
      status: 'fail',
      reason: `transition target "${change.approvalTransition.to}" is not an approved status`,
      citations: [
        {
          label: `Transition ${change.approvalTransition.from} -> ${change.approvalTransition.to}`,
          keyOrUrl: change.key,
        },
      ],
      notes,
    };
  }

  if (change.approvedAt && change.approverAccountId) {
    const label = change.approvalTransition
      ? `Transition ${change.approvalTransition.from} -> ${change.approvalTransition.to} at ${change.approvedAt}`
      : `Approval transition at ${change.approvedAt}`;
    return {
      changeKey: change.key,
      control: 'APPROVAL',
      status: 'pass',
      reason: 'approved status transition recorded',
      citations: [{ label, keyOrUrl: change.key }],
      notes,
    };
  }

  return {
    changeKey: change.key,
    control: 'APPROVAL',
    status: 'fail',
    reason: 'no transition into an approved status found',
    citations: [{ label: 'Jira changelog inspected', keyOrUrl: change.key }],
    notes,
  };
}

/**
 * Evaluates REVIEWER: requires issue and changelog; passes when an approver exists
 * and differs from the change author. There is no na path.
 */
export function checkReviewer(change: ChangeRecord): Finding {
  const notes = collectEnrichmentNotes(change);

  if (change.sources.issue !== 'ok' || change.sources.changelog !== 'ok') {
    const failedParts: string[] = [];
    if (change.sources.issue !== 'ok') failedParts.push(`issue (${change.sources.issue})`);
    if (change.sources.changelog !== 'ok') {
      failedParts.push(`changelog (${change.sources.changelog})`);
    }
    return {
      changeKey: change.key,
      control: 'REVIEWER',
      status: 'unknown',
      reason: `required source unavailable: ${failedParts.join(', ')}`,
      citations: [],
      noSourceReason: `no source available: ${failedParts.join(', ')}`,
      notes,
    };
  }

  if (!change.authorAccountId) {
    return {
      changeKey: change.key,
      control: 'REVIEWER',
      status: 'unknown',
      reason: 'change author is missing',
      citations: [],
      noSourceReason: 'no source available: issue assignee and reporter are missing',
      notes,
    };
  }

  if (!change.approverAccountId) {
    return {
      changeKey: change.key,
      control: 'REVIEWER',
      status: 'fail',
      reason: 'no approver recorded',
      citations: [{ label: 'Jira issue and changelog inspected', keyOrUrl: change.key }],
      notes,
    };
  }

  if (change.approverAccountId === change.authorAccountId) {
    return {
      changeKey: change.key,
      control: 'REVIEWER',
      status: 'fail',
      reason: 'self-approval: approver matches change author',
      citations: [{ label: 'Self-approval detected in changelog', keyOrUrl: change.key }],
      notes,
    };
  }

  return {
    changeKey: change.key,
    control: 'REVIEWER',
    status: 'pass',
    reason: 'approver is distinct from change author',
    citations: [{ label: 'Independent reviewer verified', keyOrUrl: change.key }],
    notes,
  };
}

/**
 * Evaluates TESTS: requires links; passes when at least one linked issue carries
 * the test-evidence label and has statusCategory 'done'.
 */
export function checkTests(change: ChangeRecord): Finding {
  const notes = collectEnrichmentNotes(change);

  if (change.sources.links !== 'ok') {
    return {
      changeKey: change.key,
      control: 'TESTS',
      status: 'unknown',
      reason: `links source ${change.sources.links}`,
      citations: [],
      noSourceReason: `no source available: issue links source ${change.sources.links}`,
      notes,
    };
  }

  const testLinks = change.linkedIssues.filter((issue) => issue.labels.includes(TEST_LABEL));
  const doneTestLinks = testLinks.filter((issue) => issue.statusCategory === 'done');

  if (doneTestLinks.length > 0) {
    return {
      changeKey: change.key,
      control: 'TESTS',
      status: 'pass',
      reason: `linked test-evidence issue(s) Done: ${doneTestLinks.map((i) => i.key).join(', ')}`,
      citations: doneTestLinks.map((issue) => ({
        label: 'Test evidence issue (Done)',
        keyOrUrl: issue.key,
      })),
      notes,
    };
  }

  if (testLinks.length > 0) {
    return {
      changeKey: change.key,
      control: 'TESTS',
      status: 'fail',
      reason: `test-evidence links exist but not Done: ${testLinks
        .map((i) => `${i.key} (${i.statusCategory})`)
        .join(', ')}`,
      citations: testLinks.map((issue) => ({
        label: `Test evidence issue (${issue.statusCategory})`,
        keyOrUrl: issue.key,
      })),
      notes,
    };
  }

  return {
    changeKey: change.key,
    control: 'TESTS',
    status: 'fail',
    reason: 'no test-evidence links found',
    citations: [{ label: 'Jira issue links inspected', keyOrUrl: change.key }],
    notes,
  };
}

/**
 * Evaluates ORDER in exact step precedence:
 * 1. unreleased => na
 * 2. released with missing/invalid releaseDate => unknown
 * 3. changelog unavailable or approvedAt missing/invalid => unknown
 * 4. UTC calendar day difference with +/-1 day tolerance band
 */
export function checkOrder(change: ChangeRecord, ctx: ReleaseContext): Finding {
  const notes = collectEnrichmentNotes(change);

  if (!ctx.released) {
    return {
      changeKey: change.key,
      control: 'ORDER',
      status: 'na',
      reason: 'release is unreleased',
      citations: [],
      noSourceReason: 'no source available: release has not been released yet',
      notes,
    };
  }

  const parsedReleaseDate = ctx.releaseDate ? parseDateOnly(ctx.releaseDate) : null;
  if (!parsedReleaseDate) {
    return {
      changeKey: change.key,
      control: 'ORDER',
      status: 'unknown',
      reason: ctx.releaseDate
        ? 'releaseDate is invalid'
        : 'releaseDate is missing for released version',
      citations: [],
      noSourceReason: 'no source available: valid releaseDate is missing',
      notes,
    };
  }

  if (change.sources.changelog !== 'ok') {
    return {
      changeKey: change.key,
      control: 'ORDER',
      status: 'unknown',
      reason: `changelog source ${change.sources.changelog}`,
      citations: [],
      noSourceReason: `no source available: changelog source ${change.sources.changelog}`,
      notes,
    };
  }

  const parsedApproved =
    change.approvedAt && hasApprovedTransitionStatus(change)
      ? parseIsoTimestampToUtcDay(change.approvedAt)
      : null;

  if (!parsedApproved) {
    return {
      changeKey: change.key,
      control: 'ORDER',
      status: 'unknown',
      reason: change.approvedAt
        ? 'approvedAt timestamp is invalid'
        : 'approvedAt timestamp is missing',
      citations: [],
      noSourceReason: 'no source available: valid approval timestamp is missing',
      notes,
    };
  }

  const dayDiff = parsedApproved.dayNumber - parsedReleaseDate.dayNumber;

  if (dayDiff <= -2) {
    return {
      changeKey: change.key,
      control: 'ORDER',
      status: 'pass',
      reason: `approved on ${parsedApproved.utcDate} UTC, ${Math.abs(dayDiff)} days before release ${parsedReleaseDate.normalized}`,
      citations: [
        {
          label: `Approved ${parsedApproved.utcDate} UTC vs release ${parsedReleaseDate.normalized} (${ctx.versionName})`,
          keyOrUrl: change.key,
        },
      ],
      notes,
    };
  }

  if (dayDiff >= 2) {
    return {
      changeKey: change.key,
      control: 'ORDER',
      status: 'fail',
      reason: `approved on ${parsedApproved.utcDate} UTC, ${dayDiff} days after release ${parsedReleaseDate.normalized}`,
      citations: [
        {
          label: `Approved ${parsedApproved.utcDate} UTC after release ${parsedReleaseDate.normalized} (${ctx.versionName})`,
          keyOrUrl: change.key,
        },
      ],
      notes,
    };
  }

  return {
    changeKey: change.key,
    control: 'ORDER',
    status: 'unknown',
    reason: 'within 1 day: release time and timezone not recorded',
    citations: [
      {
        label: `Approved ${parsedApproved.utcDate} UTC within 1 day of release ${parsedReleaseDate.normalized} (${ctx.versionName})`,
        keyOrUrl: change.key,
      },
    ],
    notes,
  };
}

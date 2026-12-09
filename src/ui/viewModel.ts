import type { ControlOutcomeSummary, GapExplanation } from '../actions/handlers';
import { APP_BUILD } from '../engine/evidencePack';
import type { ControlId, Status } from '../engine/types';

export { APP_BUILD };
export type LozengeAppearance = 'success' | 'removed' | 'moved' | 'default';

const ISSUE_KEY_SAFE_RE = /^[A-Z][A-Z0-9]{1,9}-\d+$/;

export function statusToLozengeAppearance(status: Status): LozengeAppearance {
  switch (status) {
    case 'pass':
      return 'success';
    case 'fail':
      return 'removed';
    case 'unknown':
      return 'moved';
    case 'na':
      return 'default';
  }
}

export function truncateVersionDisplay(versionName: string, maxLength = 50): string {
  const cleaned = versionName
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxLength) return cleaned;
  if (maxLength <= 3) return cleaned.slice(0, maxLength);
  return `${cleaned.slice(0, maxLength - 3)}...`;
}

export function buildIssueBrowseHref(issueKey: string): string {
  const trimmed = issueKey.trim();
  if (!ISSUE_KEY_SAFE_RE.test(trimmed)) return '#';
  return `/browse/${trimmed}`;
}

export type ReadinessBannerModel = {
  appearance: 'success' | 'warning';
  title: string;
  displayVersion: string;
  statusLine: string;
  countsText: string;
  truncated: boolean;
};

export function buildReadinessBannerModel(input: {
  versionName: string;
  released: boolean;
  releaseDate?: string;
  ready: boolean;
  truncated: boolean;
  counts: Record<Status, number>;
}): ReadinessBannerModel {
  const displayVersion = truncateVersionDisplay(input.versionName);
  const verdictLabel = input.ready ? 'Ready' : 'Not ready';
  const releaseLabel = input.released ? 'Released' : 'Unreleased';
  const dateLabel = input.releaseDate ? `Release date: ${input.releaseDate}` : 'No release date';
  const countsText = `Control checks: pass=${input.counts.pass}, fail=${input.counts.fail}, unknown=${input.counts.unknown}, na=${input.counts.na}`;

  return {
    appearance: input.ready ? 'success' : 'warning',
    title: `${verdictLabel}: ${displayVersion}`,
    displayVersion,
    statusLine: `${releaseLabel} (${dateLabel})`,
    countsText,
    truncated: input.truncated,
  };
}

export type ControlCellView = {
  status: Status;
  appearance: LozengeAppearance;
  reason: string;
};

export type ChangeTableRowView = {
  issueKey: string;
  issueHref: string;
  currentStatus: string;
  cells: Record<ControlId, ControlCellView>;
};

function compareIssueKeysNaturally(a: string, b: string): number {
  const parse = (k: string): [string, number] => {
    const idx = k.lastIndexOf('-');
    if (idx === -1) return [k, 0];
    const num = Number(k.slice(idx + 1));
    return [k.slice(0, idx), Number.isFinite(num) ? num : 0];
  };
  const [pa, na] = parse(a);
  const [pb, nb] = parse(b);
  if (pa !== pb) return pa < pb ? -1 : 1;
  if (na !== nb) return na - nb;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function buildChangesTableRows(
  changes: Record<string, Record<ControlId, ControlOutcomeSummary>>,
  issueStatuses?: Record<string, string>,
): ChangeTableRowView[] {
  return Object.keys(changes)
    .sort(compareIssueKeysNaturally)
    .map((issueKey) => {
      const row = changes[issueKey];
      return {
        issueKey,
        issueHref: buildIssueBrowseHref(issueKey),
        currentStatus: issueStatuses?.[issueKey] ?? 'N/A',
        cells: {
          APPROVAL: {
            status: row.APPROVAL.status,
            appearance: statusToLozengeAppearance(row.APPROVAL.status),
            reason: row.APPROVAL.reason,
          },
          REVIEWER: {
            status: row.REVIEWER.status,
            appearance: statusToLozengeAppearance(row.REVIEWER.status),
            reason: row.REVIEWER.reason,
          },
          TESTS: {
            status: row.TESTS.status,
            appearance: statusToLozengeAppearance(row.TESTS.status),
            reason: row.TESTS.reason,
          },
          ORDER: {
            status: row.ORDER.status,
            appearance: statusToLozengeAppearance(row.ORDER.status),
            reason: row.ORDER.reason,
          },
        },
      };
    });
}

export type GapViewItem = {
  key: string;
  changeKey: string;
  issueHref: string;
  control: ControlId;
  status: 'fail' | 'unknown';
  appearance: LozengeAppearance;
  reason: string;
  remediation: string;
};

export function buildGapsViewList(gaps: readonly GapExplanation[]): GapViewItem[] {
  return gaps
    .filter(
      (gap): gap is GapExplanation & { status: 'fail' | 'unknown' } =>
        gap.status === 'fail' || gap.status === 'unknown',
    )
    .map((gap) => ({
      key: `${gap.changeKey}:${gap.control}`,
      changeKey: gap.changeKey,
      issueHref: buildIssueBrowseHref(gap.changeKey),
      control: gap.control,
      status: gap.status,
      appearance: statusToLozengeAppearance(gap.status),
      reason: gap.reason,
      remediation: gap.remediation,
    }));
}

export function buildNotApplicableLine(counts: Record<Status, number>): string | null {
  if (counts.na <= 0) return null;
  return `Not applicable: ${counts.na} checks (release unreleased)`;
}

export type ReleaseViewPhase =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'initial'; message: 'Select a release' }
  | { kind: 'empty'; message: 'No issues have this Fix version' }
  | { kind: 'ready' };

export function resolveReleaseViewPhase(input: {
  loadingReleases: boolean;
  loadingEvaluation: boolean;
  releasesError: string | null;
  evalError: string | null;
  selectedVersion: string;
  changeCount: number;
}): ReleaseViewPhase {
  if (input.loadingReleases || input.loadingEvaluation) {
    return { kind: 'loading' };
  }
  const errorMsg = input.releasesError ?? input.evalError;
  if (errorMsg) {
    return { kind: 'error', message: errorMsg };
  }
  if (!input.selectedVersion) {
    return { kind: 'initial', message: 'Select a release' };
  }
  if (input.changeCount === 0) {
    return { kind: 'empty', message: 'No issues have this Fix version' };
  }
  return { kind: 'ready' };
}

export function isSeedConfirmationValid(
  typedProjectKey: string,
  expectedProjectKey: string,
): boolean {
  const expected = expectedProjectKey.trim();
  if (!expected) return false;
  return typedProjectKey.trim() === expected;
}

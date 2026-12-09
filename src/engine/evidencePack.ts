import { parseIsoTimestampToUtcMs } from './controls';
import type {
  ControlId,
  EvidencePack,
  EvidencePackGap,
  EvidencePackOptions,
  Finding,
  ReleaseContext,
  ReleaseReport,
} from './types';

export type EvidencePackChangeDetail = {
  currentStatus?: string;
  approvedAt?: string;
  transition?: string;
};

export type EvidencePackBuildOptions = EvidencePackOptions & {
  baseUrl?: string;
  changeDetails?: Record<string, EvidencePackChangeDetail>;
};

const CONTROL_COLUMNS: readonly ControlId[] = ['APPROVAL', 'REVIEWER', 'TESTS', 'ORDER'];
export const APP_BUILD = 'phase-4d';
const SCOPE_TEXT =
  '- **Scope:** Checks cover Jira status transitions and linked test-evidence issues only.';
const LIMITATIONS_TEXT = 'Limitations: unknown means not verifiable from available data.';

function escapeTableCell(value: string): string {
  return value.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');
}

function escapeInline(value: string): string {
  return value.replace(/\r?\n/g, ' ');
}

function sanitizeStatusLabel(value?: string): string {
  if (typeof value !== 'string') return 'N/A';
  const cleaned = value
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 50);
  return cleaned || 'N/A';
}

function sanitizeTransition(value?: string): string {
  if (typeof value !== 'string' || !value.trim()) return 'N/A';
  const parts = value.split('>');
  if (parts.length === 2) {
    return `${sanitizeStatusLabel(parts[0])}>${sanitizeStatusLabel(parts[1])}`;
  }
  return sanitizeStatusLabel(value);
}

function formatApprovalTimestampUtc(raw?: string): string {
  if (typeof raw !== 'string' || !raw.trim()) return 'N/A';
  const utcMs = parseIsoTimestampToUtcMs(raw.trim());
  if (utcMs === null) return 'N/A';
  return new Date(utcMs).toISOString();
}

function normalizeBaseUrl(raw?: string): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return undefined;
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return undefined;
  }
}

function formatIssueKey(
  key: string,
  baseUrl: string | undefined,
  forTableCell: boolean,
): string {
  const safeLabel = forTableCell ? escapeTableCell(key) : escapeInline(key);
  if (!baseUrl) return safeLabel;
  return `[${safeLabel}](${baseUrl}/browse/${encodeURIComponent(key)})`;
}

function toGap(finding: Finding): EvidencePackGap | null {
  if (finding.status !== 'fail' && finding.status !== 'unknown') return null;
  return {
    changeKey: finding.changeKey,
    control: finding.control,
    status: finding.status,
    reason: finding.reason,
    citations: finding.citations.map((c) => ({ ...c })),
    ...(finding.noSourceReason !== undefined ? { noSourceReason: finding.noSourceReason } : {}),
    notes: [...finding.notes],
  };
}

/**
 * Builds a deterministic Markdown + JSON evidence pack from an evaluated release report.
 * Requires generatedAt to be injected by the caller; never reads a clock and never renders summaries.
 */
export function buildEvidencePack(
  report: ReleaseReport,
  ctx: ReleaseContext,
  options: EvidencePackBuildOptions,
): EvidencePack {
  const changeKeys = Object.keys(report.matrix);
  const gaps: EvidencePackGap[] = [];
  const baseUrl = normalizeBaseUrl(options.baseUrl);

  for (const finding of report.findings) {
    const gap = toGap(finding);
    if (gap) gaps.push(gap);
  }

  const lines: string[] = [
    `# ChangeProof Evidence Pack: ${escapeInline(report.versionName)}`,
    '',
    `- **Release:** ${escapeInline(ctx.versionName)}`,
    `- **Release Status:** ${ctx.released ? 'Released' : 'Unreleased'}`,
    `- **Release Date:** ${ctx.releaseDate ?? 'N/A'}`,
    `- **Generated At:** ${escapeInline(options.generatedAt)}`,
    `- **Readiness Verdict:** ${report.ready ? 'READY' : 'NOT READY'}`,
    `- **Control checks: pass=${report.counts.pass}, fail=${report.counts.fail}, unknown=${report.counts.unknown}, na=${report.counts.na}**`,
    SCOPE_TEXT,
    '',
    '## Changes x Controls',
    '',
  ];

  if (changeKeys.length === 0) {
    lines.push('_No changes found in this release._');
  } else {
    lines.push('| Change | Status | APPROVAL | REVIEWER | TESTS | ORDER |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const changeKey of changeKeys) {
      const row = report.matrix[changeKey];
      const statusCell = escapeTableCell(
        sanitizeStatusLabel(options.changeDetails?.[changeKey]?.currentStatus),
      );
      const cells = CONTROL_COLUMNS.map((control) => {
        const finding = row[control];
        return escapeTableCell(`${finding.status.toUpperCase()}: ${finding.reason}`);
      });
      lines.push(
        `| ${formatIssueKey(changeKey, baseUrl, true)} | ${statusCell} | ${cells.join(' | ')} |`,
      );
    }
  }

  lines.push('', '## Evidence details', '');

  if (changeKeys.length === 0) {
    lines.push('_No changes found in this release._');
  } else {
    lines.push('| Change | Status | Approval Timestamp (UTC) | Transition |');
    lines.push('| --- | --- | --- | --- |');
    for (const changeKey of changeKeys) {
      const detail = options.changeDetails?.[changeKey];
      const statusCell = escapeTableCell(sanitizeStatusLabel(detail?.currentStatus));
      const approvedAtCell = escapeTableCell(formatApprovalTimestampUtc(detail?.approvedAt));
      const transitionCell = escapeTableCell(sanitizeTransition(detail?.transition));
      lines.push(
        `| ${formatIssueKey(changeKey, baseUrl, true)} | ${statusCell} | ${approvedAtCell} | ${transitionCell} |`,
      );
    }
  }

  lines.push('', '## Gaps & Non-Pass Findings', '');

  if (gaps.length === 0) {
    lines.push('_No failing or unknown gaps._');
  } else {
    for (const gap of gaps) {
      lines.push(
        `- **${formatIssueKey(gap.changeKey, baseUrl, false)} | ${gap.control} | ${gap.status.toUpperCase()}**: ${escapeInline(gap.reason)}`,
      );
      if (gap.citations.length > 0) {
        const formattedCitations = gap.citations
          .map((c) => `${escapeInline(c.label)} (${escapeInline(c.keyOrUrl)})`)
          .join('; ');
        lines.push(`  - Citations: ${formattedCitations}`);
      } else {
        lines.push(`  - No source: ${escapeInline(gap.noSourceReason ?? 'no source available')}`);
      }
      if (gap.notes.length > 0) {
        lines.push(`  - Notes: ${gap.notes.map(escapeInline).join('; ')}`);
      }
    }
  }

  if (report.counts.na > 0) {
    lines.push('', `Not applicable: ${report.counts.na} checks (release unreleased)`);
  }

  if (report.notes.length > 0) {
    lines.push('', '## Notes', '');
    for (const note of report.notes) {
      lines.push(`- ${escapeInline(note)}`);
    }
  }

  lines.push('', LIMITATIONS_TEXT, `Build: ${APP_BUILD}`, '');

  const json = {
    versionName: report.versionName,
    released: ctx.released,
    ...(ctx.releaseDate !== undefined ? { releaseDate: ctx.releaseDate } : {}),
    generatedAt: options.generatedAt,
    ready: report.ready,
    counts: { ...report.counts },
    findings: report.findings.map((f) => ({
      ...f,
      citations: f.citations.map((c) => ({ ...c })),
      notes: [...f.notes],
    })),
    gaps,
    notes: [...report.notes],
    limitations: LIMITATIONS_TEXT,
  };

  return {
    markdown: lines.join('\n'),
    json,
  };
}

import type {
  ControlId,
  EvidencePack,
  EvidencePackGap,
  EvidencePackOptions,
  Finding,
  ReleaseContext,
  ReleaseReport,
} from './types.ts';

const CONTROL_COLUMNS: readonly ControlId[] = ['APPROVAL', 'REVIEWER', 'TESTS', 'ORDER'];
const LIMITATIONS_TEXT = 'Limitations: unknown means not verifiable from available data.';

function escapeTableCell(value: string): string {
  return value.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');
}

function escapeInline(value: string): string {
  return value.replace(/\r?\n/g, ' ');
}

function toGap(finding: Finding): EvidencePackGap | null {
  if (finding.status === 'pass') return null;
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
 * Requires generatedAt to be injected by the caller; never reads a clock.
 */
export function buildEvidencePack(
  report: ReleaseReport,
  ctx: ReleaseContext,
  options: EvidencePackOptions,
): EvidencePack {
  const changeKeys = Object.keys(report.matrix);
  const gaps: EvidencePackGap[] = [];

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
    `- **Counts:** pass=${report.counts.pass}, fail=${report.counts.fail}, unknown=${report.counts.unknown}, na=${report.counts.na}`,
    '',
    '## Changes x Controls',
    '',
  ];

  if (changeKeys.length === 0) {
    lines.push('_No changes found in this release._');
  } else {
    lines.push('| Change | APPROVAL | REVIEWER | TESTS | ORDER |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const changeKey of changeKeys) {
      const row = report.matrix[changeKey];
      const cells = CONTROL_COLUMNS.map((control) => {
        const finding = row[control];
        return escapeTableCell(`${finding.status.toUpperCase()}: ${finding.reason}`);
      });
      lines.push(`| ${escapeTableCell(changeKey)} | ${cells.join(' | ')} |`);
    }
  }

  lines.push('', '## Gaps & Non-Pass Findings', '');

  if (gaps.length === 0) {
    lines.push('_No gaps or non-pass findings._');
  } else {
    for (const gap of gaps) {
      lines.push(
        `- **${escapeInline(gap.changeKey)} | ${gap.control} | ${gap.status.toUpperCase()}**: ${escapeInline(gap.reason)}`,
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

  if (report.notes.length > 0) {
    lines.push('', '## Notes', '');
    for (const note of report.notes) {
      lines.push(`- ${escapeInline(note)}`);
    }
  }

  lines.push('', LIMITATIONS_TEXT, '');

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

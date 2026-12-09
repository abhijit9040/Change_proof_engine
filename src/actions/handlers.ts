import { checkReleaseForProject } from '../adapters/checkRelease';
import {
  listVersions,
  validateIssueKey,
  validateProjectKey,
  type JiraRequester,
} from '../adapters/jira';
import type { AdapterError, AdapterResult } from '../adapters/types';
import { buildEvidencePack } from '../engine/evidencePack';
import type {
  ControlId,
  EvidencePack,
  Finding,
  ReleaseReport,
  Status,
} from '../engine/types';
import { findRedactionViolation } from './redactionGuard';

export const ROVO_ACTION_MAX_BYTES = 5 * 1024 * 1024;
export const DEFAULT_EVIDENCE_PACK_MAX_BYTES = 4_000_000;

const LIMITATIONS_NOTE =
  'Evaluates Jira status transitions and linked test-evidence issues only; Confluence and Teamwork Graph checks are not active.';

export type ActionErrorPayload = {
  code: string;
  message: string;
};

export type ActionFailure = {
  ok: false;
  error: ActionErrorPayload;
};

export type ReleaseSummaryItem = {
  versionName: string;
  released: boolean;
  releaseDate?: string;
  archived?: boolean;
};

export type ListReleasesOutput =
  | {
      ok: true;
      projectKey: string;
      releases: ReleaseSummaryItem[];
    }
  | ActionFailure;

export type ControlOutcomeSummary = {
  status: Status;
  reason: string;
};

export type CheckReleaseOutput =
  | {
      ok: true;
      projectKey: string;
      versionName: string;
      released: boolean;
      releaseDate?: string;
      ready: boolean;
      truncated: boolean;
      counts: Record<Status, number>;
      changes: Record<string, Record<ControlId, ControlOutcomeSummary>>;
      issueStatuses: Record<string, string>;
      notes: string[];
      limitations: string;
      display: string;
    }
  | ActionFailure;

export type GapExplanation = {
  changeKey: string;
  control: ControlId;
  status: Status;
  reason: string;
  remediation: string;
};

export type ExplainGapOutput =
  | {
      ok: true;
      projectKey: string;
      versionName: string;
      ready: boolean;
      truncated: boolean;
      counts: Record<Status, number>;
      gaps: GapExplanation[];
      notes: string[];
      limitations: string;
      display: string;
    }
  | ActionFailure;

export type GenerateEvidencePackOutput =
  | {
      ok: true;
      markdown: string;
      json: EvidencePack['json'];
    }
  | ActionFailure;

function fail(code: string, message: string): ActionFailure {
  return { ok: false, error: { code, message } };
}

function fromAdapterError(error: AdapterError): ActionFailure {
  return fail(error.code, error.message);
}

function applyGuard<T extends Record<string, unknown>>(
  actionName: string,
  output: T,
): T | ActionFailure {
  const violation = findRedactionViolation(output, actionName, true);
  if (violation) {
    return fail(
      'redaction_guard_triggered',
      `Action output blocked by redaction guard (${violation.pattern})`,
    );
  }
  return output;
}

export type NormalizedActionInput = {
  projectKey?: string;
  versionName?: string;
  issueKey?: string;
};

/**
 * Normalizes Rovo action input from either flat payload or nested payload.inputs
 * (nested wins), keeping only allowlisted string fields.
 */
export function normalizeActionInput(payload: unknown): NormalizedActionInput {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {};
  }
  const record = payload as Record<string, unknown>;
  const source =
    record.inputs && typeof record.inputs === 'object' && !Array.isArray(record.inputs)
      ? (record.inputs as Record<string, unknown>)
      : record;

  const result: NormalizedActionInput = {};
  if (typeof source.projectKey === 'string') result.projectKey = source.projectKey;
  if (typeof source.versionName === 'string') result.versionName = source.versionName;
  if (typeof source.issueKey === 'string') result.issueKey = source.issueKey;
  return result;
}

// Reduces formatting and control-character injection risk when echoing Jira version names,
// but does not eliminate prompt injection; the real defense is the agent prompt.
export function sanitizeVersionNameForOutput(name: string): string {
  return name
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 50);
}

function validateVersionNameInput(raw: unknown): AdapterResult<string> {
  if (typeof raw !== 'string') {
    return {
      ok: false,
      error: {
        code: 'invalid_version_name',
        message: 'versionName must be a non-empty string',
      },
    };
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 1000) {
    return {
      ok: false,
      error: {
        code: 'invalid_version_name',
        message: 'versionName must be a non-empty string up to 1000 characters',
      },
    };
  }
  return { ok: true, value: trimmed };
}

function remediationForFinding(control: ControlId, status: Status): string {
  if (status === 'unknown') {
    return 'Required data could not be read; re-run or check permissions';
  }
  if (status === 'na') {
    return 'Release is unreleased; order check applies after release';
  }
  if (status === 'fail') {
    switch (control) {
      case 'APPROVAL':
        return 'Move the issue into the Approved status through the approval step';
      case 'REVIEWER':
        return 'A person other than the author must approve the change';
      case 'TESTS':
        return 'Link an issue labeled test-evidence and move it to Done';
      case 'ORDER':
        return 'Record the approval before the release date';
    }
  }
  return 'No action required';
}

function escapeMarkdownCell(value: string): string {
  return value.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');
}

function escapeMarkdownInline(value: string): string {
  return value.replace(/\r?\n/g, ' ');
}

function buildDeterministicDisplay(params: {
  matrix: Record<string, Record<ControlId, Finding>>;
  findings: readonly Finding[];
  counts: Record<Status, number>;
  truncated: boolean;
  filterIssueKey?: string;
}): string {
  const keys = Object.keys(params.matrix).filter(
    (k) => !params.filterIssueKey || k === params.filterIssueKey,
  );
  const lines: string[] = [];

  if (keys.length === 0) {
    lines.push('_No changes found in this release._');
  } else {
    lines.push('| Change | APPROVAL | REVIEWER | TESTS | ORDER |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const key of keys) {
      const row = params.matrix[key];
      lines.push(
        `| ${escapeMarkdownCell(key)} | ${row.APPROVAL.status} | ${row.REVIEWER.status} | ${row.TESTS.status} | ${row.ORDER.status} |`,
      );
    }
  }

  lines.push(
    '',
    `Control checks: pass=${params.counts.pass}, fail=${params.counts.fail}, unknown=${params.counts.unknown}, na=${params.counts.na}`,
  );

  if (params.truncated) {
    lines.push('Note: release truncated at 50 issues; full evaluation required before sign-off.');
  }

  const actionable = params.findings.filter(
    (f) =>
      (f.status === 'fail' || f.status === 'unknown') &&
      (!params.filterIssueKey || f.changeKey === params.filterIssueKey),
  );
  lines.push('');
  if (actionable.length === 0) {
    lines.push('No failing or unknown findings.');
  } else {
    for (const f of actionable) {
      lines.push(
        `- **${escapeMarkdownInline(f.changeKey)} | ${f.control} | ${f.status}**: ${escapeMarkdownInline(f.reason)} — Remediation: ${remediationForFinding(f.control, f.status)}`,
      );
    }
  }

  lines.push('', LIMITATIONS_NOTE);
  return lines.join('\n');
}

function countStatuses(findings: readonly Finding[]): Record<Status, number> {
  const counts: Record<Status, number> = {
    pass: 0,
    fail: 0,
    unknown: 0,
    na: 0,
  };
  for (const finding of findings) {
    counts[finding.status] += 1;
  }
  return counts;
}

function buildTruncatedReport(report: ReleaseReport, keepCount: number): ReleaseReport {
  const changeKeys = Object.keys(report.matrix);
  const keptList = changeKeys.slice(0, keepCount);
  const keptSet = new Set(keptList);
  const findings = report.findings.filter((f) => keptSet.has(f.changeKey));
  const matrix: Record<string, Record<ControlId, Finding>> = {};
  for (const key of keptList) {
    matrix[key] = report.matrix[key];
  }
  const truncationNote = `evidence pack truncated to first ${keptList.length} of ${changeKeys.length} changes due to size limit`;
  return {
    versionName: report.versionName,
    findings,
    matrix,
    counts: countStatuses(findings),
    ready: false,
    notes: [...report.notes, truncationNote],
  };
}

/**
 * Lists Jira Fix Versions for a project without exposing account or internal metadata.
 */
export async function handleListReleases(
  requester: JiraRequester,
  input: { projectKey?: unknown },
): Promise<ListReleasesOutput> {
  try {
    const projectRes = validateProjectKey(
      typeof input?.projectKey === 'string' ? input.projectKey : '',
    );
    if (!projectRes.ok) return applyGuard('listReleases', fromAdapterError(projectRes.error));

    const versionsRes = await listVersions(requester, projectRes.value);
    if (!versionsRes.ok) return applyGuard('listReleases', fromAdapterError(versionsRes.error));

    const releases: ReleaseSummaryItem[] = versionsRes.value.map((v) => ({
      versionName: sanitizeVersionNameForOutput(v.name),
      released: v.released,
      ...(v.releaseDate !== undefined ? { releaseDate: v.releaseDate } : {}),
      ...(v.archived !== undefined ? { archived: v.archived } : {}),
    }));

    const payload: ListReleasesOutput = {
      ok: true,
      projectKey: projectRes.value,
      releases,
    };
    return applyGuard('listReleases', payload);
  } catch {
    return fail('unexpected_error', 'Failed to list releases');
  }
}

/**
 * Evaluates a single project Fix Version against ChangeProof controls, omitting free text and PII.
 */
export async function handleCheckRelease(
  requester: JiraRequester,
  input: { projectKey?: unknown; versionName?: unknown },
): Promise<CheckReleaseOutput> {
  try {
    const projectRes = validateProjectKey(
      typeof input?.projectKey === 'string' ? input.projectKey : '',
    );
    if (!projectRes.ok) return applyGuard('checkRelease', fromAdapterError(projectRes.error));

    const versionRes = validateVersionNameInput(input?.versionName);
    if (!versionRes.ok) return applyGuard('checkRelease', fromAdapterError(versionRes.error));

    const outcomeRes = await checkReleaseForProject(requester, {
      projectKey: projectRes.value,
      versionName: versionRes.value,
    });
    if (!outcomeRes.ok) return applyGuard('checkRelease', fromAdapterError(outcomeRes.error));

    const { report, ctx, truncated, evidenceDetails } = outcomeRes.value;
    const changes: Record<string, Record<ControlId, ControlOutcomeSummary>> = {};
    const issueStatuses: Record<string, string> = {};
    for (const [changeKey, controls] of Object.entries(report.matrix)) {
      issueStatuses[changeKey] = evidenceDetails[changeKey]?.currentStatus ?? 'N/A';
      changes[changeKey] = {
        APPROVAL: { status: controls.APPROVAL.status, reason: controls.APPROVAL.reason },
        REVIEWER: { status: controls.REVIEWER.status, reason: controls.REVIEWER.reason },
        TESTS: { status: controls.TESTS.status, reason: controls.TESTS.reason },
        ORDER: { status: controls.ORDER.status, reason: controls.ORDER.reason },
      };
    }

    const display = buildDeterministicDisplay({
      matrix: report.matrix,
      findings: report.findings,
      counts: report.counts,
      truncated,
    });

    const payload: CheckReleaseOutput = {
      ok: true,
      projectKey: projectRes.value,
      versionName: sanitizeVersionNameForOutput(report.versionName),
      released: ctx.released,
      ...(ctx.releaseDate !== undefined ? { releaseDate: ctx.releaseDate } : {}),
      ready: report.ready,
      truncated,
      counts: report.counts,
      changes,
      issueStatuses,
      notes: report.notes,
      limitations: LIMITATIONS_NOTE,
      display,
    };
    return applyGuard('checkRelease', payload);
  } catch {
    return fail('unexpected_error', 'Failed to check release');
  }
}

/**
 * Explains non-pass control findings for a release (optionally filtered to one issue key) with fixed remediations.
 */
export async function handleExplainGap(
  requester: JiraRequester,
  input: { projectKey?: unknown; versionName?: unknown; issueKey?: unknown },
): Promise<ExplainGapOutput> {
  try {
    const projectRes = validateProjectKey(
      typeof input?.projectKey === 'string' ? input.projectKey : '',
    );
    if (!projectRes.ok) return applyGuard('explainGap', fromAdapterError(projectRes.error));

    const versionRes = validateVersionNameInput(input?.versionName);
    if (!versionRes.ok) return applyGuard('explainGap', fromAdapterError(versionRes.error));

    let targetIssueKey: string | undefined;
    if (
      input?.issueKey !== undefined &&
      input.issueKey !== null &&
      !(typeof input.issueKey === 'string' && input.issueKey.trim() === '')
    ) {
      const issueRes = validateIssueKey(
        typeof input.issueKey === 'string' ? input.issueKey : '',
      );
      if (!issueRes.ok) return applyGuard('explainGap', fromAdapterError(issueRes.error));
      targetIssueKey = issueRes.value;
    }

    const outcomeRes = await checkReleaseForProject(requester, {
      projectKey: projectRes.value,
      versionName: versionRes.value,
    });
    if (!outcomeRes.ok) return applyGuard('explainGap', fromAdapterError(outcomeRes.error));

    const { report, truncated } = outcomeRes.value;
    const safeVersionName = sanitizeVersionNameForOutput(report.versionName);
    if (targetIssueKey && !(targetIssueKey in report.matrix)) {
      return applyGuard(
        'explainGap',
        fail(
          'issue_not_in_release',
          `Issue ${targetIssueKey} was not found in release ${safeVersionName}`,
        ),
      );
    }

    const gaps: GapExplanation[] = report.findings
      .filter((f) => f.status !== 'pass' && (!targetIssueKey || f.changeKey === targetIssueKey))
      .map((f) => ({
        changeKey: f.changeKey,
        control: f.control,
        status: f.status,
        reason: f.reason,
        remediation: remediationForFinding(f.control, f.status),
      }));

    const display = buildDeterministicDisplay({
      matrix: report.matrix,
      findings: report.findings,
      counts: report.counts,
      truncated,
      filterIssueKey: targetIssueKey,
    });

    const payload: ExplainGapOutput = {
      ok: true,
      projectKey: projectRes.value,
      versionName: safeVersionName,
      ready: report.ready,
      truncated,
      counts: report.counts,
      gaps,
      notes: report.notes,
      limitations: LIMITATIONS_NOTE,
      display,
    };
    return applyGuard('explainGap', payload);
  } catch {
    return fail('unexpected_error', 'Failed to explain release gaps');
  }
}

/**
 * Generates an evidence pack (Markdown + JSON) with action-layer UTC timestamp and safe size truncation.
 */
export async function handleGenerateEvidencePack(
  requester: JiraRequester,
  input: { projectKey?: unknown; versionName?: unknown },
  options?: { nowIso?: () => string; maxBytes?: number; baseUrl?: string },
): Promise<GenerateEvidencePackOutput> {
  try {
    const projectRes = validateProjectKey(
      typeof input?.projectKey === 'string' ? input.projectKey : '',
    );
    if (!projectRes.ok) {
      return applyGuard('generateEvidencePack', fromAdapterError(projectRes.error));
    }

    const versionRes = validateVersionNameInput(input?.versionName);
    if (!versionRes.ok) {
      return applyGuard('generateEvidencePack', fromAdapterError(versionRes.error));
    }

    const outcomeRes = await checkReleaseForProject(requester, {
      projectKey: projectRes.value,
      versionName: versionRes.value,
    });
    if (!outcomeRes.ok) {
      return applyGuard('generateEvidencePack', fromAdapterError(outcomeRes.error));
    }

    const generatedAt = (options?.nowIso ?? (() => new Date().toISOString()))();
    const maxBytes =
      typeof options?.maxBytes === 'number' && options.maxBytes > 0
        ? Math.min(options.maxBytes, ROVO_ACTION_MAX_BYTES)
        : DEFAULT_EVIDENCE_PACK_MAX_BYTES;

    const { report, ctx, evidenceDetails } = outcomeRes.value;
    const safeVersionName = sanitizeVersionNameForOutput(report.versionName);
    const safeReport: ReleaseReport = { ...report, versionName: safeVersionName };
    const safeCtx = { ...ctx, versionName: safeVersionName };
    const fullPack = buildEvidencePack(safeReport, safeCtx, {
      generatedAt,
      baseUrl: options?.baseUrl,
      changeDetails: evidenceDetails,
    });
    const fullPayload: GenerateEvidencePackOutput = {
      ok: true,
      markdown: fullPack.markdown,
      json: fullPack.json,
    };

    if (Buffer.byteLength(JSON.stringify(fullPayload), 'utf8') <= maxBytes) {
      return applyGuard('generateEvidencePack', fullPayload);
    }

    const totalChanges = Object.keys(safeReport.matrix).length;
    let low = 0;
    let high = Math.max(0, totalChanges - 1);
    let bestPayload: GenerateEvidencePackOutput | null = null;

    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      const truncatedReport = buildTruncatedReport(safeReport, mid);
      const pack = buildEvidencePack(truncatedReport, safeCtx, {
        generatedAt,
        baseUrl: options?.baseUrl,
        changeDetails: evidenceDetails,
      });
      const candidate: GenerateEvidencePackOutput = {
        ok: true,
        markdown: pack.markdown,
        json: pack.json,
      };
      if (Buffer.byteLength(JSON.stringify(candidate), 'utf8') <= maxBytes) {
        bestPayload = candidate;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }

    if (!bestPayload) {
      return fail(
        'evidence_pack_too_large',
        'Evidence pack exceeds maximum response size limit even after truncation',
      );
    }

    return applyGuard('generateEvidencePack', bestPayload);
  } catch {
    return fail('unexpected_error', 'Failed to generate evidence pack');
  }
}

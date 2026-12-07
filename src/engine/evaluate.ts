import { checkApproval, checkOrder, checkReviewer, checkTests } from './controls.ts';
import type {
  ChangeRecord,
  ControlId,
  Finding,
  ReleaseContext,
  ReleaseReport,
  Status,
} from './types.ts';

const CONTROL_ORDER: readonly ControlId[] = ['APPROVAL', 'REVIEWER', 'TESTS', 'ORDER'];

function compareNaturalKeys(a: string, b: string): number {
  const tokensA = a.match(/\d+|\D+/g) ?? [];
  const tokensB = b.match(/\d+|\D+/g) ?? [];
  const len = Math.min(tokensA.length, tokensB.length);

  for (let i = 0; i < len; i += 1) {
    const partA = tokensA[i];
    const partB = tokensB[i];
    if (partA === partB) continue;

    const isNumA = /^\d+$/.test(partA);
    const isNumB = /^\d+$/.test(partB);
    if (isNumA && isNumB) {
      const diff = Number(partA) - Number(partB);
      if (diff !== 0) return diff;
    }

    return partA < partB ? -1 : 1;
  }

  return tokensA.length - tokensB.length;
}

/**
 * Evaluates a single change against all four audit controls in canonical order.
 */
export function evaluateChange(change: ChangeRecord, ctx: ReleaseContext): Finding[] {
  return [
    checkApproval(change),
    checkReviewer(change),
    checkTests(change),
    checkOrder(change, ctx),
  ];
}

/**
 * Evaluates all changes in a release deterministically without mutating inputs.
 */
export function evaluateRelease(
  changes: readonly ChangeRecord[],
  ctx: ReleaseContext,
): ReleaseReport {
  const sortedChanges = [...changes].sort((a, b) => compareNaturalKeys(a.key, b.key));
  const findings: Finding[] = [];
  const matrix: Record<string, Record<ControlId, Finding>> = {};
  const counts: Record<Status, number> = { pass: 0, fail: 0, unknown: 0, na: 0 };
  const notesSet = new Set<string>();

  if (sortedChanges.length === 0) {
    notesSet.add('no changes found in this release');
  }

  for (const change of sortedChanges) {
    const [approval, reviewer, tests, order] = evaluateChange(change, ctx);
    const byControl: Record<ControlId, Finding> = {
      APPROVAL: approval,
      REVIEWER: reviewer,
      TESTS: tests,
      ORDER: order,
    };

    for (const control of CONTROL_ORDER) {
      const finding = byControl[control];
      findings.push(finding);
      counts[finding.status] += 1;

      for (const note of finding.notes) {
        notesSet.add(`${change.key}: ${note}`);
      }
    }

    matrix[change.key] = byControl;
  }

  const ready = sortedChanges.length > 0 && counts.fail === 0 && counts.unknown === 0;

  return {
    versionName: ctx.versionName,
    findings,
    matrix,
    counts,
    ready,
    notes: [...notesSet],
  };
}

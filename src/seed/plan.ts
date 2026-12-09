import type { AdapterResult } from '../adapters/types';

export const DEMO_LABEL = 'changeproof-demo';
export const TEST_EVIDENCE_LABEL = 'test-evidence';
export const SEED_VERSION_NAMES = [
  'demo-clean-1.0',
  'demo-violations-1.1',
  'demo-late-1.2',
  'demo-sameday-1.3',
] as const;

export type SeedChangeSpec = {
  id: string;
  summary: string;
  requiresDistinctAuthor: boolean;
  preferDistinctAuthor: boolean;
  selfApproved: boolean;
  statuses: readonly string[];
  linkTestEvidence: boolean;
};

export type SeedVersionPlan = {
  versionName: string;
  released: boolean;
  releaseDate: string;
  changes: readonly SeedChangeSpec[];
};

const ISO_YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Adds a signed day offset to an injected YYYY-MM-DD calendar date in pure UTC
 * without reading system clocks.
 */
export function addDaysYmd(baseYmd: string, deltaDays: number): AdapterResult<string> {
  const match = ISO_YMD_RE.exec(baseYmd.trim());
  if (!match) {
    return {
      ok: false,
      error: {
        code: 'invalid_date',
        message: 'today must be a valid YYYY-MM-DD date',
      },
    };
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return {
      ok: false,
      error: {
        code: 'invalid_date',
        message: 'today is not a valid calendar date',
      },
    };
  }
  const shifted = new Date(Date.UTC(year, month - 1, day + deltaDays));
  const y = String(shifted.getUTCFullYear()).padStart(4, '0');
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return { ok: true, value: `${y}-${m}-${d}` };
}

/**
 * Pure demo-data seed plan across four realistic release compliance scenarios.
 */
export function buildSeedPlan(today: string): AdapterResult<SeedVersionPlan[]> {
  const cleanDateRes = addDaysYmd(today, 3);
  if (!cleanDateRes.ok) return cleanDateRes;

  const violationsDateRes = addDaysYmd(today, 7);
  if (!violationsDateRes.ok) return violationsDateRes;

  const lateDateRes = addDaysYmd(today, -3);
  if (!lateDateRes.ok) return lateDateRes;

  const sameDayRes = addDaysYmd(today, 0);
  if (!sameDayRes.ok) return sameDayRes;

  const cleanChanges: SeedChangeSpec[] = [1, 2, 3].map((n) => ({
    id: `clean-${n}`,
    summary: `[ChangeProof Demo] Verified change #${n} for demo-clean-1.0`,
    requiresDistinctAuthor: true,
    preferDistinctAuthor: true,
    selfApproved: false,
    statuses: ['To Do', 'In Review', 'Approved'],
    linkTestEvidence: true,
  }));

  return {
    ok: true,
    value: [
      {
        versionName: 'demo-clean-1.0',
        released: true,
        releaseDate: cleanDateRes.value,
        changes: cleanChanges,
      },
      {
        versionName: 'demo-violations-1.1',
        released: false,
        releaseDate: violationsDateRes.value,
        changes: [
          {
            id: 'viol-self-approved',
            summary: '[ChangeProof Demo] Self-approved change (REVIEWER fail)',
            requiresDistinctAuthor: false,
            preferDistinctAuthor: false,
            selfApproved: true,
            statuses: ['To Do', 'In Review', 'Approved'],
            linkTestEvidence: true,
          },
          {
            id: 'viol-no-tests',
            summary: '[ChangeProof Demo] Approved without test-evidence link (TESTS fail)',
            requiresDistinctAuthor: false,
            preferDistinctAuthor: true,
            selfApproved: false,
            statuses: ['To Do', 'In Review', 'Approved'],
            linkTestEvidence: false,
          },
          {
            id: 'viol-unapproved',
            summary: '[ChangeProof Demo] Pending review, never approved (APPROVAL fail)',
            requiresDistinctAuthor: false,
            preferDistinctAuthor: false,
            selfApproved: false,
            statuses: ['To Do', 'In Review'],
            linkTestEvidence: true,
          },
          {
            id: 'viol-clean-control',
            summary: '[ChangeProof Demo] Clean control change inside demo-violations-1.1',
            requiresDistinctAuthor: true,
            preferDistinctAuthor: true,
            selfApproved: false,
            statuses: ['To Do', 'In Review', 'Approved'],
            linkTestEvidence: true,
          },
        ],
      },
      {
        versionName: 'demo-late-1.2',
        released: true,
        releaseDate: lateDateRes.value,
        changes: [
          {
            id: 'late-order-fail',
            summary: '[ChangeProof Demo] Approved after release date (ORDER fail)',
            requiresDistinctAuthor: true,
            preferDistinctAuthor: true,
            selfApproved: false,
            statuses: ['To Do', 'In Review', 'Approved'],
            linkTestEvidence: true,
          },
        ],
      },
      {
        versionName: 'demo-sameday-1.3',
        released: true,
        releaseDate: sameDayRes.value,
        changes: [
          {
            id: 'sameday-order-unknown',
            summary: '[ChangeProof Demo] Approved on release date (ORDER unknown)',
            requiresDistinctAuthor: true,
            preferDistinctAuthor: true,
            selfApproved: false,
            statuses: ['To Do', 'In Review', 'Approved'],
            linkTestEvidence: true,
          },
        ],
      },
    ],
  };
}

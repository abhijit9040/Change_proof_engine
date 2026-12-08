export type Status = 'pass' | 'fail' | 'unknown' | 'na';

export type ControlId = 'APPROVAL' | 'REVIEWER' | 'TESTS' | 'ORDER';

export type SourceState = 'ok' | 'failed' | 'not_requested';

export type Citation = {
  label: string;
  keyOrUrl: string;
};

export type LinkedIssue = {
  key: string;
  labels: string[];
  statusCategory: 'new' | 'indeterminate' | 'done' | 'unknown';
};

/**
 * Collector contract: approvedAt/approverAccountId come from the LATEST transition
 * into an approved status, unless a later transition moves the issue into a
 * pre-approval status without re-approval, in which case leave them undefined.
 */
export type ChangeRecord = {
  key: string;
  summary: string;
  authorAccountId?: string;
  authorName?: string;
  approverAccountId?: string;
  approverName?: string;
  approvedAt?: string;
  approvalTransition?: {
    from: string;
    to: string;
  };
  linkedIssues: LinkedIssue[];
  sources: {
    issue: SourceState;
    changelog: SourceState;
    links: SourceState;
    confluence: SourceState;
    graph: SourceState;
  };
};

export type ReleaseContext = {
  versionName: string;
  released: boolean;
  releaseDate?: string;
};

export type Finding = {
  changeKey: string;
  control: ControlId;
  status: Status;
  reason: string;
  citations: Citation[];
  noSourceReason?: string;
  notes: string[];
};

export type ReleaseReport = {
  versionName: string;
  findings: Finding[];
  matrix: Record<string, Record<ControlId, Finding>>;
  counts: Record<Status, number>;
  ready: boolean;
  notes: string[];
};

export type EvidencePackOptions = {
  generatedAt: string;
};

export type EvidencePackGap = {
  changeKey: string;
  control: ControlId;
  status: Exclude<Status, 'pass'>;
  reason: string;
  citations: Citation[];
  noSourceReason?: string;
  notes: string[];
};

export type EvidencePackJson = {
  versionName: string;
  released: boolean;
  releaseDate?: string;
  generatedAt: string;
  ready: boolean;
  counts: Record<Status, number>;
  findings: Finding[];
  gaps: EvidencePackGap[];
  notes: string[];
  limitations: string;
};

export type EvidencePack = {
  markdown: string;
  json: EvidencePackJson;
};

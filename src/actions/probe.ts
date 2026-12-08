// TEMPORARY: Phase 0.5/2b live probe and bundler canary. Remove after verifying live site shapes.
import api, { getAppContext, route, type APIResponse } from '@forge/api';
import { checkReleaseForProject } from '../adapters/checkRelease';
import { collectChange } from '../adapters/collector';
import { createForgeJiraRequester } from '../adapters/forgeJira';
import { DEFAULT_PROJECT_KEY } from '../adapters/jira';
import { evaluateRelease } from '../engine/evaluate';

const PROBE_PROJECT_KEY = DEFAULT_PROJECT_KEY;
const MAX_SHAPE_DEPTH = 6;

type ArrayShapeNode = {
  _type: 'array';
  state: 'empty' | 'non-empty';
  elementShape: ShapeNode;
};

type ObjectShapeNode = {
  [key: string]: ShapeNode;
};

type ShapeNode = string | ArrayShapeNode | ObjectShapeNode;

type GraphQLErrorSummary = {
  message: string;
  classification: string | null;
};

type ProbeCallRecord = {
  name: string;
  ok: boolean;
  httpStatus: number | null;
  shape: ShapeNode;
  errorMessages?: string[];
  operationName?: string;
  graphqlErrors?: GraphQLErrorSummary[];
};

function isArrayShape(node: ShapeNode): node is ArrayShapeNode {
  return typeof node === 'object' && '_type' in node && node._type === 'array';
}

function mergeShapes(a: ShapeNode, b: ShapeNode): ShapeNode {
  if (typeof a === 'string' && typeof b === 'string') {
    if (a === b) return a;
    const parts = new Set([...a.split(' | '), ...b.split(' | ')]);
    return [...parts].sort().join(' | ');
  }

  if (isArrayShape(a) && isArrayShape(b)) {
    if (a.state === 'empty') return b;
    if (b.state === 'empty') return a;
    return {
      _type: 'array',
      state: 'non-empty',
      elementShape: mergeShapes(a.elementShape, b.elementShape),
    };
  }

  if (typeof a === 'object' && typeof b === 'object' && !isArrayShape(a) && !isArrayShape(b)) {
    const objA = a as ObjectShapeNode;
    const objB = b as ObjectShapeNode;
    const keys = new Set([...Object.keys(objA), ...Object.keys(objB)]);
    const merged: ObjectShapeNode = {};
    for (const key of [...keys].sort()) {
      const valA = objA[key];
      const valB = objB[key];
      if (valA !== undefined && valB !== undefined) {
        merged[key] = mergeShapes(valA, valB);
      } else if (valA !== undefined) {
        merged[key] = mergeShapes(valA, 'undefined');
      } else if (valB !== undefined) {
        merged[key] = mergeShapes('undefined', valB);
      }
    }
    return merged;
  }

  return 'mixed';
}

function summarizeShape(value: unknown, depth = 0): ShapeNode {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value !== 'object') return typeof value;
  if (depth >= MAX_SHAPE_DEPTH) return Array.isArray(value) ? 'array(max-depth)' : 'object(max-depth)';

  if (Array.isArray(value)) {
    if (value.length === 0) {
      return { _type: 'array', state: 'empty', elementShape: 'empty' };
    }
    let merged = summarizeShape(value[0], depth + 1);
    for (let i = 1; i < value.length; i += 1) {
      merged = mergeShapes(merged, summarizeShape(value[i], depth + 1));
    }
    return { _type: 'array', state: 'non-empty', elementShape: merged };
  }

  const out: ObjectShapeNode = {};
  for (const key of Object.keys(value).sort()) {
    out[key] = summarizeShape((value as Record<string, unknown>)[key], depth + 1);
  }
  return out;
}

function redactSensitiveText(text: string): string {
  return text
    .replace(/ari:cloud:[a-z0-9-]+:[^:\s"']*:[^\s"']+/gi, '<ARI>')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<EMAIL>')
    .replace(/https?:\/\/[^\s"']+/gi, '<URL>')
    .replace(/\b[0-9a-f]{6}:[0-9a-f-]{10,}\b/gi, '<ACCOUNT_ID>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<UUID>')
    .replace(/\b\d{4,}\b/g, '<ID>');
}

function extractGraphQLErrors(parsed: unknown): GraphQLErrorSummary[] {
  if (!parsed || typeof parsed !== 'object') return [];
  const errors = (parsed as { errors?: unknown }).errors;
  if (!Array.isArray(errors)) return [];

  return errors.map((item) => {
    const e = item as { message?: unknown; extensions?: { classification?: unknown } };
    const message =
      typeof e?.message === 'string' ? redactSensitiveText(e.message) : 'non-string error message';
    const classification =
      typeof e?.extensions?.classification === 'string' ? e.extensions.classification : null;
    return { message, classification };
  });
}

function extractErrorMessages(parsed: unknown): string[] | undefined {
  if (!parsed || typeof parsed !== 'object') return undefined;
  const msgs = (parsed as { errorMessages?: unknown }).errorMessages;
  if (!Array.isArray(msgs) || msgs.length === 0) return undefined;
  return msgs.filter((m): m is string => typeof m === 'string').map(redactSensitiveText);
}

async function readResponseShape(response: APIResponse): Promise<{
  parsed: unknown;
  shape: ShapeNode;
}> {
  const rawText = await response.text();
  if (!rawText) {
    return { parsed: null, shape: 'empty-body' };
  }
  try {
    const parsed: unknown = JSON.parse(rawText);
    return { parsed, shape: summarizeShape(parsed) };
  } catch {
    return { parsed: null, shape: { _nonJsonBody: 'string' } };
  }
}

async function runCall(
  name: string,
  fn: () => Promise<APIResponse>,
): Promise<{ record: ProbeCallRecord; parsed: unknown }> {
  try {
    const response = await fn();
    const { parsed, shape } = await readResponseShape(response);
    return {
      record: {
        name,
        ok: response.ok,
        httpStatus: response.status,
        shape,
      },
      parsed,
    };
  } catch (err) {
    const errShape: ShapeNode =
      err && typeof err === 'object'
        ? { _thrown: 'Error', keys: summarizeShape(Object.keys(err)) }
        : { _thrown: typeof err };
    return {
      record: {
        name,
        ok: false,
        httpStatus: null,
        shape: errShape,
      },
      parsed: null,
    };
  }
}

function runBundlerCanary(): {
  ready: boolean;
  counts: { pass: number; fail: number; unknown: number; na: number };
  findingsCount: number;
} {
  const collected = collectChange({
    issue: {
      key: 'CPDEMO-CANARY-1',
      fields: {
        summary: 'Bundler canary fixture',
        assignee: { accountId: 'canary-author' },
      },
    },
    changelog: {
      complete: true,
      values: [
        {
          created: '2026-12-01T10:00:00.000+0000',
          author: { accountId: 'canary-approver' },
          items: [{ field: 'status', fromString: 'In Review', toString: 'Approved' }],
        },
      ],
    },
    linkedIssues: [
      { key: 'CPDEMO-CANARY-2', labels: ['test-evidence'], statusCategoryKey: 'done' },
    ],
  });

  const report = evaluateRelease([collected.record], {
    versionName: 'canary-1.0',
    released: true,
    releaseDate: '2026-12-10',
  });

  return {
    ready: report.ready,
    counts: report.counts,
    findingsCount: report.findings.length,
  };
}

function resolveCloudId(payload: unknown, context: unknown): string | undefined {
  const fromApp = getAppContext().installation?.contexts?.[0]?.cloudId;
  if (typeof fromApp === 'string' && fromApp.length > 0) return fromApp;

  const p = payload as { context?: { cloudId?: unknown } } | undefined;
  if (typeof p?.context?.cloudId === 'string' && p.context.cloudId.length > 0) {
    return p.context.cloudId;
  }

  const c = context as { cloudId?: unknown } | undefined;
  if (typeof c?.cloudId === 'string' && c.cloudId.length > 0) {
    return c.cloudId;
  }

  return undefined;
}

function summarizeFixVersions(searchIssues: Array<Record<string, unknown>>): {
  issuesChecked: number;
  issuesWithFixVersions: number;
  status: string;
  elementShape: ShapeNode;
} {
  const allFixVersions: unknown[] = [];
  let issuesWithFixVersions = 0;

  for (const issue of searchIssues) {
    const fields = issue.fields as { fixVersions?: unknown } | undefined;
    if (Array.isArray(fields?.fixVersions) && fields.fixVersions.length > 0) {
      issuesWithFixVersions += 1;
      allFixVersions.push(...fields.fixVersions);
    }
  }

  if (allFixVersions.length === 0) {
    return {
      issuesChecked: searchIssues.length,
      issuesWithFixVersions: 0,
      status: 'no issue has a fix version yet',
      elementShape: 'none',
    };
  }

  const merged = summarizeShape(allFixVersions);
  const elementShape = isArrayShape(merged) ? merged.elementShape : 'none';
  return {
    issuesChecked: searchIssues.length,
    issuesWithFixVersions,
    status: 'present',
    elementShape,
  };
}

/**
 * TEMPORARY Phase 0.5 live probe v2 Rovo action handler.
 * All calls execute as the signed-in user and emit shapes/redacted diagnostics only.
 */
export async function probe(payload?: unknown, context?: unknown): Promise<string> {
  const calls: ProbeCallRecord[] = [];

  // c. Enhanced JQL search first so we can derive the real project-key prefix from issues[0].key
  const jql = `project = ${PROBE_PROJECT_KEY} ORDER BY created ASC`;
  const searchFields = 'summary,assignee,reporter,labels,status,fixVersions,issuelinks';
  const searchRes = await runCall('c_jql_search', () =>
    api
      .asUser()
      .requestJira(
        route`/rest/api/3/search/jql?jql=${jql}&fields=${searchFields}&maxResults=10`,
        { headers: { Accept: 'application/json' } },
      ),
  );
  calls.push(searchRes.record);

  const searchIssues =
    searchRes.parsed &&
    typeof searchRes.parsed === 'object' &&
    Array.isArray((searchRes.parsed as { issues?: unknown[] }).issues)
      ? ((searchRes.parsed as { issues: Array<Record<string, unknown>> }).issues)
      : [];

  const firstIssue = searchIssues[0];
  const firstIssueKey = typeof firstIssue?.key === 'string' ? firstIssue.key : undefined;
  const firstIssueId = typeof firstIssue?.id === 'string' ? firstIssue.id : undefined;
  const derivedProjectKey =
    firstIssueKey && firstIssueKey.includes('-')
      ? firstIssueKey.split('-')[0]
      : PROBE_PROJECT_KEY;

  const fixVersionsSummary = summarizeFixVersions(searchIssues);

  // a1. Project metadata (using derivedProjectKey)
  const projectRes = await runCall('a1_project', () =>
    api.asUser().requestJira(route`/rest/api/3/project/${derivedProjectKey}`, {
      headers: { Accept: 'application/json' },
    }),
  );
  const a1ErrorMessages =
    projectRes.record.httpStatus === 404 ? extractErrorMessages(projectRes.parsed) : undefined;
  calls.push({
    ...projectRes.record,
    ...(a1ErrorMessages !== undefined ? { errorMessages: a1ErrorMessages } : {}),
  });

  // a2. Project statuses (using derivedProjectKey)
  const statusesRes = await runCall('a2_project_statuses', () =>
    api.asUser().requestJira(route`/rest/api/3/project/${derivedProjectKey}/statuses`, {
      headers: { Accept: 'application/json' },
    }),
  );
  calls.push(statusesRes.record);

  // b. Project versions (using derivedProjectKey)
  const versionsRes = await runCall('b_project_versions', () =>
    api.asUser().requestJira(route`/rest/api/3/project/${derivedProjectKey}/versions`, {
      headers: { Accept: 'application/json' },
    }),
  );
  calls.push(versionsRes.record);

  // d. Changelog of the first issue from (c)
  if (firstIssueKey) {
    const changelogRes = await runCall('d_issue_changelog', () =>
      api.asUser().requestJira(route`/rest/api/3/issue/${firstIssueKey}/changelog`, {
        headers: { Accept: 'application/json' },
      }),
    );
    calls.push(changelogRes.record);
  } else {
    calls.push({
      name: 'd_issue_changelog',
      ok: false,
      httpStatus: null,
      shape: { _skipped: 'no issue key returned from c_jql_search' },
    });
  }

  // e. Linked issue lookup from issuelinks embedded in (c)
  let linkedIssueKey: string | undefined;
  let embeddedLinkShape: ShapeNode = 'none-found';
  for (const issue of searchIssues) {
    const fields = issue.fields as { issuelinks?: unknown[] } | undefined;
    if (!Array.isArray(fields?.issuelinks) || fields.issuelinks.length === 0) continue;
    embeddedLinkShape = summarizeShape(fields.issuelinks);
    for (const link of fields.issuelinks) {
      const l = link as {
        outwardIssue?: { key?: unknown };
        inwardIssue?: { key?: unknown };
      };
      if (typeof l.outwardIssue?.key === 'string') {
        linkedIssueKey = l.outwardIssue.key;
        break;
      }
      if (typeof l.inwardIssue?.key === 'string') {
        linkedIssueKey = l.inwardIssue.key;
        break;
      }
    }
    if (linkedIssueKey) break;
  }

  if (linkedIssueKey) {
    const linkedRes = await runCall('e_linked_issue_lookup', () =>
      api
        .asUser()
        .requestJira(route`/rest/api/3/issue/${linkedIssueKey}?fields=labels,status,summary`, {
          headers: { Accept: 'application/json' },
        }),
    );
    calls.push({
      ...linkedRes.record,
      shape: {
        embeddedInSearch: embeddedLinkShape,
        secondLookup: linkedRes.record.shape,
      },
    });
  } else {
    calls.push({
      name: 'e_linked_issue_lookup',
      ok: false,
      httpStatus: null,
      shape: { embeddedInSearch: embeddedLinkShape, secondLookup: 'no linked issue key found' },
    });
  }

  // f. Teamwork Graph call (GraphQL via api.asUser().requestTeamworkGraph; max 2 attempts)
  const cloudId = resolveCloudId(payload, context);
  if (cloudId && firstIssueId) {
    const issueAri = `ari:cloud:jira:${cloudId}:issue/${firstIssueId}`;
    // Documented jiraWorkItem direct object query adapted without assignee (only read:graph:issue:jira scope)
    const op1Name = 'ProbeJiraWorkItem';
    const jiraWorkItemQuery = `
      query ${op1Name}($id: ID!) {
        jiraWorkItem(id: $id) {
          id
          title
          status {
            name
          }
          createdAt
        }
      }
    `;
    const attempt1 = await runCall('f_teamwork_graph_attempt1', () =>
      api.asUser().requestTeamworkGraph(jiraWorkItemQuery, { id: issueAri }, op1Name),
    );
    const attempt1Errors = extractGraphQLErrors(attempt1.parsed);
    const attempt1Ok = attempt1.record.ok && attempt1Errors.length === 0;
    calls.push({
      ...attempt1.record,
      ok: attempt1Ok,
      operationName: op1Name,
      ...(attempt1Errors.length > 0 ? { graphqlErrors: attempt1Errors } : {}),
    });

    if (!attempt1Ok) {
      // Documented echo connectivity query to separate schema/ARI failure from endpoint/auth failure
      const op2Name = 'ProbeTeamworkGraphEcho';
      const echoQuery = `
        query ${op2Name} {
          echo(myString: "probe")
        }
      `;
      const attempt2 = await runCall('f_teamwork_graph_attempt2', () =>
        api.asUser().requestTeamworkGraph(echoQuery, undefined, op2Name),
      );
      const attempt2Errors = extractGraphQLErrors(attempt2.parsed);
      calls.push({
        ...attempt2.record,
        ok: attempt2.record.ok && attempt2Errors.length === 0,
        operationName: op2Name,
        ...(attempt2Errors.length > 0 ? { graphqlErrors: attempt2Errors } : {}),
      });
    }
  } else {
    calls.push({
      name: 'f_teamwork_graph',
      ok: false,
      httpStatus: null,
      shape: {
        _skipped: 'missing cloudId or firstIssueId',
        hasCloudId: typeof cloudId,
        hasFirstIssueId: typeof firstIssueId,
      },
    });
  }

  // g. Bundler canary
  const canary = runBundlerCanary();

  // h. Live pipeline check (Phase 2b TEMPORARY)
  let pipeline: unknown;
  try {
    const pipelineRes = await checkReleaseForProject(createForgeJiraRequester(), {
      projectKey: DEFAULT_PROJECT_KEY,
      versionName: 'probe-1.0',
    });
    if (!pipelineRes.ok) {
      pipeline = {
        ok: false,
        error: {
          code: pipelineRes.error.code,
          message: redactSensitiveText(pipelineRes.error.message),
        },
      };
    } else {
      const changes: Record<string, Record<string, { status: string; reason: string }>> = {};
      for (const [changeKey, controls] of Object.entries(pipelineRes.value.report.matrix)) {
        changes[changeKey] = {
          APPROVAL: { status: controls.APPROVAL.status, reason: controls.APPROVAL.reason },
          REVIEWER: { status: controls.REVIEWER.status, reason: controls.REVIEWER.reason },
          TESTS: { status: controls.TESTS.status, reason: controls.TESTS.reason },
          ORDER: { status: controls.ORDER.status, reason: controls.ORDER.reason },
        };
      }
      pipeline = {
        ok: true,
        ready: pipelineRes.value.report.ready,
        counts: pipelineRes.value.report.counts,
        truncated: pipelineRes.value.truncated,
        changes,
      };
    }
  } catch {
    pipeline = { ok: false, error: { code: 'unexpected_error', message: 'pipeline check threw' } };
  }

  const pipelineSerialized = JSON.stringify(pipeline);
  const uuidRe = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  if (
    pipelineSerialized.includes('@') ||
    pipelineSerialized.includes('accountId') ||
    uuidRe.test(pipelineSerialized)
  ) {
    const errJson = JSON.stringify({
      error: 'redaction_guard_triggered',
      message: 'pipeline output matched forbidden pattern (@, accountId, or UUID)',
    });
    console.log(errJson);
    return errJson;
  }

  const output = {
    env: {
      nodeVersion: process.version,
    },
    jqlUsed: jql,
    derivedProjectKey,
    fixVersionsSummary,
    canary,
    pipeline,
    calls,
  };

  const jsonString = JSON.stringify(output);
  if (jsonString.includes('@') || uuidRe.test(jsonString)) {
    const errJson = JSON.stringify({
      error: 'redaction_guard_triggered',
      message: 'probe output matched forbidden pattern (@ or UUID)',
    });
    console.log(errJson);
    return errJson;
  }

  console.log(jsonString);
  return jsonString;
}

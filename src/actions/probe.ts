// TEMPORARY: Phase 0.5 live probe and bundler canary. Remove after verifying live site shapes.
import api, { getAppContext, route, type APIResponse } from '@forge/api';
import { collectChange } from '../adapters/collector.ts';
import { evaluateRelease } from '../engine/evaluate.ts';

const PROBE_PROJECT_KEY = 'CPDEMO';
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

type ProbeCallRecord = {
  name: string;
  ok: boolean;
  httpStatus: number | null;
  shape: ShapeNode;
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

function resolveCloudId(
  payload: unknown,
  context: unknown,
): string | undefined {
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

/**
 * TEMPORARY Phase 0.5 live probe Rovo action handler.
 * All calls execute as the signed-in user and emit field shapes only (no values/PII).
 */
export async function probe(payload?: unknown, context?: unknown): Promise<string> {
  const calls: ProbeCallRecord[] = [];

  // a1. Project metadata
  const projectRes = await runCall('a1_project', () =>
    api.asUser().requestJira(route`/rest/api/3/project/${PROBE_PROJECT_KEY}`, {
      headers: { Accept: 'application/json' },
    }),
  );
  calls.push(projectRes.record);

  // a2. Project statuses
  const statusesRes = await runCall('a2_project_statuses', () =>
    api.asUser().requestJira(route`/rest/api/3/project/${PROBE_PROJECT_KEY}/statuses`, {
      headers: { Accept: 'application/json' },
    }),
  );
  calls.push(statusesRes.record);

  // b. Project versions (check released and releaseDate shape)
  const versionsRes = await runCall('b_project_versions', () =>
    api.asUser().requestJira(route`/rest/api/3/project/${PROBE_PROJECT_KEY}/versions`, {
      headers: { Accept: 'application/json' },
    }),
  );
  calls.push(versionsRes.record);

  // c. Enhanced JQL search with collector-required fields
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
    const fullQuery = `
      query ProbeJiraWorkItem($id: ID!) {
        jiraWorkItem(id: $id) {
          id
          key
          summary
          status {
            name
          }
        }
      }
    `;
    const attempt1 = await runCall('f_teamwork_graph_attempt1', () =>
      api.asUser().requestTeamworkGraph(fullQuery, { id: issueAri }),
    );
    const attempt1GraphErrors =
      attempt1.parsed &&
      typeof attempt1.parsed === 'object' &&
      Array.isArray((attempt1.parsed as { errors?: unknown[] }).errors) &&
      (attempt1.parsed as { errors: unknown[] }).errors.length > 0;

    if (attempt1.record.ok && !attempt1GraphErrors) {
      calls.push(attempt1.record);
    } else {
      calls.push({ ...attempt1.record, ok: false });
      const minimalQuery = `
        query ProbeJiraWorkItemMinimal($id: ID!) {
          jiraWorkItem(id: $id) {
            id
          }
        }
      `;
      const attempt2 = await runCall('f_teamwork_graph_attempt2', () =>
        api.asUser().requestTeamworkGraph(minimalQuery, { id: issueAri }),
      );
      const attempt2GraphErrors =
        attempt2.parsed &&
        typeof attempt2.parsed === 'object' &&
        Array.isArray((attempt2.parsed as { errors?: unknown[] }).errors) &&
        (attempt2.parsed as { errors: unknown[] }).errors.length > 0;
      calls.push({ ...attempt2.record, ok: attempt2.record.ok && !attempt2GraphErrors });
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

  const output = {
    env: {
      nodeVersion: process.version,
    },
    canary,
    calls,
  };

  const jsonString = JSON.stringify(output);
  console.log(jsonString);
  return jsonString;
}

import { findRedactionViolation } from '../actions/redactionGuard';
import {
  listVersions,
  validateProjectKey,
  type JiraResponse,
} from '../adapters/jira';
import { isApprovedStatus } from '../engine/controls';
import {
  buildSeedPlan,
  DEMO_LABEL,
  TEST_EVIDENCE_LABEL,
  type SeedChangeSpec,
  type SeedVersionPlan,
} from './plan';

export type SeedRequestInit = {
  method?: 'GET' | 'POST';
  body?: unknown;
};

export type SeedJiraRequester = (
  path: string,
  init?: SeedRequestInit,
) => Promise<JiraResponse>;

export type SeedRequesters = {
  asUser: SeedJiraRequester;
  asApp: SeedJiraRequester;
};

export type AuthorStrategy = 'A' | 'B' | 'C' | 'none';
export type SeedVersionStatus = 'created' | 'skipped' | 'partial' | 'failed';

export type SeedVersionResult = {
  version: string;
  status: SeedVersionStatus;
  issuesCreated: number;
  strategy: AuthorStrategy;
  notes: string[];
};

type WorkflowTargetNames = {
  issueTypeId: string;
  issueTypeName: string;
  initialStatusName: string;
  statusMap: Record<string, string>;
};

type RawProject = {
  id?: string;
  key?: string;
};

type RawProjectStatusEntry = {
  id?: string;
  name?: string;
  subtask?: boolean;
  statuses?: Array<{ name?: string }>;
};

type RawUser = {
  accountId?: string;
  accountType?: string;
};

function sanitizeSeedOutput(result: SeedVersionResult): SeedVersionResult {
  const violation = findRedactionViolation(result, 'seedVersion', true);
  if (!violation) return result;
  return {
    version: result.version,
    status: 'failed',
    issuesCreated: result.issuesCreated,
    strategy: result.strategy,
    notes: [`Output redacted due to forbidden pattern (${violation.pattern})`],
  };
}

function failResult(version: string, note: string, strategy: AuthorStrategy = 'none'): SeedVersionResult {
  return sanitizeSeedOutput({
    version,
    status: 'failed',
    issuesCreated: 0,
    strategy,
    notes: [note],
  });
}

async function safeJson(response: JiraResponse): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function resolveWorkflowForProject(entries: RawProjectStatusEntry[]): {
  ok: true;
  value: WorkflowTargetNames;
} | {
  ok: false;
  missing: string[];
  noIssueType?: boolean;
} {
  const nonSubtask = entries.filter(
    (e) => e && e.subtask !== true && typeof e.id === 'string' && e.id.trim() !== '',
  );
  if (nonSubtask.length === 0) {
    return { ok: false, missing: [], noIssueType: true };
  }

  let bestMissing: string[] = ['To Do', 'In Review', 'Approved', 'Done'];
  for (const issueType of nonSubtask) {
    const names = (issueType.statuses ?? [])
      .map((s) => (typeof s?.name === 'string' ? s.name.trim() : ''))
      .filter((s) => s.length > 0);

    const toDo = names.find((n) => n.toLowerCase() === 'to do');
    const inReview = names.find((n) => n.toLowerCase() === 'in review');
    const approved = names.find((n) => isApprovedStatus(n));
    const done = names.find((n) => n.toLowerCase() === 'done');

    const missing: string[] = [];
    if (!toDo) missing.push('To Do');
    if (!inReview) missing.push('In Review');
    if (!approved) missing.push('Approved');
    if (!done) missing.push('Done');

    if (missing.length === 0 && toDo && inReview && approved && done) {
      return {
        ok: true,
        value: {
          issueTypeId: issueType.id!,
          issueTypeName: issueType.name ?? 'Issue',
          initialStatusName: toDo,
          statusMap: {
            'to do': toDo,
            'in review': inReview,
            approved,
            done,
          },
        },
      };
    }

    if (missing.length < bestMissing.length) {
      bestMissing = missing;
    }
  }

  return { ok: false, missing: bestMissing };
}

async function fetchMyselfAccountId(asUser: SeedJiraRequester): Promise<string | null> {
  const res = await asUser('/rest/api/3/myself', { method: 'GET' });
  if (res.status < 200 || res.status >= 300) return null;
  const data = (await safeJson(res)) as RawUser | null;
  return typeof data?.accountId === 'string' && data.accountId.trim() !== ''
    ? data.accountId
    : null;
}

async function fetchSecondAssignableAccountId(
  asUser: SeedJiraRequester,
  projectKey: string,
  currentAccountId: string,
): Promise<string | null> {
  const res = await asUser(
    `/rest/api/3/user/assignable/search?project=${encodeURIComponent(projectKey)}&maxResults=50`,
    { method: 'GET' },
  );
  if (res.status < 200 || res.status >= 300) return null;
  const data = await safeJson(res);
  if (!Array.isArray(data)) return null;

  const candidates = data.filter(
    (u): u is RawUser =>
      Boolean(u && typeof u === 'object' && typeof (u as RawUser).accountId === 'string') &&
      (u as RawUser).accountId !== currentAccountId,
  );
  if (candidates.length === 0) return null;

  const human = candidates.find((u) => u.accountType === 'atlassian') ?? candidates[0];
  return human.accountId ?? null;
}

async function transitionIssueThrough(
  asUser: SeedJiraRequester,
  issueKey: string,
  targetStatuses: readonly string[],
  workflow: WorkflowTargetNames,
): Promise<{ ok: true } | { ok: false; note: string }> {
  for (let i = 0; i < targetStatuses.length; i += 1) {
    const rawTarget = targetStatuses[i];
    const resolvedTarget = workflow.statusMap[rawTarget.toLowerCase()] ?? rawTarget;

    const getRes = await asUser(
      `/rest/api/3/issue/${encodeURIComponent(issueKey)}/transitions`,
      { method: 'GET' },
    );
    if (getRes.status < 200 || getRes.status >= 300) {
      return {
        ok: false,
        note: `Failed to fetch transitions for ${issueKey} (HTTP ${getRes.status})`,
      };
    }
    const transBody = (await safeJson(getRes)) as {
      transitions?: Array<{ id?: string; name?: string; to?: { name?: string } }>;
    } | null;
    const transitions = Array.isArray(transBody?.transitions) ? transBody.transitions : [];
    const match = transitions.find(
      (t) =>
        typeof t?.to?.name === 'string' &&
        t.to.name.trim().toLowerCase() === resolvedTarget.trim().toLowerCase(),
    );

    if (!match || !match.id) {
      // New issues typically start in 'To Do' with no self-transition back to 'To Do'.
      if (i === 0 && resolvedTarget.trim().toLowerCase() === workflow.initialStatusName.toLowerCase()) {
        continue;
      }
      return {
        ok: false,
        note: `No transition to status ${resolvedTarget} available for ${issueKey}`,
      };
    }

    const postRes = await asUser(
      `/rest/api/3/issue/${encodeURIComponent(issueKey)}/transitions`,
      {
        method: 'POST',
        body: { transition: { id: match.id } },
      },
    );
    if (postRes.status < 200 || postRes.status >= 300) {
      return {
        ok: false,
        note: `Failed to transition ${issueKey} to ${resolvedTarget} (HTTP ${postRes.status})`,
      };
    }
  }
  return { ok: true };
}

async function createVersionWithFallback(
  asUser: SeedJiraRequester,
  projectKey: string,
  projectId: string | undefined,
  plan: SeedVersionPlan,
): Promise<
  | { ok: true; versionId?: string; notes: string[] }
  | { ok: false; note: string }
> {
  const buildBody = (released: boolean) => ({
    name: plan.versionName,
    ...(projectId && /^\d+$/.test(projectId) ? { projectId: Number(projectId) } : { project: projectKey }),
    released,
    releaseDate: plan.releaseDate,
  });

  const firstRes = await asUser('/rest/api/3/version', {
    method: 'POST',
    body: buildBody(plan.released),
  });
  if (firstRes.status >= 200 && firstRes.status < 300) {
    const body = (await safeJson(firstRes)) as { id?: string } | null;
    return {
      ok: true,
      ...(typeof body?.id === 'string' ? { versionId: body.id } : {}),
      notes: [],
    };
  }

  if (firstRes.status === 400 && plan.released) {
    const fallbackRes = await asUser('/rest/api/3/version', {
      method: 'POST',
      body: buildBody(false),
    });
    if (fallbackRes.status >= 200 && fallbackRes.status < 300) {
      const body = (await safeJson(fallbackRes)) as { id?: string } | null;
      return {
        ok: true,
        ...(typeof body?.id === 'string' ? { versionId: body.id } : {}),
        notes: [
          `Jira rejected released=true with future releaseDate (${plan.releaseDate}); fell back to released=false (ORDER will show na)`,
        ],
      };
    }
    return {
      ok: false,
      note: `Failed to create version ${plan.versionName} even with released=false fallback (HTTP ${fallbackRes.status})`,
    };
  }

  return {
    ok: false,
    note: `Failed to create version ${plan.versionName} (HTTP ${firstRes.status})`,
  };
}

/**
 * Seeds a single demo Fix Version sequentially with strict project isolation and redaction safety.
 */
export async function seedVersionForProject(
  requesters: SeedRequesters,
  input: { projectKey: string; versionName: string; today: string },
): Promise<SeedVersionResult> {
  try {
    const projectCheck = validateProjectKey(input.projectKey);
    if (!projectCheck.ok) {
      return failResult(input.versionName, projectCheck.error.message);
    }
    const projectKey = projectCheck.value;

    const planRes = buildSeedPlan(input.today);
    if (!planRes.ok) {
      return failResult(input.versionName, planRes.error.message);
    }
    const plan = planRes.value.find((p) => p.versionName === input.versionName);
    if (!plan) {
      return failResult(input.versionName, `Unknown seed version: ${input.versionName}`);
    }

    // Preflight 1: verify target project exists
    const projectRes = await requesters.asUser(
      `/rest/api/3/project/${encodeURIComponent(projectKey)}`,
      { method: 'GET' },
    );
    if (projectRes.status < 200 || projectRes.status >= 300) {
      return failResult(
        plan.versionName,
        `Project ${projectKey} not found or inaccessible (HTTP ${projectRes.status})`,
      );
    }
    const projectData = (await safeJson(projectRes)) as RawProject | null;
    const projectId = typeof projectData?.id === 'string' ? projectData.id : undefined;

    // Preflight 2: verify required workflow statuses and usable non-subtask issue type
    const statusesRes = await requesters.asUser(
      `/rest/api/3/project/${encodeURIComponent(projectKey)}/statuses`,
      { method: 'GET' },
    );
    if (statusesRes.status < 200 || statusesRes.status >= 300) {
      return failResult(
        plan.versionName,
        `Failed to read workflow statuses for ${projectKey} (HTTP ${statusesRes.status})`,
      );
    }
    const statusesData = await safeJson(statusesRes);
    const workflowRes = Array.isArray(statusesData)
      ? resolveWorkflowForProject(statusesData as RawProjectStatusEntry[])
      : { ok: false as const, missing: [], noIssueType: true };
    if (!workflowRes.ok) {
      if (workflowRes.noIssueType) {
        return failResult(
          plan.versionName,
          `No usable non-subtask issue type found in project ${projectKey}`,
        );
      }
      return failResult(
        plan.versionName,
        `Missing required workflow statuses in project ${projectKey}: ${workflowRes.missing.join(', ')}`,
      );
    }
    const workflow = workflowRes.value;

    // Preflight 3: discover link type ('relat' preferred, else first)
    const linkTypeRes = await requesters.asUser('/rest/api/3/issueLinkType', { method: 'GET' });
    if (linkTypeRes.status < 200 || linkTypeRes.status >= 300) {
      return failResult(
        plan.versionName,
        `Failed to fetch issue link types (HTTP ${linkTypeRes.status})`,
      );
    }
    const linkTypeBody = (await safeJson(linkTypeRes)) as {
      issueLinkTypes?: Array<{ name?: string }>;
    } | null;
    const linkTypes = Array.isArray(linkTypeBody?.issueLinkTypes)
      ? linkTypeBody.issueLinkTypes.filter((lt) => typeof lt?.name === 'string' && lt.name.trim() !== '')
      : [];
    if (linkTypes.length === 0) {
      return failResult(plan.versionName, 'No issue link types available in Jira');
    }
    const linkTypeName =
      linkTypes.find((lt) => lt.name!.toLowerCase().includes('relat'))?.name ?? linkTypes[0].name!;

    // Preflight 4: idempotency check
    const existingRes = await listVersions(requesters.asUser, projectKey);
    if (!existingRes.ok) {
      return failResult(plan.versionName, existingRes.error.message);
    }
    const targetLower = plan.versionName.trim().toLowerCase();
    if (existingRes.value.some((v) => v.name.trim().toLowerCase() === targetLower)) {
      return sanitizeSeedOutput({
        version: plan.versionName,
        status: 'skipped',
        issuesCreated: 0,
        strategy: 'none',
        notes: ['already seeded'],
      });
    }

    // Create Fix Version
    const versionCreateRes = await createVersionWithFallback(
      requesters.asUser,
      projectKey,
      projectId,
      plan,
    );
    if (!versionCreateRes.ok) {
      return failResult(plan.versionName, versionCreateRes.note);
    }
    const notes: string[] = [...versionCreateRes.notes];
    const fixVersionsField = versionCreateRes.versionId
      ? [{ id: versionCreateRes.versionId }]
      : [{ name: plan.versionName }];

    let cachedMyself: string | null | undefined;
    const getMyself = async (): Promise<string | null> => {
      if (cachedMyself !== undefined) return cachedMyself;
      cachedMyself = await fetchMyselfAccountId(requesters.asUser);
      return cachedMyself;
    };

    let strategy: AuthorStrategy = 'none';
    let secondHumanAccountId: string | null | undefined;
    let issuesCreated = 0;
    let skippedCleanCount = 0;

    const ensureFallbackStrategy = async (): Promise<'B' | 'C'> => {
      if (strategy === 'B' || strategy === 'C') return strategy;
      const myId = await getMyself();
      if (myId) {
        secondHumanAccountId = await fetchSecondAssignableAccountId(
          requesters.asUser,
          projectKey,
          myId,
        );
      }
      if (secondHumanAccountId) {
        strategy = 'B';
        notes.push('Strategy B selected: asApp lacked create permission (HTTP 403); assigned clean issues to second assignable user');
        return 'B';
      }
      strategy = 'C';
      notes.push(
        'Strategy C: asApp could not create issues (HTTP 403) and no second assignable human was found; clean changes skipped',
      );
      return 'C';
    };

    const createChangeIssue = async (change: SeedChangeSpec): Promise<string | null> => {
      if (change.selfApproved || (!change.requiresDistinctAuthor && !change.preferDistinctAuthor)) {
        const myId = await getMyself();
        const res = await requesters.asUser('/rest/api/3/issue', {
          method: 'POST',
          body: {
            fields: {
              project: { key: projectKey },
              issuetype: { id: workflow.issueTypeId },
              summary: change.summary,
              labels: [DEMO_LABEL],
              fixVersions: fixVersionsField,
              ...(myId ? { assignee: { accountId: myId } } : {}),
            },
          },
        });
        if (res.status < 200 || res.status >= 300) {
          notes.push(`Failed to create ${change.id} (HTTP ${res.status})`);
          return null;
        }
        const created = (await safeJson(res)) as { key?: string } | null;
        return typeof created?.key === 'string' ? created.key : null;
      }

      if (strategy === 'none' || strategy === 'A') {
        const appRes = await requesters.asApp('/rest/api/3/issue', {
          method: 'POST',
          body: {
            fields: {
              project: { key: projectKey },
              issuetype: { id: workflow.issueTypeId },
              summary: change.summary,
              labels: [DEMO_LABEL],
              fixVersions: fixVersionsField,
              assignee: null,
            },
          },
        });
        if (appRes.status >= 200 && appRes.status < 300) {
          strategy = 'A';
          const created = (await safeJson(appRes)) as { key?: string } | null;
          return typeof created?.key === 'string' ? created.key : null;
        }
        if (appRes.status !== 403 && appRes.status !== 401) {
          notes.push(`Failed to create ${change.id} asApp (HTTP ${appRes.status})`);
          return null;
        }
        await ensureFallbackStrategy();
      }

      if (strategy === 'B' && secondHumanAccountId) {
        const userRes = await requesters.asUser('/rest/api/3/issue', {
          method: 'POST',
          body: {
            fields: {
              project: { key: projectKey },
              issuetype: { id: workflow.issueTypeId },
              summary: change.summary,
              labels: [DEMO_LABEL],
              fixVersions: fixVersionsField,
              assignee: { accountId: secondHumanAccountId },
            },
          },
        });
        if (userRes.status < 200 || userRes.status >= 300) {
          notes.push(`Failed to create ${change.id} via Strategy B (HTTP ${userRes.status})`);
          return null;
        }
        const created = (await safeJson(userRes)) as { key?: string } | null;
        return typeof created?.key === 'string' ? created.key : null;
      }

      // Strategy C: skip clean changes, allow non-clean changes as current user
      if (change.requiresDistinctAuthor) {
        skippedCleanCount += 1;
        return null;
      }
      const myId = await getMyself();
      const userRes = await requesters.asUser('/rest/api/3/issue', {
        method: 'POST',
        body: {
          fields: {
            project: { key: projectKey },
            issuetype: { id: workflow.issueTypeId },
            summary: change.summary,
            labels: [DEMO_LABEL],
            fixVersions: fixVersionsField,
            ...(myId ? { assignee: { accountId: myId } } : {}),
          },
        },
      });
      if (userRes.status < 200 || userRes.status >= 300) {
        notes.push(`Failed to create ${change.id} (HTTP ${userRes.status})`);
        return null;
      }
      const created = (await safeJson(userRes)) as { key?: string } | null;
      return typeof created?.key === 'string' ? created.key : null;
    };

    for (const change of plan.changes) {
      const changeKey = await createChangeIssue(change);
      if (!changeKey) continue;
      issuesCreated += 1;

      const transRes = await transitionIssueThrough(
        requesters.asUser,
        changeKey,
        change.statuses,
        workflow,
      );
      if (!transRes.ok) {
        notes.push(transRes.note);
      }

      if (change.linkTestEvidence) {
        const evRes = await requesters.asUser('/rest/api/3/issue', {
          method: 'POST',
          body: {
            fields: {
              project: { key: projectKey },
              issuetype: { id: workflow.issueTypeId },
              summary: `[ChangeProof Demo] Test evidence for ${changeKey}`,
              labels: [DEMO_LABEL, TEST_EVIDENCE_LABEL],
            },
          },
        });
        if (evRes.status >= 200 && evRes.status < 300) {
          const evBody = (await safeJson(evRes)) as { key?: string } | null;
          const evKey = typeof evBody?.key === 'string' ? evBody.key : null;
          if (evKey) {
            issuesCreated += 1;
            const evTrans = await transitionIssueThrough(
              requesters.asUser,
              evKey,
              ['To Do', 'Done'],
              workflow,
            );
            if (!evTrans.ok) notes.push(evTrans.note);

            const linkRes = await requesters.asUser('/rest/api/3/issueLink', {
              method: 'POST',
              body: {
                type: { name: linkTypeName },
                inwardIssue: { key: evKey },
                outwardIssue: { key: changeKey },
              },
            });
            if (linkRes.status < 200 || linkRes.status >= 300) {
              notes.push(`Failed to link ${evKey} to ${changeKey} (HTTP ${linkRes.status})`);
            }
          }
        } else {
          notes.push(`Failed to create test-evidence for ${changeKey} (HTTP ${evRes.status})`);
        }
      }
    }

    const status: SeedVersionStatus =
      skippedCleanCount > 0 ? 'partial' : issuesCreated > 0 ? 'created' : 'partial';

    return sanitizeSeedOutput({
      version: plan.versionName,
      status,
      issuesCreated,
      strategy,
      notes,
    });
  } catch {
    return failResult(input.versionName, 'Unexpected error while seeding demo version');
  }
}

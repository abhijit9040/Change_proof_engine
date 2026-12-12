import { findRedactionViolation } from '../actions/redactionGuard';
import { validateProjectKey, type JiraResponse } from '../adapters/jira';
import { isApprovedStatus } from '../engine/controls';
import type { SeedJiraRequester, SeedRequesters } from './run';

const RELEASES_FIX_TEXT =
  'Click "+" at the end of the space tab row, select Releases, then click Add to navigation.';
const APPROVED_STATUS_FIX_TEXT =
  'Rename the middle column to "Approved" (or add one with that exact name), keeping To Do, In Review, and Done.';

export type SetupCheckStatus = 'pass' | 'fail';

export type SetupCheckItem = {
  id: 'releases_field' | 'workflow_statuses' | 'issue_type' | 'app_create_permission';
  label: string;
  status: SetupCheckStatus;
  fix: string;
};

export type SetupCheckResult = {
  projectKey: string;
  readyToSeed: boolean;
  checks: SetupCheckItem[];
};

type RawFeature = {
  feature?: string;
  localisedName?: string;
  state?: string;
};

type RawProjectStatusEntry = {
  id?: string;
  name?: string;
  subtask?: boolean;
  statuses?: Array<{ name?: string }>;
};

async function safeJson(response: JiraResponse): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function guardSetupOutput(result: SetupCheckResult): SetupCheckResult {
  const violation = findRedactionViolation(result, 'setupCheck', true);
  if (!violation) return result;
  return {
    projectKey: result.projectKey,
    readyToSeed: false,
    checks: result.checks.map((c) => ({
      ...c,
      status: 'fail',
      fix: `Output redacted due to forbidden pattern (${violation.pattern})`,
    })),
  };
}

function inspectStatuses(entries: RawProjectStatusEntry[]): {
  usableIssueTypeId: string | null;
  missingStatuses: string[];
} {
  const nonSubtask = entries.filter(
    (e) => e && e.subtask !== true && typeof e.id === 'string' && e.id.trim() !== '',
  );
  if (nonSubtask.length === 0) {
    return {
      usableIssueTypeId: null,
      missingStatuses: ['To Do', 'In Review', 'Approved', 'Done'],
    };
  }

  let bestMissing: string[] = ['To Do', 'In Review', 'Approved', 'Done'];
  for (const entry of nonSubtask) {
    const names = (entry.statuses ?? [])
      .map((s) => (typeof s?.name === 'string' ? s.name.trim() : ''))
      .filter((s) => s.length > 0);

    const missing: string[] = [];
    if (!names.some((n) => n.toLowerCase() === 'to do')) missing.push('To Do');
    if (!names.some((n) => n.toLowerCase() === 'in review')) missing.push('In Review');
    if (!names.some((n) => isApprovedStatus(n))) missing.push('Approved');
    if (!names.some((n) => n.toLowerCase() === 'done')) missing.push('Done');

    if (missing.length === 0) {
      return { usableIssueTypeId: entry.id!, missingStatuses: [] };
    }
    if (missing.length < bestMissing.length) {
      bestMissing = missing;
    }
  }

  return {
    usableIssueTypeId: nonSubtask[0].id!,
    missingStatuses: bestMissing,
  };
}

async function checkReleasesAvailable(
  asUser: SeedJiraRequester,
  projectKey: string,
  usableIssueTypeId: string | null,
): Promise<SetupCheckItem> {
  const encKey = encodeURIComponent(projectKey);

  // 1a. Check project features toggle (if exposed)
  const featRes = await asUser(`/rest/api/3/project/${encKey}/features`, { method: 'GET' });
  if (featRes.status >= 200 && featRes.status < 300) {
    const body = (await safeJson(featRes)) as { features?: RawFeature[] } | null;
    const features = Array.isArray(body?.features) ? body.features : [];
    const releasesFeature = features.find(
      (f) =>
        (typeof f?.feature === 'string' && f.feature.toLowerCase().includes('release')) ||
        (typeof f?.localisedName === 'string' && f.localisedName.toLowerCase().includes('release')),
    );
    if (releasesFeature?.state === 'DISABLED') {
      return {
        id: 'releases_field',
        label: 'Releases feature and Fix versions field available',
        status: 'fail',
        fix: RELEASES_FIX_TEXT,
      };
    }
  }

  // 1b. Check project versions endpoint
  const verRes = await asUser(`/rest/api/3/project/${encKey}/versions`, { method: 'GET' });
  if (verRes.status < 200 || verRes.status >= 300) {
    return {
      id: 'releases_field',
      label: 'Releases feature and Fix versions field available',
      status: 'fail',
      fix: RELEASES_FIX_TEXT,
    };
  }

  // 1c. Check project-scoped createmeta fields when issueTypeId is known, else fallback to global fields
  if (usableIssueTypeId) {
    const metaRes = await asUser(
      `/rest/api/3/issue/createmeta/${encKey}/issuetypes/${encodeURIComponent(usableIssueTypeId)}`,
      { method: 'GET' },
    );
    if (metaRes.status >= 200 && metaRes.status < 300) {
      const meta = (await safeJson(metaRes)) as {
        fields?: Array<{ fieldId?: string; key?: string }>;
        results?: Array<{ fieldId?: string; key?: string }>;
      } | null;
      const list = Array.isArray(meta?.fields)
        ? meta.fields
        : Array.isArray(meta?.results)
          ? meta.results
          : [];
      if (
        list.length > 0 &&
        !list.some((f) => f?.fieldId === 'fixVersions' || f?.key === 'fixVersions')
      ) {
        return {
          id: 'releases_field',
          label: 'Releases feature and Fix versions field available',
          status: 'fail',
          fix: RELEASES_FIX_TEXT,
        };
      }
      return {
        id: 'releases_field',
        label: 'Releases feature and Fix versions field available',
        status: 'pass',
        fix: 'Releases and Fix versions field are ready.',
      };
    }
  }

  const fieldRes = await asUser('/rest/api/3/field', { method: 'GET' });
  if (fieldRes.status >= 200 && fieldRes.status < 300) {
    const fields = await safeJson(fieldRes);
    if (
      Array.isArray(fields) &&
      !fields.some((f) => f && typeof f === 'object' && (f as { id?: string }).id === 'fixVersions')
    ) {
      return {
        id: 'releases_field',
        label: 'Releases feature and Fix versions field available',
        status: 'fail',
        fix: RELEASES_FIX_TEXT,
      };
    }
  }

  return {
    id: 'releases_field',
    label: 'Releases feature and Fix versions field available',
    status: 'pass',
    fix: 'Releases and Fix versions field are ready.',
  };
}

/**
 * Runs read-only setup diagnostics for the current Jira project before demo seeding.
 */
export async function checkProjectSetup(
  requesters: SeedRequesters,
  input: { projectKey: string },
): Promise<SetupCheckResult> {
  const projectCheck = validateProjectKey(input.projectKey);
  if (!projectCheck.ok) {
    return guardSetupOutput({
      projectKey: '',
      readyToSeed: false,
      checks: [
        {
          id: 'releases_field',
          label: 'Releases feature and Fix versions field available',
          status: 'fail',
          fix: projectCheck.error.message,
        },
        {
          id: 'workflow_statuses',
          label: 'Required statuses (To Do, In Review, Approved, Done)',
          status: 'fail',
          fix: APPROVED_STATUS_FIX_TEXT,
        },
        {
          id: 'issue_type',
          label: 'Usable standard issue type available',
          status: 'fail',
          fix: 'Open a valid Jira project before checking issue types.',
        },
        {
          id: 'app_create_permission',
          label: 'App user can create issues (Strategy A)',
          status: 'fail',
          fix: 'Invalid project key; will use fallback strategy B or C if needed.',
        },
      ],
    });
  }

  const projectKey = projectCheck.value;
  const encKey = encodeURIComponent(projectKey);

  try {
    // Check 2 & 3 base data: project statuses and issue types
    const statusesRes = await requesters.asUser(`/rest/api/3/project/${encKey}/statuses`, {
      method: 'GET',
    });
    let usableIssueTypeId: string | null = null;
    let missingStatuses: string[] = ['To Do', 'In Review', 'Approved', 'Done'];
    let statusCheckFailedHttp = false;

    if (statusesRes.status >= 200 && statusesRes.status < 300) {
      const data = await safeJson(statusesRes);
      if (Array.isArray(data)) {
        const inspected = inspectStatuses(data as RawProjectStatusEntry[]);
        usableIssueTypeId = inspected.usableIssueTypeId;
        missingStatuses = inspected.missingStatuses;
      }
    } else {
      statusCheckFailedHttp = true;
    }

    const check1 = await checkReleasesAvailable(requesters.asUser, projectKey, usableIssueTypeId);

    const check2: SetupCheckItem = statusCheckFailedHttp
      ? {
          id: 'workflow_statuses',
          label: 'Required statuses (To Do, In Review, Approved, Done)',
          status: 'fail',
          fix: `Unable to read project statuses (HTTP ${statusesRes.status}); check Browse Projects permission.`,
        }
      : missingStatuses.length === 0
        ? {
            id: 'workflow_statuses',
            label: 'Required statuses (To Do, In Review, Approved, Done)',
            status: 'pass',
            fix: 'All required workflow statuses are present.',
          }
        : {
            id: 'workflow_statuses',
            label: 'Required statuses (To Do, In Review, Approved, Done)',
            status: 'fail',
            fix: missingStatuses.includes('Approved')
              ? APPROVED_STATUS_FIX_TEXT
              : `Add the missing board columns: ${missingStatuses.join(', ')}`,
          };

    const check3: SetupCheckItem = usableIssueTypeId
      ? {
          id: 'issue_type',
          label: 'Usable standard issue type available',
          status: 'pass',
          fix: 'At least one non-subtask issue type is available.',
        }
      : {
          id: 'issue_type',
          label: 'Usable standard issue type available',
          status: 'fail',
          fix: 'Enable at least one standard (non-subtask) issue type in Project settings > Issue types.',
        };

    // Check 4: strictly read-only permissions & role inference (informational only)
    const [permRes, roleRes] = await Promise.all([
      requesters.asApp(
        `/rest/api/3/mypermissions?projectKey=${encKey}&permissions=CREATE_ISSUES`,
        { method: 'GET' },
      ),
      requesters.asUser(`/rest/api/3/project/${encKey}/role`, { method: 'GET' }),
    ]);

    let appCanCreate = false;
    if (permRes.status >= 200 && permRes.status < 300) {
      const permBody = (await safeJson(permRes)) as {
        permissions?: { CREATE_ISSUES?: { havePermission?: boolean } };
      } | null;
      appCanCreate = permBody?.permissions?.CREATE_ISSUES?.havePermission === true;
    }

    let hasAddonsRole = false;
    if (roleRes.status >= 200 && roleRes.status < 300) {
      const roleBody = await safeJson(roleRes);
      if (roleBody && typeof roleBody === 'object') {
        hasAddonsRole = 'atlassian-addons-project-access' in roleBody;
      }
    }

    const check4: SetupCheckItem = appCanCreate
      ? {
          id: 'app_create_permission',
          label: 'App user can create issues (Strategy A)',
          status: 'pass',
          fix: 'App user has CREATE_ISSUES permission (Strategy A ready).',
        }
      : {
          id: 'app_create_permission',
          label: 'App user can create issues (Strategy A)',
          status: 'fail',
          fix: hasAddonsRole
            ? 'App role exists in project, but CREATE_ISSUES is not granted; seeder will try strategy A, then fall back to B or C.'
            : 'App user lacks confirmed CREATE_ISSUES permission; seeder will try strategy A, then fall back to B or C.',
        };

    const readyToSeed = check1.status === 'pass' && check2.status === 'pass';
    return guardSetupOutput({
      projectKey,
      readyToSeed,
      checks: [check1, check2, check3, check4],
    });
  } catch {
    return guardSetupOutput({
      projectKey,
      readyToSeed: false,
      checks: [
        {
          id: 'releases_field',
          label: 'Releases feature and Fix versions field available',
          status: 'fail',
          fix: 'Setup check failed unexpectedly; re-run check.',
        },
        {
          id: 'workflow_statuses',
          label: 'Required statuses (To Do, In Review, Approved, Done)',
          status: 'fail',
          fix: APPROVED_STATUS_FIX_TEXT,
        },
        {
          id: 'issue_type',
          label: 'Usable standard issue type available',
          status: 'fail',
          fix: 'Re-run setup check after verifying Jira permissions.',
        },
        {
          id: 'app_create_permission',
          label: 'App user can create issues (Strategy A)',
          status: 'fail',
          fix: 'Could not check app permissions; will use fallback strategy B or C if needed.',
        },
      ],
    });
  }
}

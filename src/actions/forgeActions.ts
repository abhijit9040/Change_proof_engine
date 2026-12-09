import { createForgeJiraRequester } from '../adapters/forgeJira';
import {
  extractSiteUrlFromContext,
  resolveServerBaseUrl,
} from '../seed/dashboardResolvers';
import {
  handleCheckRelease,
  handleExplainGap,
  handleGenerateEvidencePack,
  handleListReleases,
  normalizeActionInput,
  type CheckReleaseOutput,
  type ExplainGapOutput,
  type GenerateEvidencePackOutput,
  type ListReleasesOutput,
} from './handlers';

/**
 * Forge Rovo action handler: lists Fix Versions in a Jira project.
 */
export async function listReleases(payload: unknown): Promise<ListReleasesOutput> {
  try {
    const inputs = normalizeActionInput(payload);
    return await handleListReleases(createForgeJiraRequester(), {
      projectKey: inputs.projectKey,
    });
  } catch {
    return { ok: false, error: { code: 'unexpected_error', message: 'Failed to list releases' } };
  }
}

/**
 * Forge Rovo action handler: checks ChangeProof controls for a release Fix Version.
 */
export async function checkRelease(payload: unknown): Promise<CheckReleaseOutput> {
  try {
    const inputs = normalizeActionInput(payload);
    return await handleCheckRelease(createForgeJiraRequester(), {
      projectKey: inputs.projectKey,
      versionName: inputs.versionName,
    });
  } catch {
    return { ok: false, error: { code: 'unexpected_error', message: 'Failed to check release' } };
  }
}

/**
 * Forge Rovo action handler: explains failing, unknown, or na controls with fixed remediations.
 */
export async function explainGap(payload: unknown): Promise<ExplainGapOutput> {
  try {
    const inputs = normalizeActionInput(payload);
    return await handleExplainGap(createForgeJiraRequester(), {
      projectKey: inputs.projectKey,
      versionName: inputs.versionName,
      issueKey: inputs.issueKey,
    });
  } catch {
    return {
      ok: false,
      error: { code: 'unexpected_error', message: 'Failed to explain release gaps' },
    };
  }
}

/**
 * Forge Rovo action handler: generates a release evidence pack in Markdown and JSON.
 */
export async function generateEvidencePack(
  payload: unknown,
): Promise<GenerateEvidencePackOutput> {
  try {
    const inputs = normalizeActionInput(payload);
    const requester = createForgeJiraRequester();
    const baseUrl =
      extractSiteUrlFromContext(payload) ?? (await resolveServerBaseUrl(requester));
    return await handleGenerateEvidencePack(
      requester,
      {
        projectKey: inputs.projectKey,
        versionName: inputs.versionName,
      },
      { baseUrl },
    );
  } catch {
    return {
      ok: false,
      error: { code: 'unexpected_error', message: 'Failed to generate evidence pack' },
    };
  }
}

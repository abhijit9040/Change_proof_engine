import Resolver from '@forge/resolver';
import type {
  CheckReleaseOutput,
  ExplainGapOutput,
  GenerateEvidencePackOutput,
  ListReleasesOutput,
} from '../actions/handlers';
import {
  createForgeAppSeedRequester,
  createForgeJiraRequester,
  createForgeUserSeedRequester,
} from '../adapters/forgeJira';
import {
  dashboardCheckRelease,
  dashboardExplainGap,
  dashboardGenerateEvidencePack,
  dashboardListReleases,
  extractProjectKeyFromContext,
} from './dashboardResolvers';
import { seedVersionForProject, type SeedVersionResult } from './run';
import { checkProjectSetup, type SetupCheckResult } from './setupCheck';

const resolver = new Resolver();

resolver.define<Record<string, never>, ListReleasesOutput>(
  'listReleases',
  async ({ context }) => dashboardListReleases(createForgeJiraRequester(), context),
);

resolver.define<{ versionName?: unknown }, CheckReleaseOutput>(
  'checkRelease',
  async ({ payload, context }) =>
    dashboardCheckRelease(createForgeJiraRequester(), context, payload),
);

resolver.define<{ versionName?: unknown; issueKey?: unknown }, ExplainGapOutput>(
  'explainGap',
  async ({ payload, context }) =>
    dashboardExplainGap(createForgeJiraRequester(), context, payload),
);

resolver.define<{ versionName?: unknown }, GenerateEvidencePackOutput>(
  'generateEvidencePack',
  async ({ payload, context }) =>
    dashboardGenerateEvidencePack(createForgeJiraRequester(), context, payload),
);

resolver.define<Record<string, never>, SetupCheckResult>(
  'checkSetup',
  async ({ context }) => {
    const projectKey = extractProjectKeyFromContext(context);
    return checkProjectSetup(
      {
        asUser: createForgeUserSeedRequester(),
        asApp: createForgeAppSeedRequester(),
      },
      { projectKey },
    );
  },
);

resolver.define<{ versionName?: unknown }, SeedVersionResult>(
  'seedVersion',
  async ({ payload, context }) => {
    const versionName =
      typeof payload?.versionName === 'string' ? payload.versionName : '';
    try {
      const projectKey = extractProjectKeyFromContext(context);
      if (!projectKey) {
        return {
          version: versionName || 'unknown',
          status: 'failed',
          issuesCreated: 0,
          strategy: 'none',
          notes: ['Project key missing from Forge page context'],
        };
      }
      const today = new Date().toISOString().slice(0, 10);
      return await seedVersionForProject(
        {
          asUser: createForgeUserSeedRequester(),
          asApp: createForgeAppSeedRequester(),
        },
        {
          projectKey,
          versionName,
          today,
        },
      );
    } catch {
      return {
        version: versionName || 'unknown',
        status: 'failed',
        issuesCreated: 0,
        strategy: 'none',
        notes: ['Unexpected resolver error while seeding demo data'],
      };
    }
  },
);

export const seedResolver = resolver.getDefinitions();

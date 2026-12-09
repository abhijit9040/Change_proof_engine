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
  buildResolverTimingLog,
  dashboardCheckRelease,
  dashboardExplainGap,
  dashboardGenerateEvidencePack,
  dashboardListReleases,
  extractProjectKeyFromContext,
} from './dashboardResolvers';
import { seedVersionForProject, type SeedVersionResult } from './run';
import { checkProjectSetup, type SetupCheckResult } from './setupCheck';

async function withTiming<T>(
  fn: string,
  task: () => Promise<T>,
  summarize: (result: T) => { issueCount: number; truncated: boolean },
): Promise<T> {
  const startMs = Date.now();
  const result = await task();
  const durationMs = Math.max(0, Date.now() - startMs);
  const { issueCount, truncated } = summarize(result);
  console.log(buildResolverTimingLog({ fn, durationMs, issueCount, truncated }));
  return result;
}

const resolver = new Resolver();

resolver.define<Record<string, never>, ListReleasesOutput>(
  'listReleases',
  async ({ context }) =>
    withTiming(
      'listReleases',
      () => dashboardListReleases(createForgeJiraRequester(), context),
      (res) => ({
        issueCount: res.ok ? res.releases.length : 0,
        truncated: false,
      }),
    ),
);

resolver.define<{ versionName?: unknown }, CheckReleaseOutput>(
  'checkRelease',
  async ({ payload, context }) =>
    withTiming(
      'checkRelease',
      () => dashboardCheckRelease(createForgeJiraRequester(), context, payload),
      (res) => ({
        issueCount: res.ok ? Object.keys(res.changes).length : 0,
        truncated: res.ok ? res.truncated : false,
      }),
    ),
);

resolver.define<{ versionName?: unknown; issueKey?: unknown }, ExplainGapOutput>(
  'explainGap',
  async ({ payload, context }) =>
    withTiming(
      'explainGap',
      () => dashboardExplainGap(createForgeJiraRequester(), context, payload),
      (res) => ({
        issueCount: res.ok ? new Set(res.gaps.map((g) => g.changeKey)).size : 0,
        truncated: res.ok ? res.truncated : false,
      }),
    ),
);

resolver.define<{ versionName?: unknown }, GenerateEvidencePackOutput>(
  'generateEvidencePack',
  async ({ payload, context }) =>
    withTiming(
      'generateEvidencePack',
      () => dashboardGenerateEvidencePack(createForgeJiraRequester(), context, payload),
      (res) => ({
        issueCount: res.ok ? new Set(res.json.findings.map((f) => f.changeKey)).size : 0,
        truncated: res.ok
          ? res.json.notes.some((n) => /truncated/i.test(n))
          : false,
      }),
    ),
);

resolver.define<Record<string, never>, SetupCheckResult>(
  'checkSetup',
  async ({ context }) =>
    withTiming(
      'checkSetup',
      () => {
        const projectKey = extractProjectKeyFromContext(context);
        return checkProjectSetup(
          {
            asUser: createForgeUserSeedRequester(),
            asApp: createForgeAppSeedRequester(),
          },
          { projectKey },
        );
      },
      (res) => ({
        issueCount: res.checks.length,
        truncated: false,
      }),
    ),
);

resolver.define<{ versionName?: unknown }, SeedVersionResult>(
  'seedVersion',
  async ({ payload, context }) =>
    withTiming(
      'seedVersion',
      async () => {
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
      (res) => ({
        issueCount: res.issuesCreated,
        truncated: false,
      }),
    ),
);

export const seedResolver = resolver.getDefinitions();

import Resolver from '@forge/resolver';
import {
  createForgeAppSeedRequester,
  createForgeUserSeedRequester,
} from '../adapters/forgeJira';
import { seedVersionForProject, type SeedVersionResult } from './run';
import { checkProjectSetup, type SetupCheckResult } from './setupCheck';

function extractProjectKeyFromContext(context: unknown): string {
  if (!context || typeof context !== 'object') return '';
  const ext = (context as Record<string, unknown>).extension;
  if (!ext || typeof ext !== 'object') return '';
  const project = (ext as Record<string, unknown>).project;
  if (!project || typeof project !== 'object') return '';
  const key = (project as Record<string, unknown>).key;
  return typeof key === 'string' ? key : '';
}

const resolver = new Resolver();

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

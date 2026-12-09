import api, { assumeTrustedRoute, type APIResponse } from '@forge/api';
import type { SeedJiraRequester, SeedRequestInit } from '../seed/run';
import type { JiraRequester } from './jira';

async function parseOptionalJson(response: APIResponse): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

function buildSeedRequester(
  caller: () => { requestJira: (route: ReturnType<typeof assumeTrustedRoute>, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<APIResponse> },
): SeedJiraRequester {
  return async (path: string, init?: SeedRequestInit) => {
    const method = init?.method ?? 'GET';
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (init?.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    const response = await caller().requestJira(assumeTrustedRoute(path), {
      method,
      headers,
      ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    return {
      status: response.status,
      headers: response.headers,
      json: () => parseOptionalJson(response),
    };
  };
}

/**
 * Builds a read-only JiraRequester backed by Forge's api.asUser().requestJira(...)
 * for the signed-in user.
 */
export function createForgeJiraRequester(): JiraRequester {
  return async (path: string) => {
    const response = await api.asUser().requestJira(assumeTrustedRoute(path), {
      headers: { Accept: 'application/json' },
    });
    return {
      status: response.status,
      headers: response.headers,
      json: () => response.json(),
    };
  };
}

/**
 * Builds a read/write SeedJiraRequester executing as the signed-in user.
 */
export function createForgeUserSeedRequester(): SeedJiraRequester {
  return buildSeedRequester(() => api.asUser());
}

/**
 * Builds a read/write SeedJiraRequester executing as the Forge app user.
 */
export function createForgeAppSeedRequester(): SeedJiraRequester {
  return buildSeedRequester(() => api.asApp());
}

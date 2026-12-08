import api, { assumeTrustedRoute } from '@forge/api';
import type { JiraRequester } from './jira';

/**
 * Builds a JiraRequester backed by Forge's api.asUser().requestJira(...)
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

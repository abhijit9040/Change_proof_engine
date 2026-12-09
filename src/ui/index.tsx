import { invoke } from '@forge/bridge';
import ForgeReconciler, {
  Button,
  ButtonGroup,
  Heading,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  useProductContext,
} from '@forge/react';
import React, { useCallback, useEffect, useState } from 'react';
import { SEED_VERSION_NAMES } from '../seed/plan';
import type { SeedVersionResult } from '../seed/run';
import type { SetupCheckResult } from '../seed/setupCheck';

type ResultEntry = SeedVersionResult;

function unwrapResolverBody<T>(raw: unknown): T | null {
  if (!raw || typeof raw !== 'object') return null;
  if ('body' in raw && (raw as { body?: unknown }).body && typeof (raw as { body?: unknown }).body === 'object') {
    return (raw as { body: T }).body;
  }
  return raw as T;
}

function unwrapSeedResult(raw: unknown, versionName: string): SeedVersionResult {
  const candidate = unwrapResolverBody<SeedVersionResult>(raw);
  if (candidate && 'status' in candidate && 'version' in candidate) {
    return candidate;
  }
  return {
    version: versionName,
    status: 'failed',
    issuesCreated: 0,
    strategy: 'none',
    notes: ['Unexpected response shape from resolver'],
  };
}

const App = () => {
  const context = useProductContext();
  const projectKey =
    typeof context?.extension?.project?.key === 'string'
      ? context.extension.project.key
      : '';

  const [checkingSetup, setCheckingSetup] = useState(false);
  const [setupResult, setSetupResult] = useState<SetupCheckResult | null>(null);
  const [setupError, setSetupError] = useState<string | null>(null);

  const [confirming, setConfirming] = useState(false);
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<ResultEntry[]>([]);

  const runSetupChecks = useCallback(async () => {
    if (!projectKey) return;
    setCheckingSetup(true);
    setSetupError(null);
    try {
      const raw = await invoke<SetupCheckResult>('checkSetup', {});
      const parsed = unwrapResolverBody<SetupCheckResult>(raw);
      if (parsed && Array.isArray(parsed.checks)) {
        setSetupResult(parsed);
      } else {
        setSetupError('Unexpected response shape from setup check');
      }
    } catch (err) {
      setSetupError(err instanceof Error ? err.message : 'Setup check failed');
    } finally {
      setCheckingSetup(false);
    }
  }, [projectKey]);

  useEffect(() => {
    if (projectKey) {
      void runSetupChecks();
    }
  }, [projectKey, runSetupChecks]);

  const handleConfirmSeed = async () => {
    setConfirming(false);
    setRunning(true);
    setResults([]);

    for (const versionName of SEED_VERSION_NAMES) {
      try {
        const raw = await invoke<SeedVersionResult>('seedVersion', { versionName });
        setResults((prev) => [...prev, unwrapSeedResult(raw, versionName)]);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Resolver invocation failed';
        setResults((prev) => [
          ...prev,
          {
            version: versionName,
            status: 'failed',
            issuesCreated: 0,
            strategy: 'none',
            notes: [msg],
          },
        ]);
      }
    }

    setRunning(false);
  };

  const setupReadyToSeed = setupResult?.readyToSeed === true;

  return (
    <Stack space="space.300">
      <Stack space="space.150">
        <Heading as="h2">Setup Check</Heading>
        <Text>
          Read-only checks verify that {projectKey || 'this project'} has Releases, required board
          statuses, an issue type, and issue-creation permissions before seeding demo data.
        </Text>
        <ButtonGroup>
          <Button appearance="subtle" isDisabled={checkingSetup || !projectKey} onClick={runSetupChecks}>
            Re-check setup
          </Button>
        </ButtonGroup>
        {checkingSetup ? <Spinner size="medium" /> : null}
        {setupError ? (
          <SectionMessage appearance="error" title="Setup check failed">
            <Text>{setupError}</Text>
          </SectionMessage>
        ) : null}
        {setupResult ? (
          <Stack space="space.100">
            {setupResult.checks.map((item) => (
              <SectionMessage
                key={item.id}
                appearance={item.status === 'pass' ? 'success' : 'warning'}
                title={`${item.label}: ${item.status}`}
              >
                <Text>{item.fix}</Text>
              </SectionMessage>
            ))}
          </Stack>
        ) : null}
      </Stack>

      <Stack space="space.200">
        <Heading as="h1">ChangeProof Demo Seeder</Heading>
        <Text>
          Creates four sample Fix Versions (demo-clean-1.0, demo-violations-1.1, demo-late-1.2,
          and demo-sameday-1.3) with issues labeled changeproof-demo in this project without editing
          or deleting existing issues.
        </Text>
        {projectKey ? <Text>Target project: {projectKey}</Text> : null}

        {!confirming ? (
          <ButtonGroup>
            <Button
              appearance="primary"
              isDisabled={running || checkingSetup || !projectKey || !setupReadyToSeed}
              onClick={() => setConfirming(true)}
            >
              Seed demo data
            </Button>
          </ButtonGroup>
        ) : (
          <SectionMessage
            appearance="warning"
            title="Confirm creating demo Fix Versions and sample issues"
          >
            <Stack space="space.100">
              <Text>
                This will create up to 4 Fix Versions and demo issues in {projectKey || 'this project'}.
                Existing versions with matching names are skipped safely.
              </Text>
              <ButtonGroup>
                <Button appearance="primary" onClick={handleConfirmSeed}>
                  Confirm seed
                </Button>
                <Button appearance="subtle" onClick={() => setConfirming(false)}>
                  Cancel
                </Button>
              </ButtonGroup>
            </Stack>
          </SectionMessage>
        )}

        {running ? <Spinner size="medium" /> : null}

        {results.length > 0 ? (
          <Stack space="space.100">
            {results.map((r) => (
              <SectionMessage
                key={r.version}
                appearance={
                  r.status === 'failed'
                    ? 'error'
                    : r.status === 'partial'
                      ? 'warning'
                      : 'information'
                }
                title={`${r.version}: ${r.status} (issues created: ${r.issuesCreated}, strategy: ${r.strategy})`}
              >
                {r.notes.length > 0 ? (
                  <Text>{r.notes.join(' | ')}</Text>
                ) : (
                  <Text>Completed without warnings.</Text>
                )}
              </SectionMessage>
            ))}
          </Stack>
        ) : null}
      </Stack>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

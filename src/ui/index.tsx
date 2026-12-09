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
import React, { useState } from 'react';
import { SEED_VERSION_NAMES } from '../seed/plan';
import type { SeedVersionResult } from '../seed/run';

type ResultEntry = SeedVersionResult;

function unwrapSeedResult(raw: unknown, versionName: string): SeedVersionResult {
  const candidate =
    raw && typeof raw === 'object' && 'body' in raw
      ? (raw as { body?: unknown }).body
      : raw;
  if (candidate && typeof candidate === 'object' && 'status' in candidate && 'version' in candidate) {
    return candidate as SeedVersionResult;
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

  const [confirming, setConfirming] = useState(false);
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<ResultEntry[]>([]);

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

  return (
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
            isDisabled={running || !projectKey}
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
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

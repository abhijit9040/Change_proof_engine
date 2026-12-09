import { invoke } from '@forge/bridge';
import ForgeReconciler, {
  Button,
  ButtonGroup,
  CodeBlock,
  DynamicTable,
  Heading,
  Link,
  Lozenge,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  Textfield,
  useProductContext,
} from '@forge/react';
import React, { useCallback, useEffect, useState } from 'react';
import type {
  CheckReleaseOutput,
  ExplainGapOutput,
  GenerateEvidencePackOutput,
  ListReleasesOutput,
  ReleaseSummaryItem,
} from '../actions/handlers';
import { SEED_VERSION_NAMES } from '../seed/plan';
import type { SeedVersionResult } from '../seed/run';
import type { SetupCheckResult } from '../seed/setupCheck';
import {
  APP_BUILD,
  buildChangesTableRows,
  buildGapsViewList,
  buildNotApplicableLine,
  buildReadinessBannerModel,
  isSeedConfirmationValid,
  resolveReleaseViewPhase,
  truncateVersionDisplay,
} from './viewModel';

function unwrapResolverBody<T>(raw: unknown): T | null {
  if (!raw || typeof raw !== 'object') return null;
  if (
    'body' in raw &&
    (raw as { body?: unknown }).body &&
    typeof (raw as { body?: unknown }).body === 'object'
  ) {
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

  // Releases tab state (default)
  const [releases, setReleases] = useState<ReleaseSummaryItem[]>([]);
  const [selectedVersion, setSelectedVersion] = useState<string>('');
  const [loadingReleases, setLoadingReleases] = useState(false);
  const [releasesError, setReleasesError] = useState<string | null>(null);

  const [loadingEvaluation, setLoadingEvaluation] = useState(false);
  const [checkData, setCheckData] = useState<Extract<CheckReleaseOutput, { ok: true }> | null>(
    null,
  );
  const [gapData, setGapData] = useState<Extract<ExplainGapOutput, { ok: true }> | null>(null);
  const [packData, setPackData] = useState<Extract<
    GenerateEvidencePackOutput,
    { ok: true }
  > | null>(null);
  const [evalError, setEvalError] = useState<string | null>(null);

  // Setup check tab state
  const [checkingSetup, setCheckingSetup] = useState(false);
  const [setupResult, setSetupResult] = useState<SetupCheckResult | null>(null);
  const [setupError, setSetupError] = useState<string | null>(null);

  // Demo data tab state
  const [typedProjectKey, setTypedProjectKey] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [runningSeed, setRunningSeed] = useState(false);
  const [seedResults, setSeedResults] = useState<SeedVersionResult[]>([]);

  const loadReleases = useCallback(async () => {
    if (!projectKey) return;
    setLoadingReleases(true);
    setReleasesError(null);
    try {
      const raw = await invoke<ListReleasesOutput>('listReleases', {});
      const parsed = unwrapResolverBody<ListReleasesOutput>(raw);
      if (!parsed) {
        setReleasesError('unexpected_response: Unexpected response from listReleases');
      } else if (!parsed.ok) {
        setReleasesError(`${parsed.error.code}: ${parsed.error.message}`);
      } else {
        setReleases(parsed.releases);
        setSelectedVersion((prev) =>
          prev && parsed.releases.some((r) => r.versionName === prev) ? prev : '',
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to list releases';
      setReleasesError(`resolver_error: ${msg}`);
    } finally {
      setLoadingReleases(false);
    }
  }, [projectKey]);

  const loadReleaseEvaluation = useCallback(async (versionName: string) => {
    if (!projectKey || !versionName) {
      setCheckData(null);
      setGapData(null);
      setPackData(null);
      return;
    }
    setLoadingEvaluation(true);
    setEvalError(null);
    try {
      const [rawCheck, rawGap, rawPack] = await Promise.all([
        invoke<CheckReleaseOutput>('checkRelease', { versionName }),
        invoke<ExplainGapOutput>('explainGap', { versionName }),
        invoke<GenerateEvidencePackOutput>('generateEvidencePack', { versionName }),
      ]);
      const parsedCheck = unwrapResolverBody<CheckReleaseOutput>(rawCheck);
      const parsedGap = unwrapResolverBody<ExplainGapOutput>(rawGap);
      const parsedPack = unwrapResolverBody<GenerateEvidencePackOutput>(rawPack);

      if (!parsedCheck || !parsedCheck.ok) {
        setCheckData(null);
        setGapData(null);
        setPackData(null);
        setEvalError(
          parsedCheck
            ? `${parsedCheck.error.code}: ${parsedCheck.error.message}`
            : 'resolver_error: Failed to check release',
        );
      } else {
        setCheckData(parsedCheck);
        setGapData(parsedGap && parsedGap.ok ? parsedGap : null);
        setPackData(parsedPack && parsedPack.ok ? parsedPack : null);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to evaluate release';
      setCheckData(null);
      setGapData(null);
      setPackData(null);
      setEvalError(`resolver_error: ${msg}`);
    } finally {
      setLoadingEvaluation(false);
    }
  }, [projectKey]);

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
        setSetupError('resolver_error: Unexpected response shape from setup check');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Setup check failed';
      setSetupError(`resolver_error: ${msg}`);
    } finally {
      setCheckingSetup(false);
    }
  }, [projectKey]);

  useEffect(() => {
    if (projectKey) {
      void loadReleases();
      void runSetupChecks();
    }
  }, [projectKey, loadReleases, runSetupChecks]);

  useEffect(() => {
    if (selectedVersion) {
      void loadReleaseEvaluation(selectedVersion);
    } else {
      setCheckData(null);
      setGapData(null);
      setPackData(null);
      setEvalError(null);
    }
  }, [selectedVersion, loadReleaseEvaluation]);

  const handleConfirmSeed = async () => {
    setConfirming(false);
    setRunningSeed(true);
    setSeedResults([]);

    for (const versionName of SEED_VERSION_NAMES) {
      try {
        const raw = await invoke<SeedVersionResult>('seedVersion', { versionName });
        setSeedResults((prev) => [...prev, unwrapSeedResult(raw, versionName)]);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Resolver invocation failed';
        setSeedResults((prev) => [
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

    setRunningSeed(false);
    await loadReleases();
  };

  const versionOptions = releases.map((r) => ({
    label: truncateVersionDisplay(r.versionName),
    value: r.versionName,
  }));
  const selectedOption =
    versionOptions.find((o) => o.value === selectedVersion) ?? null;

  const banner = checkData ? buildReadinessBannerModel(checkData) : null;
  const tableRows = checkData
    ? buildChangesTableRows(checkData.changes, checkData.issueStatuses)
    : [];
  const gapItems = gapData ? buildGapsViewList(gapData.gaps) : [];
  const naLine = checkData ? buildNotApplicableLine(checkData.counts) : null;

  const viewPhase = resolveReleaseViewPhase({
    loadingReleases,
    loadingEvaluation,
    releasesError,
    evalError,
    selectedVersion,
    changeCount: tableRows.length,
  });

  const dynamicHead = {
    cells: [
      { key: 'change', content: 'Change' },
      { key: 'status', content: 'Status' },
      { key: 'APPROVAL', content: 'APPROVAL' },
      { key: 'REVIEWER', content: 'REVIEWER' },
      { key: 'TESTS', content: 'TESTS' },
      { key: 'ORDER', content: 'ORDER' },
    ],
  };

  const dynamicRows = tableRows.map((row) => ({
    key: row.issueKey,
    cells: [
      {
        key: 'change',
        content: <Link href={row.issueHref}>{row.issueKey}</Link>,
      },
      {
        key: 'status',
        content: <Text>{row.currentStatus}</Text>,
      },
      {
        key: 'APPROVAL',
        content: (
          <Lozenge appearance={row.cells.APPROVAL.appearance}>{row.cells.APPROVAL.status}</Lozenge>
        ),
      },
      {
        key: 'REVIEWER',
        content: (
          <Lozenge appearance={row.cells.REVIEWER.appearance}>{row.cells.REVIEWER.status}</Lozenge>
        ),
      },
      {
        key: 'TESTS',
        content: (
          <Lozenge appearance={row.cells.TESTS.appearance}>{row.cells.TESTS.status}</Lozenge>
        ),
      },
      {
        key: 'ORDER',
        content: (
          <Lozenge appearance={row.cells.ORDER.appearance}>{row.cells.ORDER.status}</Lozenge>
        ),
      },
    ],
  }));

  const setupReadyToSeed = setupResult?.readyToSeed === true;
  const confirmKeyMatches = isSeedConfirmationValid(typedProjectKey, projectKey);
  const canClickSeed =
    !runningSeed && !checkingSetup && Boolean(projectKey) && setupReadyToSeed && confirmKeyMatches;

  return (
    <Stack space="space.300">
      <Tabs id="changeproof-tabs">
        <TabList>
          <Tab>Releases</Tab>
          <Tab>Setup check</Tab>
          <Tab>Demo data</Tab>
        </TabList>

        <TabPanel>
          <Stack space="space.200">
            <Stack space="space.100">
              <Text>Select a Fix Version in {projectKey || 'this project'} to evaluate release controls.</Text>
              <Select
                inputId="release-version-select"
                options={versionOptions}
                value={selectedOption}
                placeholder={loadingReleases ? 'Loading Fix Versions...' : 'Select a release'}
                isDisabled={loadingReleases || versionOptions.length === 0}
                onChange={(opt) => {
                  if (opt && typeof opt === 'object' && 'value' in opt && typeof opt.value === 'string') {
                    setSelectedVersion(opt.value);
                  }
                }}
              />
              <ButtonGroup>
                <Button appearance="subtle" isDisabled={loadingReleases || !projectKey} onClick={loadReleases}>
                  Refresh releases
                </Button>
              </ButtonGroup>
            </Stack>

            {viewPhase.kind === 'loading' ? (
              <Spinner label="Loading release" size="medium" />
            ) : null}

            {viewPhase.kind === 'error' ? (
              <SectionMessage appearance="error" title="Release check error">
                <Text>{viewPhase.message}</Text>
              </SectionMessage>
            ) : null}

            {viewPhase.kind === 'initial' ? (
              <SectionMessage appearance="information" title={viewPhase.message}>
                <Text>
                  Choose a Fix Version from the dropdown above to inspect compliance controls, gaps, and
                  the Markdown evidence pack.
                </Text>
              </SectionMessage>
            ) : null}

            {viewPhase.kind === 'empty' ? (
              <SectionMessage appearance="information" title={viewPhase.message}>
                <Text>
                  Attach one or more issues to this Fix Version in Jira (or run the Demo data seeder),
                  then click Refresh releases.
                </Text>
              </SectionMessage>
            ) : null}

            {viewPhase.kind === 'ready' && banner && checkData ? (
              <Stack space="space.200">
                <SectionMessage appearance={banner.appearance} title={banner.title}>
                  <Stack space="space.050">
                    <Text>{banner.statusLine}</Text>
                    <Text>{banner.countsText}</Text>
                    {banner.truncated ? (
                      <Text>Release truncated at 50 issues; full evaluation required before sign-off.</Text>
                    ) : null}
                    <Text>{checkData.limitations}</Text>
                  </Stack>
                </SectionMessage>

                <Heading as="h2">Changes x Controls</Heading>
                <DynamicTable head={dynamicHead} rows={dynamicRows} />
                {naLine ? <Text>{naLine}</Text> : null}

                <Heading as="h2">Gaps</Heading>
                {gapItems.length === 0 ? (
                  <SectionMessage appearance="success" title="No gaps found.">
                    <Text>All evaluated controls passed for this Fix Version.</Text>
                  </SectionMessage>
                ) : (
                  <Stack space="space.100">
                    {gapItems.map((item) => (
                      <SectionMessage
                        key={item.key}
                        appearance={item.status === 'fail' ? 'error' : 'warning'}
                        title={`${item.changeKey} — ${item.control} (${item.status})`}
                      >
                        <Stack space="space.050">
                          <Text>
                            Issue: <Link href={item.issueHref}>{item.changeKey}</Link>
                          </Text>
                          <Text>Reason: {item.reason}</Text>
                          <Text>Remediation: {item.remediation}</Text>
                        </Stack>
                      </SectionMessage>
                    ))}
                  </Stack>
                )}

                {packData ? (
                  <Stack space="space.100">
                    <Heading as="h2">Evidence Pack</Heading>
                    <Text>Select the text below to copy it.</Text>
                    <CodeBlock language="markdown" text={packData.markdown} />
                  </Stack>
                ) : null}
              </Stack>
            ) : null}
          </Stack>
        </TabPanel>

        <TabPanel>
          <Stack space="space.150">
            <Text>
              Read-only checks verify that {projectKey || 'this project'} has Releases, required board
              statuses, an issue type, and issue-creation permissions before seeding demo data.
            </Text>
            <ButtonGroup>
              <Button appearance="subtle" isDisabled={checkingSetup || !projectKey} onClick={runSetupChecks}>
                Re-check setup
              </Button>
            </ButtonGroup>
            {checkingSetup ? <Spinner label="Checking project setup" size="medium" /> : null}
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
        </TabPanel>

        <TabPanel>
          <Stack space="space.200">
            <Text>
              Creates four sample Fix Versions (demo-clean-1.0, demo-violations-1.1, demo-late-1.2,
              and demo-sameday-1.3) in {projectKey || 'this project'}. Every seeded issue is labeled
              changeproof-demo, and existing issues or versions are never edited or deleted.
            </Text>

            {!setupReadyToSeed ? (
              <SectionMessage appearance="warning" title="Setup checks 1 and 2 must pass before seeding">
                <Text>Open the Setup check tab and resolve Checks 1 and 2 to enable demo seeding.</Text>
              </SectionMessage>
            ) : null}

            <Stack space="space.050">
              <Text>Type project key ({projectKey || '...'}) to enable seeding:</Text>
              <Textfield
                name="confirm-project-key"
                placeholder={projectKey || 'Project key'}
                value={typedProjectKey}
                isDisabled={runningSeed}
                onChange={(e) => setTypedProjectKey(e?.target?.value ?? '')}
              />
            </Stack>

            {!confirming ? (
              <ButtonGroup>
                <Button
                  appearance="primary"
                  isDisabled={!canClickSeed}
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
                    This will create up to 4 Fix Versions and demo issues labeled changeproof-demo in{' '}
                    {projectKey || 'this project'}. Existing versions with matching names are skipped.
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

            {runningSeed ? <Spinner label="Seeding demo data" size="medium" /> : null}

            {seedResults.length > 0 ? (
              <Stack space="space.100">
                {seedResults.map((r) => (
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
        </TabPanel>
      </Tabs>
      <Text size="small">Build: {APP_BUILD}</Text>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

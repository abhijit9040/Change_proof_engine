import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

const MANIFEST_PATH = path.resolve(process.cwd(), 'manifest.yml');
const EXPECTED_READONLY_TOOLS = [
  'listReleases',
  'checkRelease',
  'explainGap',
  'generateEvidencePack',
];

function getBlock(source: string, headerRegex: RegExp, stopRegex: RegExp): string {
  const lines = source.split(/\r?\n/);
  const start = lines.findIndex((line) => headerRegex.test(line));
  if (start === -1) return '';
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (stopRegex.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

function extractListAfterKey(block: string, keyName: string): string[] {
  const lines = block.split(/\r?\n/);
  const idx = lines.findIndex((l) => new RegExp(`^\\s*${keyName}:\\s*$`).test(l));
  if (idx === -1) return [];
  const baseIndent = lines[idx].search(/\S/);
  const items: string[] = [];
  for (let i = idx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const indent = line.search(/\S/);
    if (indent <= baseIndent) break;
    const match = /^\s*-\s+([A-Za-z0-9_-]+)\s*$/.exec(line);
    if (match) items.push(match[1]);
  }
  return items;
}

describe('manifest.yml MCP exposure invariants', () => {
  const manifestText = fs.readFileSync(MANIFEST_PATH, 'utf8');
  const modulesActionBlock = getBlock(
    manifestText,
    /^  action:\s*$/,
    /^  [a-zA-Z0-9:_-]+:\s*$/,
  );
  const rovoMcpBlock = getBlock(
    manifestText,
    /^  rovo:mcp:\s*$/,
    /^(?:  [a-zA-Z0-9:_-]+:|[a-zA-Z0-9_-]+:)\s*$/,
  );
  const rovoAgentBlock = getBlock(
    manifestText,
    /^  rovo:agent:\s*$/,
    /^(?:  [a-zA-Z0-9:_-]+:|[a-zA-Z0-9_-]+:)\s*$/,
  );
  const appBlock = getBlock(
    manifestText,
    /^app:\s*$/,
    /^[a-zA-Z0-9_-]+:\s*$/,
  );
  const appRovoBlock = getBlock(
    appBlock,
    /^  rovo:\s*$/,
    /^  [a-zA-Z0-9_-]+:\s*$/,
  );

  it('defines exactly one rovo:mcp module with valid key and <=30-char name', () => {
    const mcpEntries = [...rovoMcpBlock.matchAll(/^\s*-\s+key:\s*(\S+)\s*$/gm)];
    assert.equal(mcpEntries.length, 1, 'Expected exactly one rovo:mcp entry');
    const nameMatch = /^\s*name:\s*"?([^"\r\n]+)"?\s*$/m.exec(rovoMcpBlock);
    assert.ok(nameMatch, 'rovo:mcp must define a name');
    assert.ok(nameMatch[1].trim().length > 0 && nameMatch[1].trim().length <= 30);
  });

  it('exposes exactly the four read-only actions as MCP tools, each defined with actionVerb GET', () => {
    const mcpTools = extractListAfterKey(rovoMcpBlock, 'tools');
    assert.deepEqual([...mcpTools].sort(), [...EXPECTED_READONLY_TOOLS].sort());
    assert.equal(mcpTools.length, 4);

    for (const toolKey of mcpTools) {
      const actionRegex = new RegExp(
        `- key:\\s*${toolKey}\\b[\\s\\S]*?(?=\\n    - key:|\\n  rovo:|\\n  function:|$)`,
      );
      const match = actionRegex.exec(modulesActionBlock);
      assert.ok(match, `Tool ${toolKey} must exist under modules.action`);
      assert.match(match[0], /^\s*actionVerb:\s*GET\s*$/m, `${toolKey} must have actionVerb GET`);
    }
  });

  it('keeps the existing rovo:agent referencing the same four read-only actions', () => {
    const agentActions = extractListAfterKey(rovoAgentBlock, 'actions');
    assert.deepEqual([...agentActions].sort(), [...EXPECTED_READONLY_TOOLS].sort());
  });

  it('never exposes seeder or any POST/write handler in actions or MCP tools', () => {
    assert.equal(/seedResolver|seed\//i.test(modulesActionBlock), false);
    assert.equal(/seedResolver|seed\//i.test(rovoMcpBlock), false);

    const actionsCode =
      fs.readFileSync(path.resolve(process.cwd(), 'src/actions/handlers.ts'), 'utf8') +
      '\n' +
      fs.readFileSync(path.resolve(process.cwd(), 'src/actions/forgeActions.ts'), 'utf8');
    assert.equal(/\b(POST|PUT|DELETE|PATCH)\b/.test(actionsCode), false);
    assert.equal(/\.\.\/seed\//.test(actionsCode), false);
  });

  it('defines app.rovo discovery metadata within documented limits and without example leaks', () => {
    assert.ok(appRovoBlock.length > 0, 'manifest app.rovo metadata must be present');
    const tagMatch = /^\s*tag:\s*"?([^"\r\n]+)"?\s*$/m.exec(appRovoBlock);
    assert.ok(tagMatch && tagMatch[1].trim().length <= 8, 'app.rovo.tag must be <= 8 chars');
    const descMatch = /^\s*description:\s*"?([^"\r\n]+)"?\s*$/m.exec(appRovoBlock);
    assert.ok(
      descMatch && descMatch[1].trim().length > 0 && descMatch[1].trim().length <= 100,
      'app.rovo.description must be 1..100 chars',
    );
    const keywords = extractListAfterKey(appRovoBlock, 'keywords');
    assert.ok(keywords.length > 0, 'app.rovo.keywords must be non-empty');
    assert.ok(keywords.join('').length <= 50, 'combined length of app.rovo.keywords must be <= 50');

    const exampleLeakRe = /\b(CPDEM|CPDEM-\d+|probe-1\.0|demo-clean|demo-violations|demo-late|demo-sameday|e\.g\.)\b/i;
    assert.equal(exampleLeakRe.test(modulesActionBlock), false);
    assert.equal(exampleLeakRe.test(rovoMcpBlock), false);
    assert.equal(exampleLeakRe.test(appRovoBlock), false);
  });

  it('uses ProofPack display names and proofpk tag while preserving all internal module keys', () => {
    const projectPageBlock = getBlock(
      manifestText,
      /^  jira:projectPage:\s*$/,
      /^(?:  [a-zA-Z0-9:_-]+:|[a-zA-Z0-9_-]+:)\s*$/,
    );

    // Module keys preserved
    assert.match(rovoAgentBlock, /^\s*-\s+key:\s*changeproof-agent\s*$/m);
    assert.match(rovoMcpBlock, /^\s*-\s+key:\s*changeproof-mcp\s*$/m);
    assert.match(projectPageBlock, /^\s*-\s+key:\s*changeproof-demo-seeder\s*$/m);

    // Display strings renamed to ProofPack + subtitle kept
    assert.match(rovoAgentBlock, /^\s*name:\s*ProofPack\s*$/m);
    assert.match(rovoAgentBlock, /You are ProofPack,/);
    assert.match(rovoAgentBlock, /for Jira release audits/);
    assert.match(rovoMcpBlock, /^\s*name:\s*ProofPack MCP\s*$/m);
    assert.match(projectPageBlock, /^\s*title:\s*ProofPack\s*$/m);
    assert.match(appRovoBlock, /^\s*tag:\s*proofpk\s*$/m);
    assert.match(appRovoBlock, /ProofPack/);
    assert.match(appRovoBlock, /for Jira release audits/);
  });
});

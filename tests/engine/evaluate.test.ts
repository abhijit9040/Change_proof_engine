import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { evaluateChange, evaluateRelease } from '../../src/engine/evaluate.ts';
import type { ControlId } from '../../src/engine/types.ts';
import {
  allFixtureChanges,
  cleanChange,
  enrichmentFailedChange,
  releasedFutureCtx,
  selfApprovedChange,
  unreleasedCtx,
} from '../fixtures/changes.ts';

function deepFreeze<T>(obj: T): T {
  if (obj && typeof obj === 'object') {
    Object.freeze(obj);
    for (const value of Object.values(obj as Record<string, unknown>)) {
      deepFreeze(value);
    }
  }
  return obj;
}

describe('evaluateChange and evaluateRelease', () => {
  it('12. empty release is not ready and has explicit note', () => {
    const report = evaluateRelease([], releasedFutureCtx);
    assert.equal(report.ready, false);
    assert.deepEqual(report.findings, []);
    assert.deepEqual(report.counts, { pass: 0, fail: 0, unknown: 0, na: 0 });
    assert.ok(report.notes.includes('no changes found in this release'));
  });

  it('13. sorts changes and findings naturally so CPDEMO-2 precedes CPDEMO-10', () => {
    const c10 = { ...cleanChange, key: 'CPDEMO-10' };
    const c2 = { ...cleanChange, key: 'CPDEMO-2' };
    const c1 = { ...cleanChange, key: 'CPDEMO-1' };
    const cOther = { ...cleanChange, key: 'ALPHA-1' };
    const cShort = { ...cleanChange, key: 'CPDEMO-1-A' };
    const cPrefix = { ...cleanChange, key: 'CPDEMO-1' };

    const report = evaluateRelease([c10, c2, cOther, cShort, c1], releasedFutureCtx);
    const uniqueOrderedKeys = [...new Set(report.findings.map((f) => f.changeKey))];
    assert.deepEqual(uniqueOrderedKeys, ['ALPHA-1', 'CPDEMO-1', 'CPDEMO-1-A', 'CPDEMO-2', 'CPDEMO-10']);

    const samePair = evaluateRelease([cShort, cPrefix], releasedFutureCtx);
    assert.deepEqual([...new Set(samePair.findings.map((f) => f.changeKey))], [
      'CPDEMO-1',
      'CPDEMO-1-A',
    ]);

    const expectedControlOrder: ControlId[] = ['APPROVAL', 'REVIEWER', 'TESTS', 'ORDER'];
    assert.deepEqual(
      report.findings.slice(0, 4).map((f) => f.control),
      expectedControlOrder,
    );
  });

  it('marks ready=true only when all findings are pass or na', () => {
    const readyReleased = evaluateRelease([cleanChange], releasedFutureCtx);
    assert.equal(readyReleased.ready, true);

    const readyUnreleased = evaluateRelease([cleanChange], unreleasedCtx);
    assert.equal(readyUnreleased.ready, true);
    assert.equal(readyUnreleased.counts.na, 1);

    const notReady = evaluateRelease([cleanChange, selfApprovedChange], releasedFutureCtx);
    assert.equal(notReady.ready, false);
    assert.equal(notReady.counts.fail, 1);
  });

  it('propagates enrichment failure notes without altering readiness', () => {
    const report = evaluateRelease([enrichmentFailedChange], releasedFutureCtx);
    assert.equal(report.ready, true);
    assert.ok(report.notes.some((n) => /confluence/i.test(n)));
    assert.ok(report.notes.some((n) => /graph/i.test(n)));
  });

  it('never mutates input changes or release context', () => {
    const frozenChanges = deepFreeze(structuredClone(allFixtureChanges));
    const frozenCtx = deepFreeze(structuredClone(releasedFutureCtx));
    const singleFindings = evaluateChange(frozenChanges[0], frozenCtx);
    assert.equal(singleFindings.length, 4);
    const report = evaluateRelease(frozenChanges, frozenCtx);
    assert.equal(report.findings.length, frozenChanges.length * 4);
  });
});

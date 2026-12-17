import { describe, expect, it } from 'vitest';
import {
  createInitialProgressState,
  mergeProgressStates,
  migrateProgressState,
  parseProgressBackup,
  recordCaseOutcome,
  serializeProgressBackup,
  updateSettings,
  type CaseOutcome,
  type ProgressState,
} from '../../src/core';

describe('progress reducer, sync merge, migration & backup', () => {
  it('creates initial progress state with safe defaults and valid overrides', () => {
    const def = createInitialProgressState();
    expect(def).toEqual({
      schemaVersion: 1,
      cases: {},
      settings: {
        difficultyFilter: 'all',
        activeCategory: 'mimics',
      },
    });

    const custom = createInitialProgressState({
      difficultyFilter: 'consult',
      activeCategory: 'papillary',
    });
    expect(custom.settings).toEqual({
      difficultyFilter: 'consult',
      activeCategory: 'papillary',
    });

    const badOverride = createInitialProgressState({
      difficultyFilter: 'invalid' as 'all',
      activeCategory: 'invalid' as 'mimics',
    });
    expect(badOverride.settings).toEqual(def.settings);
  });

  it('records case outcomes immutably, clamps ladder step, and rejects stale/invalid updates', () => {
    const s0 = createInitialProgressState();
    const s1 = recordCaseOutcome(s0, {
      caseId: 'mimics-001',
      status: 'needed-hints',
      maxLadderStep: 9,
      usedIhc: true,
      updatedAt: 1000,
    });

    expect(s0.cases).toEqual({});
    expect(s1.cases['mimics-001']).toEqual({
      caseId: 'mimics-001',
      status: 'needed-hints',
      maxLadderStep: 4,
      usedIhc: true,
      updatedAt: 1000,
    });

    // Rejects stale timestamp overwrite
    const stale = recordCaseOutcome(s1, {
      caseId: 'mimics-001',
      status: 'review-again',
      maxLadderStep: 1,
      usedIhc: false,
      updatedAt: 900,
    });
    expect(stale).toBe(s1);

    // Rejects invalid caseId / status / negative or NaN updatedAt
    expect(
      recordCaseOutcome(s1, {
        caseId: '__proto__',
        status: 'nailed-it',
        maxLadderStep: 0,
        usedIhc: false,
        updatedAt: 2000,
      }),
    ).toBe(s1);

    expect(
      recordCaseOutcome(s1, {
        caseId: 'mimics-002',
        status: 'bad-status' as CaseOutcome,
        maxLadderStep: 0,
        usedIhc: false,
        updatedAt: 2000,
      }),
    ).toBe(s1);

    expect(
      recordCaseOutcome(s1, {
        caseId: 'mimics-002',
        status: 'nailed-it',
        maxLadderStep: 0,
        usedIhc: false,
        updatedAt: Number.NaN,
      }),
    ).toBe(s1);
  });

  it('updates settings idempotently and ignores invalid patches', () => {
    const s0 = createInitialProgressState();
    expect(updateSettings(s0, { difficultyFilter: 'all' })).toBe(s0);
    expect(updateSettings(s0, { difficultyFilter: 'bogus' as 'all' })).toBe(s0);

    const s1 = updateSettings(s0, { activeCategory: 'invasive-special' });
    expect(s1.settings).toEqual({
      difficultyFilter: 'all',
      activeCategory: 'invasive-special',
    });
  });

  it('merges cross-tab progress with symmetric, associative, idempotent per-case LWW', () => {
    const base = createInitialProgressState();
    const tabA = recordCaseOutcome(
      recordCaseOutcome(base, {
        caseId: 'c1',
        status: 'review-again',
        maxLadderStep: 2,
        usedIhc: false,
        updatedAt: 100,
      }),
      {
        caseId: 'c2',
        status: 'needed-hints',
        maxLadderStep: 3,
        usedIhc: true,
        updatedAt: 500,
      },
    );

    const tabB = recordCaseOutcome(
      recordCaseOutcome(base, {
        caseId: 'c1',
        status: 'nailed-it',
        maxLadderStep: 1,
        usedIhc: false,
        updatedAt: 300,
      }),
      {
        caseId: 'c2',
        status: 'review-again',
        maxLadderStep: 4,
        usedIhc: true,
        updatedAt: 500, // Exact timestamp tie!
      },
    );

    const tabC = recordCaseOutcome(base, {
      caseId: 'c3',
      status: 'nailed-it',
      maxLadderStep: 0,
      usedIhc: false,
      updatedAt: 200,
    });

    const ab = mergeProgressStates(tabA, tabB);
    const ba = mergeProgressStates(tabB, tabA);

    // Symmetry even with exact timestamp tie on c2
    expect(ab.cases).toEqual(ba.cases);
    expect(ab.cases['c1']?.status).toBe('nailed-it');
    expect(ab.cases['c2']?.status).toBe('needed-hints');

    // Idempotency
    expect(mergeProgressStates(tabA, tabA)).toEqual(tabA);

    // Associativity
    const ab_c = mergeProgressStates(ab, tabC);
    const a_bc = mergeProgressStates(tabA, mergeProgressStates(tabB, tabC));
    expect(ab_c.cases).toEqual(a_bc.cases);

    // Settings from live broadcast when timestamps tie or incoming is newer
    const withNewSettings = updateSettings(base, {
      activeCategory: 'biomarkers-other',
      difficultyFilter: 'consult',
    });
    expect(mergeProgressStates(base, withNewSettings).settings).toEqual({
      activeCategory: 'biomarkers-other',
      difficultyFilter: 'consult',
    });
  });

  it('migrates legacy v0 progress shapes cleanly and never throws on malformed inputs', () => {
    const legacyV0Object = {
      difficulty: 'consult',
      category: 'papillary',
      caseProgress: {
        'pap-01': {
          status: 'completed',
          ladderStep: 2,
          ihcUsed: false,
          updatedAt: 1000,
        },
        'pap-02': {
          outcome: 'hints',
          step: 99,
          usedIhc: 1,
          updatedAt: -5,
        },
        badEntry: 'not-an-object',
      },
    };

    const migratedObj = migrateProgressState(legacyV0Object);
    expect(migratedObj.schemaVersion).toBe(1);
    expect(migratedObj.settings).toEqual({
      difficultyFilter: 'consult',
      activeCategory: 'papillary',
    });
    expect(migratedObj.cases['pap-01']).toEqual({
      caseId: 'pap-01',
      status: 'nailed-it',
      maxLadderStep: 2,
      usedIhc: false,
      updatedAt: 1000,
    });
    expect(migratedObj.cases['pap-02']).toEqual({
      caseId: 'pap-02',
      status: 'needed-hints',
      maxLadderStep: 4,
      usedIhc: true,
      updatedAt: 0,
    });

    const legacyV0Array = {
      cases: [
        { id: 'mim-1', status: 'again', step: 3, updatedAt: 50 },
        { id: '', status: 'nailed' },
      ],
    };
    const migratedArr = migrateProgressState(legacyV0Array);
    expect(migratedArr.cases['mim-1']?.status).toBe('review-again');
    expect(Object.keys(migratedArr.cases)).toEqual(['mim-1']);

    const cyclic: Record<string, unknown> = {};
    cyclic.cases = cyclic;
    expect(migrateProgressState(cyclic)).toEqual(createInitialProgressState());
    expect(migrateProgressState(null)).toEqual(createInitialProgressState());
    expect(migrateProgressState('corrupted')).toEqual(createInitialProgressState());
  });

  it('serializes deterministically and parses backups fail-closed', () => {
    const state: ProgressState = {
      schemaVersion: 1,
      cases: {
        'z-case': {
          caseId: 'z-case',
          status: 'nailed-it',
          maxLadderStep: 0,
          usedIhc: false,
          updatedAt: 100,
        },
        'a-case': {
          caseId: 'a-case',
          status: 'review-again',
          maxLadderStep: 4,
          usedIhc: true,
          updatedAt: 200,
        },
      },
      settings: {
        difficultyFilter: 'core',
        activeCategory: 'mimics',
      },
    };

    const json1 = serializeProgressBackup(state, 1700000000000);
    const json2 = serializeProgressBackup(state, 1700000000000);
    expect(json1).toBe(json2);
    expect(json1.indexOf('"a-case"')).toBeLessThan(json1.indexOf('"z-case"'));

    const parsed = parseProgressBackup(json1);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value).toEqual(state);
    }

    expect(parseProgressBackup('')).toEqual({
      ok: false,
      errors: ['Backup payload must be a non-empty JSON string'],
    });
    expect(parseProgressBackup('{bad json')).toEqual({
      ok: false,
      errors: ['Invalid JSON in progress backup payload'],
    });
    expect(parseProgressBackup('{"schemaVersion":99,"cases":{}}').ok).toBe(false);
    expect(
      parseProgressBackup(
        '{"schemaVersion":1,"cases":{"__proto__":{"caseId":"__proto__","status":"nailed-it","maxLadderStep":1,"usedIhc":false,"updatedAt":1}},"settings":{"difficultyFilter":"all","activeCategory":"mimics"}}',
      ).ok,
    ).toBe(false);
  });

  it('rejects whitespace-padded forbidden prototype keys and handles Object.prototype key collisions safely', () => {
    const s0 = createInitialProgressState();
    for (const badId of [' __proto__ ', ' constructor ', ' prototype ', '__proto__']) {
      const next = recordCaseOutcome(s0, {
        caseId: badId,
        status: 'nailed-it',
        maxLadderStep: 3,
        usedIhc: true,
        updatedAt: 1000,
      });
      expect(next).toBe(s0);
      expect(Object.getOwnPropertyNames(next.cases)).toEqual([]);
    }

    const migratedPaddedProto = migrateProgressState({
      cases: {
        foo: { caseId: ' __proto__ ', status: 'nailed-it', updatedAt: 100 },
        ' __proto__ ': { status: 'nailed-it', updatedAt: 200 },
        ' constructor ': { status: 'nailed-it', updatedAt: 300 },
      },
    });
    expect(Object.getPrototypeOf(migratedPaddedProto.cases)).toBe(Object.prototype);
    expect('status' in migratedPaddedProto.cases).toBe(false);
    expect(migratedPaddedProto.cases).toEqual({});

    const migratedProtoCollision = migrateProgressState({
      cases: [
        { id: 'toString', status: 'nailed', step: 2, updatedAt: 100 },
        { id: 'valueOf', status: 'again', step: 1, updatedAt: 200 },
      ],
    });
    expect(typeof migratedProtoCollision.cases['toString']).toBe('object');
    expect(migratedProtoCollision.cases['toString']?.status).toBe('nailed-it');
    expect(migratedProtoCollision.cases['valueOf']?.status).toBe('review-again');

    const roundTrip = parseProgressBackup(serializeProgressBackup(migratedProtoCollision));
    expect(roundTrip.ok).toBe(true);
    if (roundTrip.ok) {
      expect(roundTrip.value.cases['toString']?.status).toBe('nailed-it');
    }
  });

  it('resolves trimmed key collisions in migrateProgressState object branch using LWW', () => {
    const newerFirst = migrateProgressState({
      cases: {
        ' case-1 ': { status: 'nailed', updatedAt: 500 },
        'case-1': { status: 'again', updatedAt: 100 },
      },
    });
    expect(newerFirst.cases['case-1']?.status).toBe('nailed-it');
    expect(newerFirst.cases['case-1']?.updatedAt).toBe(500);

    const olderFirst = migrateProgressState({
      cases: {
        'case-1': { status: 'again', updatedAt: 100 },
        ' case-1 ': { status: 'nailed', updatedAt: 500 },
      },
    });
    expect(olderFirst.cases['case-1']?.status).toBe('nailed-it');
    expect(olderFirst.cases['case-1']?.updatedAt).toBe(500);
  });
});


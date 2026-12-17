import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { createInitialProgressState, type ProgressState } from '../../src/core';
import {
  PROGRESS_DB_NAME,
  PROGRESS_DB_VERSION,
  PROGRESS_RECORD_KEY,
  PROGRESS_STORAGE_FALLBACK_KEY,
  PROGRESS_STORE_NAME,
  createProgressStore,
  type BroadcastChannelLike,
  type BroadcastMessageEventLike,
  type StorageEventLike,
  type StorageEventWindowLike,
  type StorageLike,
} from '../../src/storage';

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createInProcessBroadcastHub() {
  const channelsByName = new Map<string, Set<InProcessChannel>>();

  class InProcessChannel implements BroadcastChannelLike {
    readonly name: string;
    onmessage: ((event: BroadcastMessageEventLike) => void) | null = null;
    private readonly listeners = new Set<(event: BroadcastMessageEventLike) => void>();
    closed = false;

    constructor(name: string) {
      this.name = name;
      let group = channelsByName.get(name);
      if (!group) {
        group = new Set();
        channelsByName.set(name, group);
      }
      group.add(this);
    }

    addEventListener(
      type: 'message',
      listener: (event: BroadcastMessageEventLike) => void,
    ): void {
      if (type === 'message') {
        this.listeners.add(listener);
      }
    }

    removeEventListener(
      type: 'message',
      listener: (event: BroadcastMessageEventLike) => void,
    ): void {
      if (type === 'message') {
        this.listeners.delete(listener);
      }
    }

    postMessage(message: unknown): void {
      if (this.closed) {
        throw new Error('BroadcastChannel is closed');
      }
      const group = channelsByName.get(this.name);
      if (!group) return;
      // Deliver to ALL open channels on the hub (including sender) to verify self-echo suppression.
      const cloned = structuredClone(message);
      for (const peer of [...group]) {
        if (peer.closed) continue;
        const event: BroadcastMessageEventLike = { data: cloned };
        peer.onmessage?.(event);
        for (const listener of [...peer.listeners]) {
          listener(event);
        }
      }
    }

    close(): void {
      this.closed = true;
      channelsByName.get(this.name)?.delete(this);
      this.listeners.clear();
      this.onmessage = null;
    }
  }

  return {
    createChannel: (name: string): BroadcastChannelLike => new InProcessChannel(name),
    activeChannelCount: (name: string): number => channelsByName.get(name)?.size ?? 0,
  };
}

async function seedRawIdbRecord(
  idb: IDBFactory,
  key: string,
  value: unknown,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const req = idb.open(PROGRESS_DB_NAME, PROGRESS_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(PROGRESS_STORE_NAME)) {
        db.createObjectStore(PROGRESS_STORE_NAME);
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(PROGRESS_STORE_NAME, 'readwrite');
      tx.objectStore(PROGRESS_STORE_NAME).put(value, key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
    req.onerror = () => reject(req.error);
  });
}

async function readRawIdbRecord(idb: IDBFactory, key: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = idb.open(PROGRESS_DB_NAME, PROGRESS_DB_VERSION);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(PROGRESS_STORE_NAME, 'readonly');
      const getReq = tx.objectStore(PROGRESS_STORE_NAME).get(key);
      getReq.onsuccess = () => {
        const result = getReq.result;
        db.close();
        resolve(result);
      };
      getReq.onerror = () => {
        db.close();
        reject(getReq.error);
      };
    };
    req.onerror = () => reject(req.error);
  });
}

describe('Tier 2 integration: ProgressStore (fake-indexeddb + anti-flash + sync + gen++)', () => {
  it('persists state in real IndexedDB across store instances with anti-flash hydration gate', async () => {
    const idb = new IDBFactory();
    let clock = 1000;

    const store1 = createProgressStore({
      indexedDB: idb,
      createBroadcastChannel: null,
      now: () => (clock += 10),
    });

    expect(store1.isHydrated()).toBe(false);
    expect(store1.getStorageMode()).toBe('indexeddb');

    const initial = await store1.hydrate();
    expect(store1.isHydrated()).toBe(true);
    expect(initial).toEqual(createInitialProgressState());

    await store1.updateSettings({
      activeCategory: 'papillary',
      difficultyFilter: 'consult',
    });
    await store1.recordOutcome({
      caseId: 'pap-01',
      status: 'needed-hints',
      maxLadderStep: 3,
      usedIhc: true,
    });
    store1.dispose();

    // New store instance reading the same IndexedDB must hold hydration gate until hydrate() settles
    const store2 = createProgressStore({
      indexedDB: idb,
      createBroadcastChannel: null,
    });

    expect(store2.isHydrated()).toBe(false);
    expect(store2.getState().settings.activeCategory).toBe('mimics');

    const notifications: Array<{ category: string; hydrated: boolean }> = [];
    const unsubscribe = store2.subscribe((nextState, isHydrated) => {
      notifications.push({
        category: nextState.settings.activeCategory,
        hydrated: isHydrated,
      });
    });

    const restored = await store2.hydrate();
    expect(store2.isHydrated()).toBe(true);
    expect(restored.settings).toEqual({
      activeCategory: 'papillary',
      difficultyFilter: 'consult',
    });
    expect(restored.cases['pap-01']).toEqual({
      caseId: 'pap-01',
      status: 'needed-hints',
      maxLadderStep: 3,
      usedIhc: true,
      updatedAt: 1020,
    });
    // Subscriber only received the single hydrated emission with persisted settings (never flashed defaults as hydrated)
    expect(notifications).toEqual([{ category: 'papillary', hydrated: true }]);

    // Idempotent no-op update must not trigger extra subscriber notifications
    await store2.updateSettings({ activeCategory: 'papillary' });
    expect(notifications).toHaveLength(1);

    unsubscribe();
    store2.dispose();
  });

  it('migrates legacy v0 IndexedDB records cleanly on hydrate and upgrades stored format', async () => {
    const idb = new IDBFactory();

    await seedRawIdbRecord(idb, PROGRESS_RECORD_KEY, {
      difficulty: 'core',
      category: 'invasive-special',
      caseProgress: {
        'inv-01': {
          status: 'completed',
          ladderStep: 2,
          ihcUsed: false,
          updatedAt: 500,
        },
        'inv-02': {
          outcome: 'hints',
          step: 99,
          usedIhc: 1,
          updatedAt: 750,
        },
      },
    });

    const store = createProgressStore({
      indexedDB: idb,
      createBroadcastChannel: null,
    });

    const migrated = await store.hydrate();
    expect(store.isHydrated()).toBe(true);
    expect(migrated.schemaVersion).toBe(1);
    expect(migrated.settings).toEqual({
      difficultyFilter: 'core',
      activeCategory: 'invasive-special',
    });
    expect(migrated.cases['inv-01']).toEqual({
      caseId: 'inv-01',
      status: 'nailed-it',
      maxLadderStep: 2,
      usedIhc: false,
      updatedAt: 500,
    });
    expect(migrated.cases['inv-02']).toEqual({
      caseId: 'inv-02',
      status: 'needed-hints',
      maxLadderStep: 4,
      usedIhc: true,
      updatedAt: 750,
    });

    const persistedRaw = (await readRawIdbRecord(idb, PROGRESS_RECORD_KEY)) as ProgressState;
    expect(persistedRaw.schemaVersion).toBe(1);
    expect(persistedRaw.cases['inv-01']?.status).toBe('nailed-it');

    store.dispose();
  });

  it('supports JSON export/import round-trips (merge & replace) and rejects malformed backups fail-closed', async () => {
    const idb = new IDBFactory();
    const storeA = createProgressStore({
      indexedDB: idb,
      dbName: 'bpmate-export-a',
      createBroadcastChannel: null,
      now: () => 2000,
    });
    await storeA.hydrate();
    await storeA.updateSettings({ activeCategory: 'biomarkers-other', difficultyFilter: 'core' });
    await storeA.recordOutcome({
      caseId: 'bio-01',
      status: 'nailed-it',
      maxLadderStep: 1,
      usedIhc: false,
      updatedAt: 1500,
    });

    const backupJson = storeA.exportBackupJson();
    storeA.dispose();

    const storeB = createProgressStore({
      indexedDB: idb,
      dbName: 'bpmate-export-b',
      createBroadcastChannel: null,
    });
    await storeB.hydrate();
    await storeB.recordOutcome({
      caseId: 'mim-01',
      status: 'review-again',
      maxLadderStep: 4,
      usedIhc: true,
      updatedAt: 1200,
    });

    // Reject malformed / invalid backups without altering existing state or IDB
    const badJson = await storeB.importBackupJson('{invalid');
    expect(badJson.ok).toBe(false);

    const badSchema = await storeB.importBackupJson(
      JSON.stringify({ schemaVersion: 99, cases: {}, settings: {} }),
    );
    expect(badSchema.ok).toBe(false);

    const protoPollution = await storeB.importBackupJson(
      '{"schemaVersion":1,"cases":{"__proto__":{"caseId":"__proto__","status":"nailed-it","maxLadderStep":1,"usedIhc":false,"updatedAt":9999}},"settings":{"difficultyFilter":"all","activeCategory":"mimics"}}',
    );
    expect(protoPollution.ok).toBe(false);
    expect(Object.keys(storeB.getState().cases)).toEqual(['mim-01']);

    // Default merge mode combines existing and imported cases via LWW
    const merged = await storeB.importBackupJson(backupJson);
    expect(merged.ok).toBe(true);
    if (merged.ok) {
      expect(Object.keys(merged.state.cases).sort()).toEqual(['bio-01', 'mim-01']);
      expect(merged.state.settings.activeCategory).toBe('biomarkers-other');
    }

    // Verify merged state actually persisted to IDB
    const storeBReloaded = createProgressStore({
      indexedDB: idb,
      dbName: 'bpmate-export-b',
      createBroadcastChannel: null,
    });
    const reloaded = await storeBReloaded.hydrate();
    expect(Object.keys(reloaded.cases).sort()).toEqual(['bio-01', 'mim-01']);

    // Replace mode discards prior cases cleanly
    const replaced = await storeBReloaded.importBackupJson(backupJson, { mode: 'replace' });
    expect(replaced.ok).toBe(true);
    if (replaced.ok) {
      expect(Object.keys(replaced.state.cases)).toEqual(['bio-01']);
    }

    storeB.dispose();
    storeBReloaded.dispose();
  });

  it('syncs updates live across tabs via BroadcastChannel without self-echo loops', async () => {
    const hub = createInProcessBroadcastHub();
    const idbA = new IDBFactory();
    const idbB = new IDBFactory();

    const tabA = createProgressStore({
      indexedDB: idbA,
      instanceId: 'tab-a',
      createBroadcastChannel: (name) => hub.createChannel(name),
      now: () => 5000,
    });
    const tabB = createProgressStore({
      indexedDB: idbB,
      instanceId: 'tab-b',
      createBroadcastChannel: (name) => hub.createChannel(name),
      now: () => 5000,
    });

    await Promise.all([tabA.hydrate(), tabB.hydrate()]);

    let tabANotifications = 0;
    let tabBNotifications = 0;
    tabA.subscribe(() => {
      tabANotifications += 1;
    });
    tabB.subscribe(() => {
      tabBNotifications += 1;
    });

    // Tab A records case c1 -> Tab B receives & merges; Tab A must ignore its own self-echo
    await tabA.recordOutcome({
      caseId: 'c1',
      status: 'review-again',
      maxLadderStep: 2,
      usedIhc: false,
      updatedAt: 100,
    });

    expect(tabANotifications).toBe(1);
    expect(tabBNotifications).toBe(1);
    expect(tabB.getState().cases['c1']?.status).toBe('review-again');

    // Tab B records newer outcome for c1 -> Tab A merges via LWW and persists to its own IDB
    await tabB.recordOutcome({
      caseId: 'c1',
      status: 'nailed-it',
      maxLadderStep: 1,
      usedIhc: false,
      updatedAt: 300,
    });

    expect(tabANotifications).toBe(2);
    expect(tabBNotifications).toBe(2);
    expect(tabA.getState().cases['c1']?.status).toBe('nailed-it');

    // Stale incoming sync from a rogue peer with older timestamp must NOT notify or overwrite
    const rogueChannel = hub.createChannel('bpmate-progress-sync');
    rogueChannel.postMessage({
      type: 'progress-sync',
      schemaVersion: 1,
      instanceId: 'tab-rogue',
      sentAt: 6000,
      seq: 1,
      state: {
        schemaVersion: 1,
        cases: {
          c1: {
            caseId: 'c1',
            status: 'review-again',
            maxLadderStep: 4,
            usedIhc: true,
            updatedAt: 50,
          },
        },
        settings: {
          difficultyFilter: 'core',
          activeCategory: 'papillary',
        },
      },
    });
    // Also send malformed / prototype-polluted sync message -> must fail closed
    rogueChannel.postMessage({
      type: 'progress-sync',
      schemaVersion: 1,
      instanceId: 'tab-rogue',
      state: {
        schemaVersion: 1,
        cases: JSON.parse('{"__proto__":{"caseId":"__proto__"}}'),
        settings: { difficultyFilter: 'all', activeCategory: 'mimics' },
      },
    });

    expect(tabANotifications).toBe(2);
    expect(tabBNotifications).toBe(2);
    expect(tabA.getState().cases['c1']?.status).toBe('nailed-it');

    // Verify Tab A persisted merged c1 into Tab A's IDB deterministically
    await tabA.flush();
    const persistedInA = (await readRawIdbRecord(idbA, PROGRESS_RECORD_KEY)) as ProgressState;
    expect(persistedInA.cases['c1']?.status).toBe('nailed-it');

    rogueChannel.close();
    tabA.dispose();
    tabB.dispose();
    expect(hub.activeChannelCount('bpmate-progress-sync')).toBe(0);
  });

  it('falls back to window storage events when BroadcastChannel is unavailable', async () => {
    const listenersA = new Set<(event: StorageEventLike) => void>();
    const listenersB = new Set<(event: StorageEventLike) => void>();
    const localData = new Map<string, string>();

    const windowA: StorageEventWindowLike = {
      addEventListener: (_type, l) => listenersA.add(l),
      removeEventListener: (_type, l) => listenersA.delete(l),
    };
    const windowB: StorageEventWindowLike = {
      addEventListener: (_type, l) => listenersB.add(l),
      removeEventListener: (_type, l) => listenersB.delete(l),
    };

    const storageA: StorageLike = {
      getItem: (k) => localData.get(k) ?? null,
      setItem: (k, v) => {
        localData.set(k, v);
        // Simulate browser delivering storage event to other tabs (windowB)
        for (const l of listenersB) {
          l({ key: k, newValue: v });
        }
      },
    };
    const storageB: StorageLike = {
      getItem: (k) => localData.get(k) ?? null,
      setItem: (k, v) => {
        localData.set(k, v);
        for (const l of listenersA) {
          l({ key: k, newValue: v });
        }
      },
    };

    const tabA = createProgressStore({
      indexedDB: null,
      createBroadcastChannel: null,
      windowTarget: windowA,
      localStorage: storageA,
      instanceId: 'storage-tab-a',
      now: () => 9000,
    });
    const tabB = createProgressStore({
      indexedDB: null,
      createBroadcastChannel: null,
      windowTarget: windowB,
      localStorage: storageB,
      instanceId: 'storage-tab-b',
      now: () => 9000,
    });

    await Promise.all([tabA.hydrate(), tabB.hydrate()]);

    await tabA.updateSettings({ activeCategory: 'fibroepithelial-spindle' });
    expect(tabB.getState().settings.activeCategory).toBe('fibroepithelial-spindle');

    // Malformed storage event fails closed
    for (const l of listenersB) {
      l({ key: PROGRESS_STORAGE_FALLBACK_KEY, newValue: '{corrupted json' });
    }
    expect(tabB.getState().settings.activeCategory).toBe('fibroepithelial-spindle');

    tabA.dispose();
    tabB.dispose();
    expect(listenersA.size).toBe(0);
    expect(listenersB.size).toBe(0);
  });

  it('prevents stale async hydrate reads and superseded writes from overwriting newer state via gen++', async () => {
    const idb = new IDBFactory();
    const staleSnapshot: ProgressState = {
      schemaVersion: 1,
      cases: {
        'case-race': {
          caseId: 'case-race',
          status: 'review-again',
          maxLadderStep: 4,
          usedIhc: true,
          updatedAt: 100,
        },
      },
      settings: {
        difficultyFilter: 'core',
        activeCategory: 'mimics',
      },
    };
    await seedRawIdbRecord(idb, PROGRESS_RECORD_KEY, staleSnapshot);

    const readGate = createDeferred<void>();

    // Wrap real IDBFactory so the first readonly `get` waits on `readGate`
    let delayedOnce = false;
    const delayedIdb = new Proxy(idb, {
      get(target, prop, receiver) {
        if (prop === 'open') {
          return (name: string, version?: number) => {
            const openReq = target.open(name, version);
            return new Proxy(openReq, {
              get(reqTarget, reqProp) {
                if (reqProp === 'result') {
                  const db = reqTarget.result;
                  return new Proxy(db, {
                    get(dbTarget, dbProp) {
                      if (dbProp === 'transaction') {
                        return (
                          storeNames: string | string[],
                          mode?: IDBTransactionMode,
                        ) => {
                          const tx = dbTarget.transaction(storeNames, mode);
                          if (mode === 'readonly' && !delayedOnce) {
                            delayedOnce = true;
                            return new Proxy(tx, {
                              get(txTarget, txProp) {
                                if (txProp === 'objectStore') {
                                  return (sName: string) => {
                                    const storeObj = txTarget.objectStore(sName);
                                    return new Proxy(storeObj, {
                                      get(sTarget, sProp) {
                                        if (sProp === 'get') {
                                          return (key: IDBValidKey) => {
                                            const getReq = sTarget.get(key);
                                            const fakeReq: Record<string, unknown> = {
                                              onsuccess: null,
                                              onerror: null,
                                              result: undefined,
                                              error: null,
                                            };
                                            getReq.onsuccess = () => {
                                              void readGate.promise.then(() => {
                                                fakeReq.result = getReq.result;
                                                const handler = fakeReq.onsuccess as
                                                  | (() => void)
                                                  | null;
                                                handler?.();
                                              });
                                            };
                                            return fakeReq;
                                          };
                                        }
                                        const val = Reflect.get(sTarget, sProp);
                                        return typeof val === 'function' ? val.bind(sTarget) : val;
                                      },
                                    });
                                  };
                                }
                                const val = Reflect.get(txTarget, txProp);
                                return typeof val === 'function' ? val.bind(txTarget) : val;
                              },
                            });
                          }
                          return tx;
                        };
                      }
                      const val = Reflect.get(dbTarget, dbProp);
                      return typeof val === 'function' ? val.bind(dbTarget) : val;
                    },
                  });
                }
                const val = Reflect.get(reqTarget, reqProp);
                return typeof val === 'function' ? val.bind(reqTarget) : val;
              },
              set(reqTarget, reqProp, value) {
                return Reflect.set(reqTarget, reqProp, value);
              },
            });
          };
        }
        const val = Reflect.get(target, prop, receiver);
        return typeof val === 'function' ? val.bind(target) : val;
      },
    });

    const store = createProgressStore({
      indexedDB: delayedIdb,
      createBroadcastChannel: null,
    });

    // 1. Start slow hydrate (gen = 1)
    const hydratePromise = store.hydrate();
    expect(store.isHydrated()).toBe(false);

    // 2. Before slow hydrate resolves, supersede with a newer write (gen = 2) and another write (gen = 3)
    const pWrite1 = store.recordOutcome({
      caseId: 'case-race',
      status: 'needed-hints',
      maxLadderStep: 3,
      usedIhc: true,
      updatedAt: 500,
    });
    const pWrite2 = store.recordOutcome({
      caseId: 'case-race',
      status: 'nailed-it',
      maxLadderStep: 1,
      usedIhc: false,
      updatedAt: 900,
    });
    await Promise.all([pWrite1, pWrite2]);

    // 3. Now release the stale hydrate read! gen++ must prevent staleSnapshot from clobbering newer state
    readGate.resolve();
    const hydratedState = await hydratePromise;

    expect(store.isHydrated()).toBe(true);
    expect(hydratedState.cases['case-race']).toEqual({
      caseId: 'case-race',
      status: 'nailed-it',
      maxLadderStep: 1,
      usedIhc: false,
      updatedAt: 900,
    });

    // Also verify IDB persisted the newer nailed-it state rather than stale snapshot
    const idbFinal = (await readRawIdbRecord(idb, PROGRESS_RECORD_KEY)) as ProgressState;
    expect(idbFinal.cases['case-race']?.status).toBe('nailed-it');
    expect(idbFinal.cases['case-race']?.updatedAt).toBe(900);

    store.dispose();
  });

  it('gracefully falls back to in-memory storage when indexedDB is unavailable or throws', async () => {
    const throwingIdb = {
      open() {
        throw new Error('SecurityError: IndexedDB disabled');
      },
    } as unknown as IDBFactory;

    const warnings: unknown[] = [];
    const storeThrowing = createProgressStore({
      indexedDB: throwingIdb,
      createBroadcastChannel: null,
      onStorageWarning: (err) => warnings.push(err),
    });

    const s = await storeThrowing.hydrate();
    expect(storeThrowing.isHydrated()).toBe(true);
    expect(storeThrowing.getStorageMode()).toBe('memory');
    expect(s).toEqual(createInitialProgressState());
    expect(warnings.length).toBeGreaterThan(0);

    await storeThrowing.recordOutcome({
      caseId: 'mem-1',
      status: 'nailed-it',
      maxLadderStep: 0,
      usedIhc: false,
      updatedAt: 100,
    });
    expect(storeThrowing.getState().cases['mem-1']?.status).toBe('nailed-it');
    storeThrowing.dispose();

    const storeNull = createProgressStore({
      indexedDB: null,
      createBroadcastChannel: null,
    });
    await storeNull.hydrate();
    expect(storeNull.isHydrated()).toBe(true);
    expect(storeNull.getStorageMode()).toBe('memory');
    storeNull.dispose();
  });

  it('handles concurrent hydrate() calls and pre-hydration replace imports cleanly via gen++', async () => {
    const idb = new IDBFactory();
    await seedRawIdbRecord(idb, PROGRESS_RECORD_KEY, {
      schemaVersion: 1,
      cases: {
        'stale-case': {
          caseId: 'stale-case',
          status: 'review-again',
          maxLadderStep: 4,
          usedIhc: true,
          updatedAt: 500,
        },
      },
      settings: {
        difficultyFilter: 'consult',
        activeCategory: 'papillary',
      },
    });

    const store = createProgressStore({
      indexedDB: idb,
      createBroadcastChannel: null,
    });

    // Concurrent double hydrate (e.g., React StrictMode): both resolve hydrated with latest state
    const [h1, h2] = await Promise.all([store.hydrate(), store.hydrate()]);
    expect(store.isHydrated()).toBe(true);
    expect(h1).toEqual(h2);
    expect(h2.settings.activeCategory).toBe('papillary');
    store.dispose();

    // Pre-hydration replace import with default/empty backup must wipe IDB and prevent hydrate resurrection
    const storePreReplace = createProgressStore({
      indexedDB: idb,
      createBroadcastChannel: null,
    });
    const emptyBackup = JSON.stringify(createInitialProgressState());
    const pHydrate = storePreReplace.hydrate();
    const replaceRes = await storePreReplace.importBackupJson(emptyBackup, { mode: 'replace' });
    expect(replaceRes.ok).toBe(true);

    const afterHydrate = await pHydrate;
    expect(storePreReplace.isHydrated()).toBe(true);
    expect(afterHydrate.cases).toEqual({});

    const idbAfterReplace = (await readRawIdbRecord(idb, PROGRESS_RECORD_KEY)) as ProgressState;
    expect(idbAfterReplace.cases).toEqual({});
    storePreReplace.dispose();
  });

  it('QA regression #1: preserves prior writes, replace imports, and unrelated IDB records when hydrate() overlaps mutations', async () => {
    // 1a. Mutation queued before hydrate() (pre-hydration & post-hydration) must not be cancelled or dropped
    const idb1 = new IDBFactory();
    const store1 = createProgressStore({
      indexedDB: idb1,
      createBroadcastChannel: null,
    });

    const pMutPre = store1.recordOutcome({
      caseId: 'c1',
      status: 'nailed-it',
      maxLadderStep: 1,
      usedIhc: false,
      updatedAt: 500,
    });
    const pHydPre = store1.hydrate();
    await Promise.all([pMutPre, pHydPre]);

    expect(store1.getState().cases['c1']?.status).toBe('nailed-it');
    const persisted1 = (await readRawIdbRecord(idb1, PROGRESS_RECORD_KEY)) as ProgressState;
    expect(persisted1.cases['c1']?.status).toBe('nailed-it');

    // Also verify post-hydration overlap
    const pMutPost = store1.recordOutcome({
      caseId: 'c2',
      status: 'needed-hints',
      maxLadderStep: 3,
      usedIhc: true,
      updatedAt: 600,
    });
    const pHydPost = store1.hydrate();
    await Promise.all([pMutPost, pHydPost]);
    expect(store1.getState().cases['c2']?.status).toBe('needed-hints');
    const persisted2 = (await readRawIdbRecord(idb1, PROGRESS_RECORD_KEY)) as ProgressState;
    expect(persisted2.cases['c2']?.status).toBe('needed-hints');
    store1.dispose();

    // 1b. Pre-hydration 'replace' queued before hydrate() must not resurrect old IDB cases
    const idb2 = new IDBFactory();
    await seedRawIdbRecord(idb2, PROGRESS_RECORD_KEY, {
      schemaVersion: 1,
      cases: {
        'deleted-case': {
          caseId: 'deleted-case',
          status: 'review-again',
          maxLadderStep: 4,
          usedIhc: true,
          updatedAt: 400,
        },
      },
      settings: {
        difficultyFilter: 'consult',
        activeCategory: 'papillary',
      },
    });
    const store2 = createProgressStore({
      indexedDB: idb2,
      createBroadcastChannel: null,
    });
    const emptyBackup = JSON.stringify(createInitialProgressState());
    const pReplace = store2.importBackupJson(emptyBackup, { mode: 'replace' });
    const pHydAfterReplace = store2.hydrate();
    await Promise.all([pReplace, pHydAfterReplace]);

    expect(store2.getState().cases).toEqual({});
    const persistedReplace = (await readRawIdbRecord(idb2, PROGRESS_RECORD_KEY)) as ProgressState;
    expect(persistedReplace.cases).toEqual({});
    store2.dispose();

    // 1c. In-flight hydrate() + recordOutcome must merge & preserve unrelated prior IDB cases & saved settings
    const idb3 = new IDBFactory();
    await seedRawIdbRecord(idb3, PROGRESS_RECORD_KEY, {
      schemaVersion: 1,
      cases: {
        'prior-case': {
          caseId: 'prior-case',
          status: 'review-again',
          maxLadderStep: 2,
          usedIhc: false,
          updatedAt: 100,
        },
      },
      settings: {
        difficultyFilter: 'consult',
        activeCategory: 'papillary',
      },
    });

    const readGate = createDeferred<void>();
    let delayedOnce = false;
    const delayedIdb = new Proxy(idb3, {
      get(target, prop, receiver) {
        if (prop === 'open') {
          return (name: string, version?: number) => {
            const openReq = target.open(name, version);
            return new Proxy(openReq, {
              get(reqTarget, reqProp) {
                if (reqProp === 'result') {
                  const db = reqTarget.result;
                  return new Proxy(db, {
                    get(dbTarget, dbProp) {
                      if (dbProp === 'transaction') {
                        return (
                          storeNames: string | string[],
                          mode?: IDBTransactionMode,
                        ) => {
                          const tx = dbTarget.transaction(storeNames, mode);
                          if (mode === 'readonly' && !delayedOnce) {
                            delayedOnce = true;
                            return new Proxy(tx, {
                              get(txTarget, txProp) {
                                if (txProp === 'objectStore') {
                                  return (sName: string) => {
                                    const storeObj = txTarget.objectStore(sName);
                                    return new Proxy(storeObj, {
                                      get(sTarget, sProp) {
                                        if (sProp === 'get') {
                                          return (key: IDBValidKey) => {
                                            const getReq = sTarget.get(key);
                                            const fakeReq: Record<string, unknown> = {
                                              onsuccess: null,
                                              onerror: null,
                                              result: undefined,
                                              error: null,
                                            };
                                            getReq.onsuccess = () => {
                                              void readGate.promise.then(() => {
                                                fakeReq.result = getReq.result;
                                                const handler = fakeReq.onsuccess as
                                                  | (() => void)
                                                  | null;
                                                handler?.();
                                              });
                                            };
                                            return fakeReq;
                                          };
                                        }
                                        const val = Reflect.get(sTarget, sProp);
                                        return typeof val === 'function' ? val.bind(sTarget) : val;
                                      },
                                    });
                                  };
                                }
                                const val = Reflect.get(txTarget, txProp);
                                return typeof val === 'function' ? val.bind(txTarget) : val;
                              },
                            });
                          }
                          return tx;
                        };
                      }
                      const val = Reflect.get(dbTarget, dbProp);
                      return typeof val === 'function' ? val.bind(dbTarget) : val;
                    },
                  });
                }
                const val = Reflect.get(reqTarget, reqProp);
                return typeof val === 'function' ? val.bind(reqTarget) : val;
              },
              set(reqTarget, reqProp, value) {
                return Reflect.set(reqTarget, reqProp, value);
              },
            });
          };
        }
        const val = Reflect.get(target, prop, receiver);
        return typeof val === 'function' ? val.bind(target) : val;
      },
    });

    const store3 = createProgressStore({
      indexedDB: delayedIdb,
      createBroadcastChannel: null,
    });
    const pHydInFlight = store3.hydrate();
    await store3.recordOutcome({
      caseId: 'brand-new-case',
      status: 'nailed-it',
      maxLadderStep: 1,
      usedIhc: false,
      updatedAt: 500,
    });

    readGate.resolve();
    const mergedState = await pHydInFlight;
    expect(mergedState.cases['prior-case']?.status).toBe('review-again');
    expect(mergedState.cases['brand-new-case']?.status).toBe('nailed-it');
    expect(mergedState.settings).toEqual({
      difficultyFilter: 'consult',
      activeCategory: 'papillary',
    });

    const persisted3 = (await readRawIdbRecord(idb3, PROGRESS_RECORD_KEY)) as ProgressState;
    expect(Object.keys(persisted3.cases).sort()).toEqual(['brand-new-case', 'prior-case']);
    expect(persisted3.settings.activeCategory).toBe('papillary');
    store3.dispose();
  });

  it('QA regression #2: cross-tab replace mode prevents deleted-case resurrection on subsequent peer sync', async () => {
    const hub = createInProcessBroadcastHub();
    const idbA = new IDBFactory();
    const idbB = new IDBFactory();

    const tabA = createProgressStore({
      indexedDB: idbA,
      instanceId: 'tab-a',
      createBroadcastChannel: (name) => hub.createChannel(name),
    });
    const tabB = createProgressStore({
      indexedDB: idbB,
      instanceId: 'tab-b',
      createBroadcastChannel: (name) => hub.createChannel(name),
    });

    await Promise.all([tabA.hydrate(), tabB.hydrate()]);

    await tabA.recordOutcome({
      caseId: 'deleted-case',
      status: 'review-again',
      maxLadderStep: 2,
      usedIhc: false,
      updatedAt: 500,
    });
    expect(tabB.getState().cases['deleted-case']).toBeDefined();

    // Tab A replaces state with empty backup -> Tab B must wipe 'deleted-case' immediately
    const emptyBackup = JSON.stringify(createInitialProgressState());
    const replaceRes = await tabA.importBackupJson(emptyBackup, { mode: 'replace' });
    expect(replaceRes.ok).toBe(true);
    expect(tabB.getState().cases['deleted-case']).toBeUndefined();

    // Tab B records a new case -> neither Tab A nor Tab B resurrects 'deleted-case'
    await tabB.recordOutcome({
      caseId: 'other-case',
      status: 'nailed-it',
      maxLadderStep: 0,
      usedIhc: false,
      updatedAt: 600,
    });

    expect(Object.keys(tabA.getState().cases)).toEqual(['other-case']);
    expect(Object.keys(tabB.getState().cases)).toEqual(['other-case']);

    await Promise.all([tabA.flush(), tabB.flush()]);
    const idbARecord = (await readRawIdbRecord(idbA, PROGRESS_RECORD_KEY)) as ProgressState;
    const idbBRecord = (await readRawIdbRecord(idbB, PROGRESS_RECORD_KEY)) as ProgressState;
    expect(Object.keys(idbARecord.cases)).toEqual(['other-case']);
    expect(Object.keys(idbBRecord.cases)).toEqual(['other-case']);

    tabA.dispose();
    tabB.dispose();
  });

  it('QA regression #3: hostile BroadcastChannel payloads with throwing getters fail closed silently', async () => {
    const deliveredListeners = new Set<(event: BroadcastMessageEventLike) => void>();
    const rawChannel: BroadcastChannelLike = {
      postMessage: () => {},
      close: () => deliveredListeners.clear(),
      addEventListener: (_type, listener) => deliveredListeners.add(listener),
      removeEventListener: (_type, listener) => deliveredListeners.delete(listener),
    };

    const store = createProgressStore({
      indexedDB: null,
      createBroadcastChannel: () => rawChannel,
    });
    await store.hydrate();

    let notifications = 0;
    store.subscribe(() => {
      notifications += 1;
    });

    const hostileData = {};
    Object.defineProperty(hostileData, 'type', {
      enumerable: true,
      get() {
        throw new Error('Hostile getter on type');
      },
    });

    const hostileEvent = {} as BroadcastMessageEventLike;
    Object.defineProperty(hostileEvent, 'data', {
      enumerable: true,
      get() {
        throw new Error('Hostile getter on event.data');
      },
    });

    for (const listener of deliveredListeners) {
      expect(() => listener({ data: hostileData })).not.toThrow();
      expect(() => listener(hostileEvent)).not.toThrow();
    }

    expect(notifications).toBe(0);
    expect(store.getState()).toEqual(createInitialProgressState());
    store.dispose();
  });

  it('QA re-verify #1: two staggered pre-hydration recordOutcome writes preserve prior IDB cases and settings', async () => {
    const idb = new IDBFactory();
    await seedRawIdbRecord(idb, PROGRESS_RECORD_KEY, {
      schemaVersion: 1,
      cases: {
        'prior-case': {
          caseId: 'prior-case',
          status: 'review-again',
          maxLadderStep: 2,
          usedIhc: false,
          updatedAt: 100,
        },
      },
      settings: {
        difficultyFilter: 'consult',
        activeCategory: 'papillary',
      },
    });

    const store = createProgressStore({
      indexedDB: idb,
      createBroadcastChannel: null,
    });

    const p1 = store.recordOutcome({
      caseId: 'c1',
      status: 'nailed-it',
      maxLadderStep: 1,
      usedIhc: false,
      updatedAt: 500,
    });
    await Promise.resolve(); // p1 enters readRawFromDb()
    const p2 = store.recordOutcome({
      caseId: 'c2',
      status: 'needed-hints',
      maxLadderStep: 2,
      usedIhc: true,
      updatedAt: 600,
    });

    await Promise.all([p1, p2]);
    const hydrated = await store.hydrate();

    expect(Object.keys(hydrated.cases).sort()).toEqual(['c1', 'c2', 'prior-case']);
    expect(hydrated.settings).toEqual({
      difficultyFilter: 'consult',
      activeCategory: 'papillary',
    });

    const persisted = (await readRawIdbRecord(idb, PROGRESS_RECORD_KEY)) as ProgressState;
    expect(Object.keys(persisted.cases).sort()).toEqual(['c1', 'c2', 'prior-case']);
    expect(persisted.settings).toEqual({
      difficultyFilter: 'consult',
      activeCategory: 'papillary',
    });

    store.dispose();
  });

  it('QA re-verify #2: hydrate() draining prior writes does not resurrect deleted IDB cases when replace queues mid-drain', async () => {
    const idb = new IDBFactory();
    await seedRawIdbRecord(idb, PROGRESS_RECORD_KEY, {
      schemaVersion: 1,
      cases: {
        'old-case': {
          caseId: 'old-case',
          status: 'review-again',
          maxLadderStep: 4,
          usedIhc: true,
          updatedAt: 100,
        },
      },
      settings: {
        difficultyFilter: 'consult',
        activeCategory: 'papillary',
      },
    });

    const store = createProgressStore({
      indexedDB: idb,
      createBroadcastChannel: null,
    });

    const p1 = store.recordOutcome({
      caseId: 'c1',
      status: 'nailed-it',
      maxLadderStep: 1,
      usedIhc: false,
      updatedAt: 500,
    });
    const pHyd = store.hydrate();
    await Promise.resolve(); // p1 enters readRawFromDb(), pHyd is draining writeChain
    const pReplace = store.importBackupJson(
      JSON.stringify(createInitialProgressState()),
      { mode: 'replace' },
    );

    await Promise.all([p1, pHyd, pReplace]);

    expect(store.isHydrated()).toBe(true);
    expect(store.getState().cases).toEqual({});

    const persisted = (await readRawIdbRecord(idb, PROGRESS_RECORD_KEY)) as ProgressState;
    expect(persisted.cases).toEqual({});

    store.dispose();
  });

  it('QA re-verify #3: peer replace preserves aligned syncEpoch so subsequent updates from newly opened tab apply cleanly', async () => {
    const hub = createInProcessBroadcastHub();

    const tabA = createProgressStore({
      indexedDB: null,
      instanceId: 'tab-a',
      createBroadcastChannel: (name) => hub.createChannel(name),
    });
    await tabA.hydrate();

    const backup1 = JSON.stringify({
      schemaVersion: 1,
      cases: {
        'c-from-a': {
          caseId: 'c-from-a',
          status: 'nailed-it',
          maxLadderStep: 0,
          usedIhc: false,
          updatedAt: 100,
        },
      },
      settings: { difficultyFilter: 'all', activeCategory: 'mimics' },
    });
    await tabA.importBackupJson(backup1, { mode: 'replace' }); // tabA.syncEpoch = 1

    const tabC = createProgressStore({
      indexedDB: null,
      instanceId: 'tab-c',
      createBroadcastChannel: (name) => hub.createChannel(name),
    });
    await tabC.hydrate();

    const backup2 = JSON.stringify({
      schemaVersion: 1,
      cases: {
        'c-from-c': {
          caseId: 'c-from-c',
          status: 'review-again',
          maxLadderStep: 2,
          usedIhc: false,
          updatedAt: 200,
        },
      },
      settings: { difficultyFilter: 'core', activeCategory: 'papillary' },
    });
    await tabC.importBackupJson(backup2, { mode: 'replace' }); // tabC.syncEpoch = 1 -> tabA must stay at 1

    expect(Object.keys(tabA.getState().cases)).toEqual(['c-from-c']);

    await tabC.recordOutcome({
      caseId: 'c2',
      status: 'needed-hints',
      maxLadderStep: 3,
      usedIhc: true,
      updatedAt: 300,
    });

    expect(tabA.getState().cases['c2']?.status).toBe('needed-hints');
    expect(Object.keys(tabA.getState().cases).sort()).toEqual(['c-from-c', 'c2']);

    tabA.dispose();
    tabC.dispose();
  });
});

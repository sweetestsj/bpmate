import {
  createGenerationGuard,
  createInitialProgressState,
  isSafeNonCyclicPayload,
  mergeProgressStates,
  migrateProgressState,
  parseProgressBackup,
  recordCaseOutcome,
  serializeProgressBackup,
  updateSettings as applySettingsUpdate,
  validateProgressBackup,
  type AppSettings,
  type CaseProgress,
  type ProgressState,
  type RecordCaseOutcomeInput,
} from '../core';

export const PROGRESS_DB_NAME = 'bpmate-db';
export const PROGRESS_DB_VERSION = 1;
export const PROGRESS_STORE_NAME = 'progress';
export const PROGRESS_RECORD_KEY = 'v1';
export const PROGRESS_SYNC_CHANNEL = 'bpmate-progress-sync';
export const PROGRESS_STORAGE_FALLBACK_KEY = 'bpmate:progress-sync:v1';

export type StorageMode = 'indexeddb' | 'memory';
export type ImportBackupMode = 'merge' | 'replace';

export interface ImportBackupOptions {
  mode?: ImportBackupMode;
}

export type ImportBackupResult =
  | { ok: true; state: ProgressState }
  | { ok: false; errors: string[] };

export type RecordOutcomeInput = Omit<RecordCaseOutcomeInput, 'updatedAt'> & {
  updatedAt?: number;
};

export interface BroadcastMessageEventLike {
  data: unknown;
}

export interface BroadcastChannelLike {
  postMessage(message: unknown): void;
  close(): void;
  addEventListener?(
    type: 'message',
    listener: (event: BroadcastMessageEventLike) => void,
  ): void;
  removeEventListener?(
    type: 'message',
    listener: (event: BroadcastMessageEventLike) => void,
  ): void;
  onmessage?: ((event: BroadcastMessageEventLike) => void) | null;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface StorageEventLike {
  key: string | null;
  newValue: string | null;
}

export interface StorageEventWindowLike {
  addEventListener(type: 'storage', listener: (event: StorageEventLike) => void): void;
  removeEventListener(type: 'storage', listener: (event: StorageEventLike) => void): void;
}

export interface ProgressStoreOptions {
  dbName?: string;
  storeName?: string;
  recordKey?: string;
  channelName?: string;
  storageKey?: string;
  instanceId?: string;
  initialSettings?: Partial<AppSettings>;
  now?: () => number;
  indexedDB?: IDBFactory | null;
  createBroadcastChannel?: ((name: string) => BroadcastChannelLike) | null;
  windowTarget?: StorageEventWindowLike | null;
  localStorage?: StorageLike | null;
  onStorageWarning?: (error: unknown) => void;
}

export type ProgressStoreListener = (state: ProgressState, hydrated: boolean) => void;

export interface ProgressStore {
  hydrate(): Promise<ProgressState>;
  isHydrated(): boolean;
  getState(): ProgressState;
  getStorageMode(): StorageMode;
  getInstanceId(): string;
  subscribe(listener: ProgressStoreListener): () => void;
  recordOutcome(input: RecordOutcomeInput): Promise<ProgressState>;
  updateSettings(patch: Partial<AppSettings>): Promise<ProgressState>;
  exportBackupJson(): string;
  importBackupJson(raw: string, options?: ImportBackupOptions): Promise<ImportBackupResult>;
  flush(): Promise<void>;
  dispose(): void;
}

interface ProgressSyncEnvelope {
  type: 'progress-sync';
  schemaVersion: 1;
  instanceId: string;
  sentAt: number;
  seq: number;
  mode: ImportBackupMode;
  epoch: number;
  state: ProgressState;
}

let globalInstanceCounter = 0;

function createUniqueInstanceId(): string {
  globalInstanceCounter += 1;
  try {
    if (
      typeof globalThis.crypto !== 'undefined' &&
      typeof globalThis.crypto.randomUUID === 'function'
    ) {
      return `bpmate-${globalThis.crypto.randomUUID()}`;
    }
  } catch {
    // Fallback below
  }
  return `bpmate-${Date.now().toString(36)}-${globalInstanceCounter}-${Math.random()
    .toString(36)
    .slice(2, 10)}`;
}

function getSafeGlobalIndexedDb(): IDBFactory | null {
  try {
    if (typeof globalThis !== 'undefined' && globalThis.indexedDB) {
      return globalThis.indexedDB;
    }
  } catch {
    return null;
  }
  return null;
}

function getSafeGlobalLocalStorage(): StorageLike | null {
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function getSafeGlobalWindow(): StorageEventWindowLike | null {
  try {
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      return window as unknown as StorageEventWindowLike;
    }
  } catch {
    return null;
  }
  return null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function areCaseEntriesEqual(a: CaseProgress | undefined, b: CaseProgress | undefined): boolean {
  if (!a || !b) return a === b;
  return (
    a.caseId === b.caseId &&
    a.status === b.status &&
    a.maxLadderStep === b.maxLadderStep &&
    a.usedIhc === b.usedIhc &&
    a.updatedAt === b.updatedAt
  );
}

function areProgressStatesEqual(a: ProgressState, b: ProgressState): boolean {
  if (a === b) return true;
  if (
    a.schemaVersion !== b.schemaVersion ||
    a.settings.difficultyFilter !== b.settings.difficultyFilter ||
    a.settings.activeCategory !== b.settings.activeCategory
  ) {
    return false;
  }

  const aKeys = Object.keys(a.cases);
  const bKeys = Object.keys(b.cases);
  if (aKeys.length !== bKeys.length) {
    return false;
  }

  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b.cases, key)) {
      return false;
    }
    if (!areCaseEntriesEqual(a.cases[key], b.cases[key])) {
      return false;
    }
  }

  return true;
}

function cloneProgressState(state: ProgressState): ProgressState {
  const clonedCases: Record<string, CaseProgress> = {};
  for (const key of Object.keys(state.cases)) {
    if (!Object.prototype.hasOwnProperty.call(state.cases, key)) {
      continue;
    }
    const entry = state.cases[key];
    if (entry) {
      Object.defineProperty(clonedCases, key, {
        value: { ...entry },
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }

  return {
    schemaVersion: 1,
    cases: clonedCases,
    settings: {
      difficultyFilter: state.settings.difficultyFilter,
      activeCategory: state.settings.activeCategory,
    },
  };
}

interface ParsedSyncEnvelope {
  instanceId: string;
  mode: ImportBackupMode;
  epoch: number | undefined;
  state: ProgressState;
}

function parseSyncEnvelope(raw: unknown): ParsedSyncEnvelope | null {
  try {
    if (!isSafeNonCyclicPayload(raw) || !isPlainRecord(raw)) {
      return null;
    }
    if (raw.type !== 'progress-sync' || raw.schemaVersion !== 1) {
      return null;
    }
    if (typeof raw.instanceId !== 'string' || raw.instanceId.trim().length === 0) {
      return null;
    }

    let mode: ImportBackupMode = 'merge';
    if (raw.mode !== undefined) {
      if (raw.mode !== 'merge' && raw.mode !== 'replace') {
        return null;
      }
      mode = raw.mode;
    }

    let epoch: number | undefined;
    if (raw.epoch !== undefined) {
      if (
        typeof raw.epoch !== 'number' ||
        !Number.isInteger(raw.epoch) ||
        raw.epoch < 0
      ) {
        return null;
      }
      epoch = raw.epoch;
    }

    const validated = validateProgressBackup(raw.state);
    if (!validated.ok) {
      return null;
    }

    return {
      instanceId: raw.instanceId,
      mode,
      epoch,
      state: validated.value,
    };
  } catch {
    return null;
  }
}

export function createProgressStore(options: ProgressStoreOptions = {}): ProgressStore {
  const dbName = options.dbName ?? PROGRESS_DB_NAME;
  const storeName = options.storeName ?? PROGRESS_STORE_NAME;
  const recordKey = options.recordKey ?? PROGRESS_RECORD_KEY;
  const channelName = options.channelName ?? PROGRESS_SYNC_CHANNEL;
  const storageKey = options.storageKey ?? PROGRESS_STORAGE_FALLBACK_KEY;
  const instanceId =
    typeof options.instanceId === 'string' && options.instanceId.trim().length > 0
      ? options.instanceId.trim()
      : createUniqueInstanceId();
  const now = options.now ?? (() => Date.now());
  const warn = options.onStorageWarning;

  const idbFactory =
    options.indexedDB === undefined ? getSafeGlobalIndexedDb() : options.indexedDB;
  const storageFallback =
    options.localStorage === undefined ? getSafeGlobalLocalStorage() : options.localStorage;
  const windowTarget =
    options.windowTarget === undefined ? getSafeGlobalWindow() : options.windowTarget;

  const writeGuard = createGenerationGuard();
  const hydrateGuard = createGenerationGuard();
  const replaceGuard = createGenerationGuard();

  let state: ProgressState = createInitialProgressState(options.initialSettings);
  let hydrated = false;
  let disposed = false;
  let storageMode: StorageMode = idbFactory ? 'indexeddb' : 'memory';
  let dbHandle: IDBDatabase | null = null;
  let openDbPromise: Promise<IDBDatabase | null> | null = null;
  let latestHydratePromise: Promise<ProgressState> | null = null;
  let writeChain: Promise<void> = Promise.resolve();
  let pendingWritesCount = 0;
  let hasReadPersistedState = false;
  let readClaimedByHydrate = false;
  let syncEpoch = 0;
  let broadcastSeq = 0;

  const settingsTouched = {
    difficultyFilter: false,
    activeCategory: false,
  };

  const listeners = new Set<ProgressStoreListener>();

  let channel: BroadcastChannel | BroadcastChannelLike | null = null;
  let usingStorageFallback = false;

  function reportWarning(error: unknown): void {
    try {
      warn?.(error);
    } catch {
      // Never allow warning callbacks to break store execution
    }
  }

  function notifyListeners(): void {
    if (disposed) {
      return;
    }
    const snapshot = [...listeners];
    for (const listener of snapshot) {
      try {
        listener(state, hydrated);
      } catch (error) {
        reportWarning(error);
      }
    }
  }

  function mergePersistedWithMemory(persisted: ProgressState, inMemory: ProgressState): ProgressState {
    const mergedCases = mergeProgressStates(persisted, inMemory).cases;
    return {
      schemaVersion: 1,
      cases: mergedCases,
      settings: {
        difficultyFilter: settingsTouched.difficultyFilter
          ? inMemory.settings.difficultyFilter
          : persisted.settings.difficultyFilter,
        activeCategory: settingsTouched.activeCategory
          ? inMemory.settings.activeCategory
          : persisted.settings.activeCategory,
      },
    };
  }

  function closeDbHandle(): void {
    if (dbHandle) {
      try {
        dbHandle.close();
      } catch (error) {
        reportWarning(error);
      }
      dbHandle = null;
    }
    openDbPromise = null;
  }

  async function ensureDb(): Promise<IDBDatabase | null> {
    if (disposed || !idbFactory || storageMode === 'memory') {
      return null;
    }
    if (dbHandle) {
      return dbHandle;
    }
    if (openDbPromise) {
      return openDbPromise;
    }

    openDbPromise = new Promise<IDBDatabase | null>((resolve) => {
      let settled = false;
      const finish = (db: IDBDatabase | null) => {
        if (settled) return;
        settled = true;
        openDbPromise = null;
        resolve(db);
      };

      try {
        const request = idbFactory.open(dbName, PROGRESS_DB_VERSION);

        request.onupgradeneeded = () => {
          try {
            const upgradeDb = request.result;
            if (!upgradeDb.objectStoreNames.contains(storeName)) {
              upgradeDb.createObjectStore(storeName);
            }
          } catch (error) {
            reportWarning(error);
          }
        };

        request.onsuccess = () => {
          const opened = request.result;
          if (disposed) {
            try {
              opened.close();
            } catch {
              // Ignore close errors during disposal
            }
            finish(null);
            return;
          }

          opened.onversionchange = () => {
            if (dbHandle === opened) {
              dbHandle = null;
            }
            try {
              opened.close();
            } catch {
              // Ignore close errors
            }
          };

          opened.onclose = () => {
            if (dbHandle === opened) {
              dbHandle = null;
            }
          };

          dbHandle = opened;
          finish(opened);
        };

        request.onerror = () => {
          reportWarning(request.error);
          storageMode = 'memory';
          finish(null);
        };

        request.onblocked = () => {
          reportWarning(new Error('IndexedDB open blocked'));
          storageMode = 'memory';
          finish(null);
        };
      } catch (error) {
        reportWarning(error);
        storageMode = 'memory';
        finish(null);
      }
    });

    return openDbPromise;
  }

  async function readRawFromDb(): Promise<{ found: boolean; value: unknown }> {
    const db = await ensureDb();
    if (!db || disposed) {
      return { found: false, value: undefined };
    }

    const attemptRead = (targetDb: IDBDatabase): Promise<{ found: boolean; value: unknown }> =>
      new Promise((resolve, reject) => {
        try {
          const tx = targetDb.transaction(storeName, 'readonly');
          const store = tx.objectStore(storeName);
          const req = store.get(recordKey);

          req.onsuccess = () => {
            resolve({ found: req.result !== undefined, value: req.result });
          };
          req.onerror = () => {
            reject(req.error ?? new Error('IndexedDB read failed'));
          };
          tx.onabort = () => {
            reject(tx.error ?? new Error('IndexedDB read transaction aborted'));
          };
        } catch (error) {
          reject(error);
        }
      });

    try {
      return await attemptRead(db);
    } catch (error) {
      reportWarning(error);
      closeDbHandle();
      const reopened = await ensureDb();
      if (!reopened || disposed) {
        storageMode = 'memory';
        return { found: false, value: undefined };
      }
      try {
        return await attemptRead(reopened);
      } catch (retryError) {
        reportWarning(retryError);
        storageMode = 'memory';
        return { found: false, value: undefined };
      }
    }
  }

  async function putStateToDb(targetState: ProgressState): Promise<void> {
    const db = await ensureDb();
    if (!db || disposed) {
      return;
    }

    const payload = cloneProgressState(targetState);

    const attemptWrite = (targetDb: IDBDatabase): Promise<void> =>
      new Promise((resolve, reject) => {
        try {
          const tx = targetDb.transaction(storeName, 'readwrite');
          const store = tx.objectStore(storeName);
          const req = store.put(payload, recordKey);

          let settled = false;
          const done = () => {
            if (settled) return;
            settled = true;
            resolve();
          };
          const fail = (err: unknown) => {
            if (settled) return;
            settled = true;
            reject(err);
          };

          tx.oncomplete = done;
          req.onerror = () => fail(req.error ?? new Error('IndexedDB write failed'));
          tx.onerror = () => fail(tx.error ?? new Error('IndexedDB transaction failed'));
          tx.onabort = () => fail(tx.error ?? new Error('IndexedDB write aborted'));
        } catch (error) {
          reject(error);
        }
      });

    try {
      await attemptWrite(db);
    } catch (error) {
      reportWarning(error);
      closeDbHandle();
      const reopened = await ensureDb();
      if (!reopened || disposed) {
        storageMode = 'memory';
        return;
      }
      try {
        await attemptWrite(reopened);
      } catch (retryError) {
        reportWarning(retryError);
        storageMode = 'memory';
      }
    }
  }

  function scheduleDbWrite(
    targetState: ProgressState,
    gen: number,
    isReplace = false,
  ): Promise<void> {
    pendingWritesCount += 1;

    const run = async () => {
      try {
        if (disposed || !writeGuard.isCurrent(gen)) {
          return;
        }

        // If a non-replace write runs before hydrate() has started reading IDB,
        // merge pre-existing IDB cases & untouched settings first so nothing is lost.
        if (
          !isReplace &&
          replaceGuard.current() === 0 &&
          !hasReadPersistedState &&
          !readClaimedByHydrate &&
          idbFactory &&
          storageMode === 'indexeddb'
        ) {
          const replaceGenSnapshot = replaceGuard.current();
          const { found, value } = await readRawFromDb();

          if (disposed) {
            return;
          }
          if (replaceGuard.isCurrent(replaceGenSnapshot)) {
            if (found) {
              const migrated = migrateProgressState(value);
              const merged = mergePersistedWithMemory(migrated, state);
              if (!areProgressStatesEqual(state, merged)) {
                state = merged;
                notifyListeners();
              }
            }
            hasReadPersistedState = true;
          }
        }

        if (disposed || !writeGuard.isCurrent(gen)) {
          return;
        }

        // Persist the latest in-memory state (which includes any merged pre-existing IDB data).
        const latestStateToPersist = isReplace ? targetState : state;
        await putStateToDb(latestStateToPersist);
      } finally {
        pendingWritesCount = Math.max(0, pendingWritesCount - 1);
      }
    };

    const nextWrite = writeChain.then(run, run);
    writeChain = nextWrite;
    return nextWrite;
  }

  function broadcastState(nextState: ProgressState, mode: ImportBackupMode = 'merge'): void {
    if (disposed) {
      return;
    }
    const rawTs = now();
    const sentAt = Number.isFinite(rawTs) && rawTs >= 0 ? rawTs : 0;
    broadcastSeq += 1;

    const envelope: ProgressSyncEnvelope = {
      type: 'progress-sync',
      schemaVersion: 1,
      instanceId,
      sentAt,
      seq: broadcastSeq,
      mode,
      epoch: syncEpoch,
      state: cloneProgressState(nextState),
    };

    if (channel) {
      try {
        channel.postMessage(envelope);
        return;
      } catch (error) {
        reportWarning(error);
      }
    }

    if (usingStorageFallback && storageFallback) {
      try {
        storageFallback.setItem(storageKey, JSON.stringify(envelope));
      } catch (error) {
        reportWarning(error);
      }
    }
  }

  function handleIncomingSyncPayload(rawPayload: unknown): void {
    try {
      if (disposed) {
        return;
      }
      const parsed = parseSyncEnvelope(rawPayload);
      if (!parsed) {
        return;
      }
      // Ignore self-echoes to prevent infinite feedback loops
      if (parsed.instanceId === instanceId) {
        return;
      }

      if (parsed.mode === 'replace') {
        if (parsed.epoch !== undefined && parsed.epoch < syncEpoch) {
          return;
        }
        syncEpoch = Math.max(syncEpoch, parsed.epoch ?? syncEpoch);
        replaceGuard.next();
        hasReadPersistedState = true;
        settingsTouched.difficultyFilter = true;
        settingsTouched.activeCategory = true;

        const changed = !areProgressStatesEqual(state, parsed.state);
        const wGen = writeGuard.next();
        state = parsed.state;
        if (changed) {
          notifyListeners();
        }
        void scheduleDbWrite(parsed.state, wGen, true);
        return;
      }

      // Ignore stale-epoch merge messages sent before a cross-tab replace
      if (parsed.epoch !== undefined && parsed.epoch < syncEpoch) {
        return;
      }

      const merged = mergeProgressStates(state, parsed.state);
      if (areProgressStatesEqual(state, merged)) {
        return;
      }

      if (merged.settings.difficultyFilter !== state.settings.difficultyFilter) {
        settingsTouched.difficultyFilter = true;
      }
      if (merged.settings.activeCategory !== state.settings.activeCategory) {
        settingsTouched.activeCategory = true;
      }

      const wGen = writeGuard.next();
      state = merged;
      notifyListeners();
      void scheduleDbWrite(merged, wGen);
    } catch {
      // Fail-closed on hostile sync payloads
    }
  }

  const handleBroadcastMessage = (event: BroadcastMessageEventLike): void => {
    try {
      handleIncomingSyncPayload(event?.data);
    } catch {
      // Fail-closed on hostile BroadcastMessageEvent getters
    }
  };

  const handleStorageEvent = (event: StorageEventLike): void => {
    try {
      if (disposed || !event || event.key !== storageKey || typeof event.newValue !== 'string') {
        return;
      }
      const decoded: unknown = JSON.parse(event.newValue);
      handleIncomingSyncPayload(decoded);
    } catch {
      // Fail-closed on malformed storage payload
    }
  };

  function setupCrossTabSync(): void {
    if (options.createBroadcastChannel !== null) {
      try {
        if (typeof options.createBroadcastChannel === 'function') {
          channel = options.createBroadcastChannel(channelName);
        } else if (typeof globalThis.BroadcastChannel === 'function') {
          channel = new globalThis.BroadcastChannel(channelName);
        }
      } catch (error) {
        reportWarning(error);
        channel = null;
      }
    }

    if (channel) {
      if (typeof channel.addEventListener === 'function') {
        channel.addEventListener('message', handleBroadcastMessage);
      } else if ('onmessage' in channel) {
        (channel as BroadcastChannelLike).onmessage = handleBroadcastMessage;
      }
      return;
    }

    if (windowTarget && storageFallback) {
      usingStorageFallback = true;
      windowTarget.addEventListener('storage', handleStorageEvent);
    }
  }

  setupCrossTabSync();

  async function hydrate(): Promise<ProgressState> {
    if (disposed) {
      return state;
    }

    const hGen = hydrateGuard.next();
    const replaceGenAtStart = replaceGuard.current();
    const shouldDrainPriorWrites = pendingWritesCount > 0;

    if (!shouldDrainPriorWrites) {
      readClaimedByHydrate = true;
    }

    const runHydrate = async (): Promise<ProgressState> => {
      while (pendingWritesCount > 0) {
        await writeChain;
        if (disposed) {
          return state;
        }
        if (!hydrateGuard.isCurrent(hGen)) {
          if (latestHydratePromise && latestHydratePromise !== currentPromise) {
            return latestHydratePromise;
          }
          return state;
        }
      }

      if (!replaceGuard.isCurrent(replaceGenAtStart)) {
        const wasHydrated = hydrated;
        hydrated = true;
        if (latestHydratePromise === currentPromise) {
          latestHydratePromise = null;
        }
        if (!wasHydrated) {
          notifyListeners();
        }
        return state;
      }

      readClaimedByHydrate = true;

      const stateAtReadStart = state;
      const { found, value } = await readRawFromDb();

      if (disposed) {
        return state;
      }

      // If a newer hydrate() call superseded this one, wait for the latest hydrate()
      // so callers do not observe isHydrated() === false or stale data.
      if (!hydrateGuard.isCurrent(hGen)) {
        if (latestHydratePromise && latestHydratePromise !== currentPromise) {
          return latestHydratePromise;
        }
        return state;
      }

      const wasHydrated = hydrated;
      let stateChanged = false;

      // Only merge/apply IDB state if no destructive 'replace' occurred since hydrate() started.
      if (replaceGuard.isCurrent(replaceGenAtStart)) {
        hasReadPersistedState = true;
        if (found) {
          const isAlreadyValidV1 = validateProgressBackup(value).ok;
          const migrated = migrateProgressState(value);
          const hadInMemoryMutations = !areProgressStatesEqual(stateAtReadStart, state);

          const nextState = hadInMemoryMutations
            ? mergePersistedWithMemory(migrated, state)
            : migrated;

          if (!areProgressStatesEqual(state, nextState)) {
            state = nextState;
            stateChanged = true;
          }

          if (!isAlreadyValidV1 || hadInMemoryMutations) {
            const wGen = writeGuard.next();
            await scheduleDbWrite(nextState, wGen);
          }
        } else {
          const hadInMemoryMutations = !areProgressStatesEqual(stateAtReadStart, state);
          if (!hadInMemoryMutations) {
            const fallbackInitial = createInitialProgressState(options.initialSettings);
            if (!areProgressStatesEqual(state, fallbackInitial)) {
              state = fallbackInitial;
              stateChanged = true;
            }
          }
        }
      }

      hydrated = true;
      if (latestHydratePromise === currentPromise) {
        latestHydratePromise = null;
      }

      if (!wasHydrated || stateChanged) {
        notifyListeners();
      }

      return state;
    };

    const currentPromise = runHydrate();
    latestHydratePromise = currentPromise;
    return currentPromise;
  }

  async function recordOutcome(input: RecordOutcomeInput): Promise<ProgressState> {
    if (disposed) {
      return state;
    }

    const rawTs = input.updatedAt !== undefined ? input.updatedAt : now();
    const updatedAt = Number.isFinite(rawTs) && rawTs >= 0 ? rawTs : 0;

    const nextState = recordCaseOutcome(state, {
      ...input,
      updatedAt,
    });

    if (nextState === state || areProgressStatesEqual(state, nextState)) {
      return state;
    }

    const gen = writeGuard.next();
    state = nextState;
    notifyListeners();
    broadcastState(nextState, 'merge');
    await scheduleDbWrite(nextState, gen);

    return state;
  }

  async function updateSettings(patch: Partial<AppSettings>): Promise<ProgressState> {
    if (disposed) {
      return state;
    }

    const nextState = applySettingsUpdate(state, patch);
    if (nextState === state || areProgressStatesEqual(state, nextState)) {
      return state;
    }

    if (nextState.settings.difficultyFilter !== state.settings.difficultyFilter) {
      settingsTouched.difficultyFilter = true;
    }
    if (nextState.settings.activeCategory !== state.settings.activeCategory) {
      settingsTouched.activeCategory = true;
    }

    const gen = writeGuard.next();
    state = nextState;
    notifyListeners();
    broadcastState(nextState, 'merge');
    await scheduleDbWrite(nextState, gen);

    return state;
  }

  function exportBackupJson(): string {
    const ts = now();
    const exportedAt = Number.isFinite(ts) && ts >= 0 ? ts : undefined;
    return serializeProgressBackup(state, exportedAt);
  }

  async function importBackupJson(
    raw: string,
    importOptions: ImportBackupOptions = {},
  ): Promise<ImportBackupResult> {
    if (disposed) {
      return { ok: false, errors: ['Progress store has been disposed'] };
    }

    const parsed = parseProgressBackup(raw);
    if (!parsed.ok) {
      return parsed;
    }

    const mode: ImportBackupMode = importOptions.mode === 'replace' ? 'replace' : 'merge';
    const nextState =
      mode === 'replace' ? parsed.value : mergeProgressStates(state, parsed.value);

    const stateChanged = !areProgressStatesEqual(state, nextState);
    const shouldForceReplace = mode === 'replace' && (!hydrated || stateChanged || !hasReadPersistedState);
    if (!shouldForceReplace && !stateChanged) {
      return { ok: true, state };
    }

    if (mode === 'replace') {
      syncEpoch += 1;
      replaceGuard.next();
      hasReadPersistedState = true;
      settingsTouched.difficultyFilter = true;
      settingsTouched.activeCategory = true;
    } else {
      if (nextState.settings.difficultyFilter !== state.settings.difficultyFilter) {
        settingsTouched.difficultyFilter = true;
      }
      if (nextState.settings.activeCategory !== state.settings.activeCategory) {
        settingsTouched.activeCategory = true;
      }
    }

    const gen = writeGuard.next();
    state = nextState;
    if (stateChanged) {
      notifyListeners();
    }
    broadcastState(nextState, mode);
    await scheduleDbWrite(nextState, gen, mode === 'replace');

    return { ok: true, state };
  }

  function dispose(): void {
    if (disposed) {
      return;
    }
    disposed = true;
    writeGuard.invalidate();
    hydrateGuard.invalidate();
    replaceGuard.invalidate();
    latestHydratePromise = null;
    listeners.clear();

    if (channel) {
      try {
        if (typeof channel.removeEventListener === 'function') {
          channel.removeEventListener('message', handleBroadcastMessage);
        } else if ('onmessage' in channel) {
          (channel as BroadcastChannelLike).onmessage = null;
        }
        channel.close();
      } catch (error) {
        reportWarning(error);
      }
      channel = null;
    }

    if (usingStorageFallback && windowTarget) {
      try {
        windowTarget.removeEventListener('storage', handleStorageEvent);
      } catch (error) {
        reportWarning(error);
      }
      usingStorageFallback = false;
    }

    closeDbHandle();
  }

  return {
    hydrate,
    isHydrated: () => hydrated,
    getState: () => state,
    getStorageMode: () => storageMode,
    getInstanceId: () => instanceId,
    subscribe(listener: ProgressStoreListener): () => void {
      if (disposed) {
        return () => {};
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    recordOutcome,
    updateSettings,
    exportBackupJson,
    importBackupJson,
    flush: () => writeChain,
    dispose,
  };
}

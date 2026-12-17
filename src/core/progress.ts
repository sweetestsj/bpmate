import {
  isCaseOutcome,
  isCategoryId,
  isDifficultyFilter,
  isForbiddenKey,
  isSafeNonCyclicPayload,
  validateProgressBackup,
} from './schema';
import {
  DEFAULT_CATEGORY_ID,
  type AppSettings,
  type CaseOutcome,
  type CaseProgress,
  type ProgressState,
  type ValidationResult,
} from './types';

export const DEFAULT_APP_SETTINGS: Readonly<AppSettings> = {
  difficultyFilter: 'all',
  activeCategory: DEFAULT_CATEGORY_ID,
};

const OUTCOME_PRIORITY: Readonly<Record<CaseOutcome, number>> = {
  unseen: 0,
  'review-again': 1,
  'needed-hints': 2,
  'nailed-it': 3,
};

function clampLadderStepInt(step: number): number {
  if (!Number.isFinite(step)) {
    return 0;
  }
  const truncated = Math.trunc(step);
  if (truncated < 0) return 0;
  if (truncated > 4) return 4;
  return truncated;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getOwnCaseEntry(
  cases: Readonly<Record<string, CaseProgress>>,
  key: string,
): CaseProgress | undefined {
  if (isForbiddenKey(key) || !Object.prototype.hasOwnProperty.call(cases, key)) {
    return undefined;
  }
  return cases[key];
}

function setOwnCaseEntry(
  cases: Record<string, CaseProgress>,
  key: string,
  value: CaseProgress,
): void {
  if (isForbiddenKey(key) || isForbiddenKey(key.trim())) {
    return;
  }
  Object.defineProperty(cases, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export function createInitialProgressState(
  settingsPatch?: Partial<AppSettings>,
): ProgressState {
  const difficultyFilter =
    settingsPatch && isDifficultyFilter(settingsPatch.difficultyFilter)
      ? settingsPatch.difficultyFilter
      : DEFAULT_APP_SETTINGS.difficultyFilter;

  const activeCategory =
    settingsPatch && isCategoryId(settingsPatch.activeCategory)
      ? settingsPatch.activeCategory
      : DEFAULT_APP_SETTINGS.activeCategory;

  return {
    schemaVersion: 1,
    cases: {},
    settings: {
      difficultyFilter,
      activeCategory,
    },
  };
}

export interface RecordCaseOutcomeInput {
  caseId: string;
  status: CaseOutcome;
  maxLadderStep: number;
  usedIhc: boolean;
  updatedAt: number;
}

export function recordCaseOutcome(
  state: ProgressState,
  input: RecordCaseOutcomeInput,
): ProgressState {
  if (typeof input.caseId !== 'string') {
    return state;
  }
  const caseId = input.caseId.trim();
  if (
    caseId.length === 0 ||
    isForbiddenKey(input.caseId) ||
    isForbiddenKey(caseId)
  ) {
    return state;
  }
  if (!isCaseOutcome(input.status)) {
    return state;
  }
  if (!Number.isFinite(input.updatedAt) || input.updatedAt < 0) {
    return state;
  }

  const existing = getOwnCaseEntry(state.cases, caseId);

  if (existing && input.updatedAt < existing.updatedAt) {
    return state;
  }

  const nextEntry: CaseProgress = {
    caseId,
    status: input.status,
    maxLadderStep: clampLadderStepInt(input.maxLadderStep),
    usedIhc: Boolean(input.usedIhc),
    updatedAt: input.updatedAt,
  };

  const nextCases: Record<string, CaseProgress> = {};
  for (const key of Object.keys(state.cases)) {
    const entry = getOwnCaseEntry(state.cases, key);
    if (entry) {
      setOwnCaseEntry(nextCases, key, entry);
    }
  }
  setOwnCaseEntry(nextCases, caseId, nextEntry);

  return {
    schemaVersion: 1,
    cases: nextCases,
    settings: { ...state.settings },
  };
}

export function updateSettings(
  state: ProgressState,
  patch: Partial<AppSettings>,
): ProgressState {
  const nextDifficultyFilter =
    patch.difficultyFilter !== undefined && isDifficultyFilter(patch.difficultyFilter)
      ? patch.difficultyFilter
      : state.settings.difficultyFilter;

  const nextActiveCategory =
    patch.activeCategory !== undefined && isCategoryId(patch.activeCategory)
      ? patch.activeCategory
      : state.settings.activeCategory;

  if (
    nextDifficultyFilter === state.settings.difficultyFilter &&
    nextActiveCategory === state.settings.activeCategory
  ) {
    return state;
  }

  return {
    schemaVersion: 1,
    cases: state.cases,
    settings: {
      difficultyFilter: nextDifficultyFilter,
      activeCategory: nextActiveCategory,
    },
  };
}

function pickWinningCaseProgress(a: CaseProgress, b: CaseProgress): CaseProgress {
  if (a.updatedAt > b.updatedAt) return a;
  if (b.updatedAt > a.updatedAt) return b;

  const rankDiff = OUTCOME_PRIORITY[a.status] - OUTCOME_PRIORITY[b.status];
  if (rankDiff > 0) return a;
  if (rankDiff < 0) return b;

  if (a.maxLadderStep > b.maxLadderStep) return a;
  if (b.maxLadderStep > a.maxLadderStep) return b;

  if (a.usedIhc !== b.usedIhc) {
    return a.usedIhc ? b : a;
  }
  return a;
}

function maxCaseTimestamp(cases: Readonly<Record<string, CaseProgress>>): number {
  let maxTs = -1;
  for (const key of Object.keys(cases)) {
    const entry = getOwnCaseEntry(cases, key);
    if (entry && Number.isFinite(entry.updatedAt) && entry.updatedAt > maxTs) {
      maxTs = entry.updatedAt;
    }
  }
  return maxTs;
}

export function mergeProgressStates(
  local: ProgressState,
  incoming: ProgressState,
): ProgressState {
  const mergedCases: Record<string, CaseProgress> = {};
  const allKeys = new Set<string>([
    ...Object.keys(local.cases),
    ...Object.keys(incoming.cases),
  ]);

  const sortedKeys = [...allKeys].sort();
  for (const key of sortedKeys) {
    if (isForbiddenKey(key) || isForbiddenKey(key.trim())) {
      continue;
    }
    const localEntry = getOwnCaseEntry(local.cases, key);
    const incomingEntry = getOwnCaseEntry(incoming.cases, key);

    if (localEntry && incomingEntry) {
      setOwnCaseEntry(mergedCases, key, {
        ...pickWinningCaseProgress(localEntry, incomingEntry),
      });
    } else if (localEntry) {
      setOwnCaseEntry(mergedCases, key, { ...localEntry });
    } else if (incomingEntry) {
      setOwnCaseEntry(mergedCases, key, { ...incomingEntry });
    }
  }

  const localMaxTs = maxCaseTimestamp(local.cases);
  const incomingMaxTs = maxCaseTimestamp(incoming.cases);
  const winningSettings =
    localMaxTs > incomingMaxTs ? { ...local.settings } : { ...incoming.settings };

  return {
    schemaVersion: 1,
    cases: mergedCases,
    settings: winningSettings,
  };
}

function mapLegacyStatus(rawStatus: unknown): CaseOutcome {
  if (isCaseOutcome(rawStatus)) {
    return rawStatus;
  }
  if (typeof rawStatus !== 'string') {
    return 'unseen';
  }
  switch (rawStatus.trim().toLowerCase()) {
    case 'nailed':
    case 'nailed_it':
    case 'mastered':
    case 'completed':
    case 'done':
      return 'nailed-it';
    case 'hints':
    case 'used_hints':
    case 'needed_hints':
    case 'used-ihc':
      return 'needed-hints';
    case 'again':
    case 'review':
    case 'review_again':
    case 'missed':
      return 'review-again';
    default:
      return 'unseen';
  }
}

function sanitizeLegacyEntry(
  rawEntry: unknown,
  fallbackCaseId?: string,
): CaseProgress | null {
  if (!isPlainRecord(rawEntry)) {
    return null;
  }

  const rawId =
    typeof rawEntry.caseId === 'string'
      ? rawEntry.caseId
      : typeof rawEntry.id === 'string'
        ? rawEntry.id
        : fallbackCaseId;

  if (typeof rawId !== 'string') {
    return null;
  }
  const caseId = rawId.trim();
  if (
    caseId.length === 0 ||
    isForbiddenKey(rawId) ||
    isForbiddenKey(caseId)
  ) {
    return null;
  }

  const status = mapLegacyStatus(rawEntry.status ?? rawEntry.outcome);

  const rawStep =
    typeof rawEntry.maxLadderStep === 'number'
      ? rawEntry.maxLadderStep
      : typeof rawEntry.ladderStep === 'number'
        ? rawEntry.ladderStep
        : typeof rawEntry.step === 'number'
          ? rawEntry.step
          : 0;

  const usedIhc = Boolean(rawEntry.usedIhc ?? rawEntry.ihcUsed ?? false);

  const rawUpdatedAt = rawEntry.updatedAt;
  const updatedAt =
    typeof rawUpdatedAt === 'number' && Number.isFinite(rawUpdatedAt) && rawUpdatedAt >= 0
      ? rawUpdatedAt
      : 0;

  return {
    caseId,
    status,
    maxLadderStep: clampLadderStepInt(rawStep),
    usedIhc,
    updatedAt,
  };
}

export function migrateProgressState(raw: unknown): ProgressState {
  try {
    const base = createInitialProgressState();
    if (!isSafeNonCyclicPayload(raw)) {
      return base;
    }

    const validated = validateProgressBackup(raw);
    if (validated.ok) {
      return validated.value;
    }

    if (!isPlainRecord(raw)) {
      return base;
    }

    const source = isPlainRecord(raw.state) ? raw.state : raw;

    const rawSettings = isPlainRecord(source.settings) ? source.settings : source;
    const rawDifficulty = rawSettings.difficultyFilter ?? rawSettings.difficulty;
    const rawCategory = rawSettings.activeCategory ?? rawSettings.category;

    const settings: AppSettings = {
      difficultyFilter: isDifficultyFilter(rawDifficulty)
        ? rawDifficulty
        : base.settings.difficultyFilter,
      activeCategory: isCategoryId(rawCategory)
        ? rawCategory
        : base.settings.activeCategory,
    };

    const rawCasesContainer =
      source.cases ?? source.caseProgress ?? source.progress ?? {};
    const migratedCases: Record<string, CaseProgress> = {};

    if (Array.isArray(rawCasesContainer)) {
      for (const item of rawCasesContainer) {
        const sanitized = sanitizeLegacyEntry(item);
        if (sanitized) {
          const existing = getOwnCaseEntry(migratedCases, sanitized.caseId);
          setOwnCaseEntry(
            migratedCases,
            sanitized.caseId,
            existing ? pickWinningCaseProgress(existing, sanitized) : sanitized,
          );
        }
      }
    } else if (isPlainRecord(rawCasesContainer)) {
      for (const key of Object.keys(rawCasesContainer)) {
        if (isForbiddenKey(key) || isForbiddenKey(key.trim())) {
          continue;
        }
        const sanitized = sanitizeLegacyEntry(rawCasesContainer[key], key);
        if (sanitized) {
          const existing = getOwnCaseEntry(migratedCases, sanitized.caseId);
          setOwnCaseEntry(
            migratedCases,
            sanitized.caseId,
            existing ? pickWinningCaseProgress(existing, sanitized) : sanitized,
          );
        }
      }
    }

    return {
      schemaVersion: 1,
      cases: migratedCases,
      settings,
    };
  } catch {
    return createInitialProgressState();
  }
}

export function serializeProgressBackup(
  state: ProgressState,
  exportedAt?: number,
): string {
  const sortedCases: Record<string, CaseProgress> = {};
  const keys = Object.keys(state.cases).sort();

  for (const key of keys) {
    if (isForbiddenKey(key) || isForbiddenKey(key.trim())) {
      continue;
    }
    const entry = getOwnCaseEntry(state.cases, key);
    if (entry) {
      setOwnCaseEntry(sortedCases, key, {
        caseId: entry.caseId,
        status: entry.status,
        maxLadderStep: clampLadderStepInt(entry.maxLadderStep),
        usedIhc: Boolean(entry.usedIhc),
        updatedAt: Number.isFinite(entry.updatedAt) && entry.updatedAt >= 0 ? entry.updatedAt : 0,
      });
    }
  }

  const normalizedState: ProgressState = {
    schemaVersion: 1,
    cases: sortedCases,
    settings: {
      difficultyFilter: isDifficultyFilter(state.settings.difficultyFilter)
        ? state.settings.difficultyFilter
        : DEFAULT_APP_SETTINGS.difficultyFilter,
      activeCategory: isCategoryId(state.settings.activeCategory)
        ? state.settings.activeCategory
        : DEFAULT_APP_SETTINGS.activeCategory,
    },
  };

  if (exportedAt !== undefined && Number.isFinite(exportedAt) && exportedAt >= 0) {
    return JSON.stringify(
      {
        schemaVersion: 1,
        exportedAt,
        cases: normalizedState.cases,
        settings: normalizedState.settings,
      },
      null,
      2,
    );
  }

  return JSON.stringify(normalizedState, null, 2);
}

export function parseProgressBackup(raw: string): ValidationResult<ProgressState> {
  try {
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      return { ok: false, errors: ['Backup payload must be a non-empty JSON string'] };
    }
    const parsed: unknown = JSON.parse(raw);
    return validateProgressBackup(parsed);
  } catch {
    return { ok: false, errors: ['Invalid JSON in progress backup payload'] };
  }
}

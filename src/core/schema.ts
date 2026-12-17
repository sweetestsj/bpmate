import {
  CATEGORY_IDS,
  type AppSettings,
  type CaseClues,
  type CaseOutcome,
  type CaseProgress,
  type CaseReference,
  type CategoryId,
  type CategoryPack,
  type Differential,
  type Difficulty,
  type DifficultyFilter,
  type HeSlide,
  type IhcSlide,
  type PathologyCase,
  type ProgressState,
  type SlidePower,
  type ValidationResult,
} from './types';

const ALLOWED_CATEGORY_SET = new Set<string>(CATEGORY_IDS);
const ALLOWED_DIFFICULTY_SET = new Set<string>(['core', 'consult']);
const ALLOWED_DIFFICULTY_FILTER_SET = new Set<string>(['core', 'consult', 'all']);
const ALLOWED_POWER_SET = new Set<string>(['low', 'medium', 'high']);
const ALLOWED_OUTCOME_SET = new Set<string>([
  'unseen',
  'review-again',
  'needed-hints',
  'nailed-it',
]);

const FORBIDDEN_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);
const MAX_INSPECT_DEPTH = 64;

const OPEN_LICENSE_PATTERNS: readonly RegExp[] = [
  /^CC0(?:[- ](?:1\.0|UNIVERSAL))*$/,
  /^CC[- ]BY(?:[- ](?:1\.0|2\.0|2\.5|3\.0|4\.0)(?: (?:INTERNATIONAL|UNPORTED|GENERIC|US))?)?$/,
  /^CC[- ]BY[- ]SA(?:[- ](?:1\.0|2\.0|2\.5|3\.0|4\.0)(?: (?:INTERNATIONAL|UNPORTED|GENERIC|US))?)?$/,
  /^PUBLIC DOMAIN(?: (?:MARK|DEDICATION)(?: 1\.0)?)?$/,
  /^PD(?:[- ](?:OLD|US|SELF|AUTHOR|EXPIRED|1\.0))?$/,
];

export function isCategoryId(value: unknown): value is CategoryId {
  return typeof value === 'string' && ALLOWED_CATEGORY_SET.has(value);
}

export function isDifficulty(value: unknown): value is Difficulty {
  return typeof value === 'string' && ALLOWED_DIFFICULTY_SET.has(value);
}

export function isDifficultyFilter(value: unknown): value is DifficultyFilter {
  return typeof value === 'string' && ALLOWED_DIFFICULTY_FILTER_SET.has(value);
}

export function isSlidePower(value: unknown): value is SlidePower {
  return typeof value === 'string' && ALLOWED_POWER_SET.has(value);
}

export function isCaseOutcome(value: unknown): value is CaseOutcome {
  return typeof value === 'string' && ALLOWED_OUTCOME_SET.has(value);
}

export function isForbiddenKey(key: string): boolean {
  return FORBIDDEN_KEYS.has(key);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPositiveFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isNonNegativeFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function hasControlOrWhitespace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 32 || code === 127) {
      return true;
    }
  }
  return false;
}

function isValidHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || hasControlOrWhitespace(trimmed)) {
    return false;
  }
  return /^https?:\/\/(?:localhost|[a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::\d{1,5})?(?:[/?#].*)?$/i.test(
    trimmed,
  );
}

function isValidSlideUrl(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || hasControlOrWhitespace(trimmed)) {
    return false;
  }
  if (/^(?:javascript|vbscript|data):/i.test(trimmed)) {
    return false;
  }
  if (
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    /%(?:2e|2f|5c)/i.test(trimmed)
  ) {
    return false;
  }
  if (trimmed.startsWith('//')) {
    return false;
  }
  if (trimmed.startsWith('/') || trimmed.startsWith('./')) {
    const rest = trimmed.startsWith('./') ? trimmed.slice(2) : trimmed.slice(1);
    if (rest.length === 0 || rest.startsWith('/')) {
      return false;
    }
    const pathOnly = rest.split(/[?#]/, 1)[0] ?? '';
    const segments = pathOnly.split('/');
    for (const seg of segments) {
      if (seg === '.' || seg === '..') {
        return false;
      }
    }
    return true;
  }
  return isValidHttpUrl(trimmed);
}

function inspectStructureSafety(
  root: unknown,
  ancestors: WeakSet<object>,
  depth: number,
  errors: string[],
): boolean {
  if (depth > MAX_INSPECT_DEPTH) {
    errors.push(`Payload exceeds maximum nesting depth of ${MAX_INSPECT_DEPTH}`);
    return false;
  }
  if (typeof root !== 'object' || root === null) {
    return true;
  }
  if (ancestors.has(root)) {
    errors.push('Circular reference detected in payload');
    return false;
  }

  ancestors.add(root);
  try {
    if (Array.isArray(root)) {
      for (let i = 0; i < root.length; i += 1) {
        if (!inspectStructureSafety(root[i], ancestors, depth + 1, errors)) {
          return false;
        }
      }
    } else {
      const keys = Object.getOwnPropertyNames(root);
      for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i];
        if (key === undefined) {
          continue;
        }
        if (isForbiddenKey(key)) {
          errors.push(`Forbidden key "${key}" detected in payload`);
          return false;
        }
        const val = (root as Record<string, unknown>)[key];
        if (!inspectStructureSafety(val, ancestors, depth + 1, errors)) {
          return false;
        }
      }
    }
    return true;
  } finally {
    ancestors.delete(root);
  }
}

export function isSafeNonCyclicPayload(input: unknown): boolean {
  try {
    return inspectStructureSafety(input, new WeakSet<object>(), 0, []);
  } catch {
    return false;
  }
}

export function isAllowedOpenLicense(license: unknown): boolean {
  try {
    if (typeof license !== 'string') {
      return false;
    }
    const normalized = license.trim().toUpperCase().replace(/\s+/g, ' ');
    if (normalized.length === 0) {
      return false;
    }
    return OPEN_LICENSE_PATTERNS.some((pattern) => pattern.test(normalized));
  } catch {
    return false;
  }
}

function validateHeSlide(
  input: unknown,
  index: number,
  errors: string[],
): HeSlide | null {
  const prefix = `heSlides[${index}]`;
  if (!isPlainRecord(input)) {
    errors.push(`${prefix} must be an object`);
    return null;
  }

  const startErrors = errors.length;

  if (!isSlidePower(input.power)) {
    errors.push(`${prefix}.power must be one of: low, medium, high`);
  }
  if (
    input.magnificationLabel !== undefined &&
    !isNonEmptyString(input.magnificationLabel)
  ) {
    errors.push(`${prefix}.magnificationLabel must be a non-empty string when provided`);
  }
  if (!isValidSlideUrl(input.url)) {
    errors.push(`${prefix}.url must be a valid relative slide path or http(s) URL`);
  }
  if (!isPositiveFiniteNumber(input.width)) {
    errors.push(`${prefix}.width must be a positive finite number`);
  }
  if (!isPositiveFiniteNumber(input.height)) {
    errors.push(`${prefix}.height must be a positive finite number`);
  }
  if (!isNonEmptyString(input.attribution)) {
    errors.push(`${prefix}.attribution must be a non-empty string`);
  }
  if (!isAllowedOpenLicense(input.license)) {
    errors.push(`${prefix}.license must be an allowed open-access license (CC0, CC-BY, CC-BY-SA, Public Domain)`);
  }
  if (!isValidHttpUrl(input.sourceUrl)) {
    errors.push(`${prefix}.sourceUrl must be a valid http(s) URL`);
  }

  if (errors.length > startErrors) {
    return null;
  }

  const slide: HeSlide = {
    power: input.power as SlidePower,
    url: (input.url as string).trim(),
    width: input.width as number,
    height: input.height as number,
    attribution: (input.attribution as string).trim(),
    license: (input.license as string).trim(),
    sourceUrl: (input.sourceUrl as string).trim(),
  };

  if (typeof input.magnificationLabel === 'string') {
    slide.magnificationLabel = input.magnificationLabel.trim();
  }

  return slide;
}

function validateIhcSlide(
  input: unknown,
  index: number,
  errors: string[],
): IhcSlide | null {
  const prefix = `ihcSlides[${index}]`;
  if (!isPlainRecord(input)) {
    errors.push(`${prefix} must be an object`);
    return null;
  }

  const startErrors = errors.length;

  if (!isNonEmptyString(input.stain)) {
    errors.push(`${prefix}.stain must be a non-empty string`);
  }
  if (!isValidSlideUrl(input.url)) {
    errors.push(`${prefix}.url must be a valid relative slide path or http(s) URL`);
  }
  if (!isPositiveFiniteNumber(input.width)) {
    errors.push(`${prefix}.width must be a positive finite number`);
  }
  if (!isPositiveFiniteNumber(input.height)) {
    errors.push(`${prefix}.height must be a positive finite number`);
  }
  if (!isNonEmptyString(input.interpretation)) {
    errors.push(`${prefix}.interpretation must be a non-empty string`);
  }
  if (!isNonEmptyString(input.attribution)) {
    errors.push(`${prefix}.attribution must be a non-empty string`);
  }
  if (!isAllowedOpenLicense(input.license)) {
    errors.push(`${prefix}.license must be an allowed open-access license (CC0, CC-BY, CC-BY-SA, Public Domain)`);
  }
  if (!isValidHttpUrl(input.sourceUrl)) {
    errors.push(`${prefix}.sourceUrl must be a valid http(s) URL`);
  }

  if (errors.length > startErrors) {
    return null;
  }

  return {
    stain: (input.stain as string).trim(),
    url: (input.url as string).trim(),
    width: input.width as number,
    height: input.height as number,
    interpretation: (input.interpretation as string).trim(),
    attribution: (input.attribution as string).trim(),
    license: (input.license as string).trim(),
    sourceUrl: (input.sourceUrl as string).trim(),
  };
}

function validateCaseInternal(input: unknown, prefix = ''): ValidationResult<PathologyCase> {
  const label = prefix ? `${prefix}.` : '';
  if (!isPlainRecord(input)) {
    return { ok: false, errors: [`${prefix || 'Case'} must be an object`] };
  }

  const errors: string[] = [];

  if (!isNonEmptyString(input.id)) {
    errors.push(`${label}id must be a non-empty string`);
  } else if (isForbiddenKey(input.id) || isForbiddenKey(input.id.trim())) {
    errors.push(`${label}id cannot be a reserved prototype key`);
  }
  if (!isCategoryId(input.category)) {
    errors.push(`${label}category must be a valid CategoryId`);
  }
  if (!isDifficulty(input.difficulty)) {
    errors.push(`${label}difficulty must be "core" or "consult"`);
  }
  if (!isNonNegativeFiniteNumber(input.order)) {
    errors.push(`${label}order must be a non-negative finite number`);
  }
  if (!isNonEmptyString(input.clinicalStem)) {
    errors.push(`${label}clinicalStem must be a non-empty string`);
  }

  const validHeSlides: HeSlide[] = [];
  if (!Array.isArray(input.heSlides) || input.heSlides.length === 0) {
    errors.push(`${label}heSlides must be a non-empty array`);
  } else {
    for (let i = 0; i < input.heSlides.length; i += 1) {
      const slideErrors: string[] = [];
      const parsed = validateHeSlide(input.heSlides[i], i, slideErrors);
      if (parsed !== null) {
        validHeSlides.push(parsed);
      } else {
        for (const err of slideErrors) {
          errors.push(`${label}${err}`);
        }
      }
    }
  }

  const validIhcSlides: IhcSlide[] = [];
  if (!Array.isArray(input.ihcSlides)) {
    errors.push(`${label}ihcSlides must be an array`);
  } else {
    for (let i = 0; i < input.ihcSlides.length; i += 1) {
      const slideErrors: string[] = [];
      const parsed = validateIhcSlide(input.ihcSlides[i], i, slideErrors);
      if (parsed !== null) {
        validIhcSlides.push(parsed);
      } else {
        for (const err of slideErrors) {
          errors.push(`${label}${err}`);
        }
      }
    }
  }

  let validClues: CaseClues | null = null;
  if (!isPlainRecord(input.clues)) {
    errors.push(`${label}clues must be an object`);
  } else {
    const clueStartErrors = errors.length;
    if (!isNonEmptyString(input.clues.architecture)) {
      errors.push(`${label}clues.architecture must be a non-empty string`);
    }
    if (!isNonEmptyString(input.clues.cytology)) {
      errors.push(`${label}clues.cytology must be a non-empty string`);
    }
    if (errors.length === clueStartErrors) {
      validClues = {
        architecture: (input.clues.architecture as string).trim(),
        cytology: (input.clues.cytology as string).trim(),
      };
    }
  }

  if (!isNonEmptyString(input.diagnosis)) {
    errors.push(`${label}diagnosis must be a non-empty string`);
  }

  const validDifferentials: Differential[] = [];
  if (!Array.isArray(input.differentials)) {
    errors.push(`${label}differentials must be an array`);
  } else {
    for (let i = 0; i < input.differentials.length; i += 1) {
      const diff = input.differentials[i];
      if (!isPlainRecord(diff)) {
        errors.push(`${label}differentials[${i}] must be an object`);
        continue;
      }
      const diffErrorsStart = errors.length;
      if (!isNonEmptyString(diff.entity)) {
        errors.push(`${label}differentials[${i}].entity must be a non-empty string`);
      }
      if (!isNonEmptyString(diff.distinguishingFeatures)) {
        errors.push(
          `${label}differentials[${i}].distinguishingFeatures must be a non-empty string`,
        );
      }
      if (errors.length === diffErrorsStart) {
        validDifferentials.push({
          entity: (diff.entity as string).trim(),
          distinguishingFeatures: (diff.distinguishingFeatures as string).trim(),
        });
      }
    }
  }

  const validCriteria: string[] = [];
  if (!Array.isArray(input.criteria)) {
    errors.push(`${label}criteria must be an array`);
  } else {
    for (let i = 0; i < input.criteria.length; i += 1) {
      const item = input.criteria[i];
      if (!isNonEmptyString(item)) {
        errors.push(`${label}criteria[${i}] must be a non-empty string`);
      } else {
        validCriteria.push(item.trim());
      }
    }
  }

  if (!isNonEmptyString(input.signOutPearl)) {
    errors.push(`${label}signOutPearl must be a non-empty string`);
  }

  const validReferences: CaseReference[] = [];
  if (!Array.isArray(input.references)) {
    errors.push(`${label}references must be an array`);
  } else {
    for (let i = 0; i < input.references.length; i += 1) {
      const ref = input.references[i];
      if (!isPlainRecord(ref)) {
        errors.push(`${label}references[${i}] must be an object`);
        continue;
      }
      const refErrorsStart = errors.length;
      if (!isNonEmptyString(ref.citation)) {
        errors.push(`${label}references[${i}].citation must be a non-empty string`);
      }
      if (ref.url !== undefined && !isValidHttpUrl(ref.url)) {
        errors.push(`${label}references[${i}].url must be a valid http(s) URL when provided`);
      }
      if (errors.length === refErrorsStart) {
        const cleanRef: CaseReference = {
          citation: (ref.citation as string).trim(),
        };
        if (typeof ref.url === 'string') {
          cleanRef.url = ref.url.trim();
        }
        validReferences.push(cleanRef);
      }
    }
  }

  if (errors.length > 0 || validClues === null) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value: {
      id: (input.id as string).trim(),
      category: input.category as CategoryId,
      difficulty: input.difficulty as Difficulty,
      order: input.order as number,
      clinicalStem: (input.clinicalStem as string).trim(),
      heSlides: validHeSlides,
      ihcSlides: validIhcSlides,
      clues: validClues,
      diagnosis: (input.diagnosis as string).trim(),
      differentials: validDifferentials,
      criteria: validCriteria,
      signOutPearl: (input.signOutPearl as string).trim(),
      references: validReferences,
    },
  };
}

export function validateCase(input: unknown): ValidationResult<PathologyCase> {
  try {
    const safetyErrors: string[] = [];
    if (!inspectStructureSafety(input, new WeakSet<object>(), 0, safetyErrors)) {
      return { ok: false, errors: safetyErrors };
    }
    return validateCaseInternal(input);
  } catch {
    return { ok: false, errors: ['Malformed or unreadable case payload'] };
  }
}

export function validateCategoryPack(input: unknown): ValidationResult<CategoryPack> {
  try {
    const safetyErrors: string[] = [];
    if (!inspectStructureSafety(input, new WeakSet<object>(), 0, safetyErrors)) {
      return { ok: false, errors: safetyErrors };
    }
    if (!isPlainRecord(input)) {
      return { ok: false, errors: ['CategoryPack must be an object'] };
    }

    const errors: string[] = [];

    if (input.schemaVersion !== 1) {
      errors.push('schemaVersion must be 1');
    }
    if (!isCategoryId(input.category)) {
      errors.push('category must be a valid CategoryId');
    }
    if (!isNonEmptyString(input.title)) {
      errors.push('title must be a non-empty string');
    }
    if (!isNonEmptyString(input.updatedAt)) {
      errors.push('updatedAt must be a non-empty string');
    }

    const validCases: PathologyCase[] = [];
    if (!Array.isArray(input.cases)) {
      errors.push('cases must be an array');
    } else {
      const seenIds = new Set<string>();
      for (let i = 0; i < input.cases.length; i += 1) {
        const res = validateCaseInternal(input.cases[i], `cases[${i}]`);
        if (!res.ok) {
          errors.push(...res.errors);
          continue;
        }
        if (isCategoryId(input.category) && res.value.category !== input.category) {
          errors.push(
            `cases[${i}].category "${res.value.category}" does not match pack category "${input.category}"`,
          );
          continue;
        }
        if (seenIds.has(res.value.id)) {
          errors.push(`Duplicate case id "${res.value.id}" at cases[${i}]`);
          continue;
        }
        seenIds.add(res.value.id);
        validCases.push(res.value);
      }
    }

    if (errors.length > 0) {
      return { ok: false, errors };
    }

    return {
      ok: true,
      value: {
        schemaVersion: 1,
        category: input.category as CategoryId,
        title: (input.title as string).trim(),
        updatedAt: (input.updatedAt as string).trim(),
        cases: validCases,
      },
    };
  } catch {
    return { ok: false, errors: ['Malformed or unreadable category pack payload'] };
  }
}

export function validateProgressBackup(input: unknown): ValidationResult<ProgressState> {
  try {
    const safetyErrors: string[] = [];
    if (!inspectStructureSafety(input, new WeakSet<object>(), 0, safetyErrors)) {
      return { ok: false, errors: safetyErrors };
    }
    if (!isPlainRecord(input)) {
      return { ok: false, errors: ['Progress backup must be an object'] };
    }

    const errors: string[] = [];
    let stateCandidate: Record<string, unknown> = input;

    if ('state' in input) {
      if (input.schemaVersion !== 1) {
        errors.push('Backup envelope schemaVersion must be 1');
      }
      if (input.exportedAt !== undefined && !isNonNegativeFiniteNumber(input.exportedAt)) {
        errors.push('exportedAt must be a non-negative finite number when provided');
      }
      if (!isPlainRecord(input.state)) {
        errors.push('state must be an object');
        return { ok: false, errors };
      }
      stateCandidate = input.state;
    } else if (
      input.exportedAt !== undefined &&
      !isNonNegativeFiniteNumber(input.exportedAt)
    ) {
      errors.push('exportedAt must be a non-negative finite number when provided');
    }

    if (stateCandidate.schemaVersion !== 1) {
      errors.push('ProgressState.schemaVersion must be 1');
    }

    const validCases: Record<string, CaseProgress> = {};
    if (!isPlainRecord(stateCandidate.cases)) {
      errors.push('ProgressState.cases must be an object map');
    } else {
      const keys = Object.keys(stateCandidate.cases);
      for (const key of keys) {
        if (isForbiddenKey(key) || isForbiddenKey(key.trim()) || key.trim().length === 0) {
          errors.push(`Invalid case key "${key}" in cases map`);
          continue;
        }
        const entry = stateCandidate.cases[key];
        if (!isPlainRecord(entry)) {
          errors.push(`cases["${key}"] must be an object`);
          continue;
        }
        const entryErrorsStart = errors.length;
        if (
          !isNonEmptyString(entry.caseId) ||
          entry.caseId.trim() !== key ||
          isForbiddenKey(entry.caseId.trim())
        ) {
          errors.push(`cases["${key}"].caseId must be a non-empty string matching map key`);
        }
        if (!isCaseOutcome(entry.status)) {
          errors.push(
            `cases["${key}"].status must be one of: unseen, review-again, needed-hints, nailed-it`,
          );
        }
        if (
          typeof entry.maxLadderStep !== 'number' ||
          !Number.isInteger(entry.maxLadderStep) ||
          entry.maxLadderStep < 0 ||
          entry.maxLadderStep > 4
        ) {
          errors.push(`cases["${key}"].maxLadderStep must be an integer between 0 and 4`);
        }
        if (typeof entry.usedIhc !== 'boolean') {
          errors.push(`cases["${key}"].usedIhc must be a boolean`);
        }
        if (!isNonNegativeFiniteNumber(entry.updatedAt)) {
          errors.push(`cases["${key}"].updatedAt must be a non-negative finite number`);
        }
        if (errors.length === entryErrorsStart) {
          Object.defineProperty(validCases, key, {
            value: {
              caseId: key,
              status: entry.status as CaseOutcome,
              maxLadderStep: entry.maxLadderStep as number,
              usedIhc: entry.usedIhc as boolean,
              updatedAt: entry.updatedAt as number,
            },
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
      }
    }

    let validSettings: AppSettings | null = null;
    if (!isPlainRecord(stateCandidate.settings)) {
      errors.push('ProgressState.settings must be an object');
    } else {
      const settingsStart = errors.length;
      if (!isDifficultyFilter(stateCandidate.settings.difficultyFilter)) {
        errors.push('settings.difficultyFilter must be "core", "consult", or "all"');
      }
      if (!isCategoryId(stateCandidate.settings.activeCategory)) {
        errors.push('settings.activeCategory must be a valid CategoryId');
      }
      if (errors.length === settingsStart) {
        validSettings = {
          difficultyFilter: stateCandidate.settings.difficultyFilter as DifficultyFilter,
          activeCategory: stateCandidate.settings.activeCategory as CategoryId,
        };
      }
    }

    if (errors.length > 0 || validSettings === null) {
      return { ok: false, errors };
    }

    return {
      ok: true,
      value: {
        schemaVersion: 1,
        cases: validCases,
        settings: validSettings,
      },
    };
  } catch {
    return { ok: false, errors: ['Malformed or unreadable progress backup payload'] };
  }
}

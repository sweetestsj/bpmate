import { describe, expect, it } from 'vitest';
import {
  isAllowedOpenLicense,
  validateCase,
  validateCategoryPack,
  validateProgressBackup,
  type CategoryPack,
  type PathologyCase,
  type ProgressState,
} from '../../src/core';

function makeValidCase(overrides: Partial<PathologyCase> = {}): PathologyCase {
  return {
    id: 'mimics-001',
    category: 'mimics',
    difficulty: 'core',
    order: 1,
    clinicalStem: '46-year-old woman with screen-detected architectural distortion on mammography.',
    heSlides: [
      {
        power: 'low',
        magnificationLabel: '4x',
        url: '/slides/mimics-001-low.webp',
        width: 1600,
        height: 1200,
        attribution: 'Dr. Pathologist, Wikimedia Commons',
        license: 'CC-BY 4.0',
        sourceUrl: 'https://commons.wikimedia.org/wiki/File:Example_low.jpg',
      },
      {
        power: 'high',
        magnificationLabel: '20x',
        url: '/slides/mimics-001-high.webp',
        width: 1600,
        height: 1200,
        attribution: 'Dr. Pathologist, Wikimedia Commons',
        license: 'CC-BY-SA 4.0',
        sourceUrl: 'https://commons.wikimedia.org/wiki/File:Example_high.jpg',
      },
    ],
    ihcSlides: [
      {
        stain: 'p63',
        url: '/slides/mimics-001-p63.webp',
        width: 1200,
        height: 900,
        interpretation: 'Intact continuous myoepithelial nuclear rim surrounding compressed glands.',
        attribution: 'Dr. Pathologist, PMC OA',
        license: 'CC0 1.0',
        sourceUrl: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC123456/',
      },
    ],
    clues: {
      architecture: 'Lobulocentric proliferation with central hyalinized compression and peripheral open glands.',
      cytology: 'Bland uniform luminal cells with retained outer myoepithelial layer.',
    },
    diagnosis: 'Sclerosing adenosis',
    differentials: [
      {
        entity: 'Tubular carcinoma',
        distinguishingFeatures: 'Lacks myoepithelial cells and shows angulated open tubules infiltrating fat.',
      },
    ],
    criteria: [
      'Maintained lobulocentric architecture at low power',
      'Dual epithelial and myoepithelial cell population',
    ],
    signOutPearl: 'Always evaluate low-power lobular contour and confirm myoepithelium before diagnosing invasive carcinoma.',
    references: [
      {
        citation: 'WHO Classification of Breast Tumours, 5th ed. IARC; 2019.',
        url: 'https://publications.iarc.fr/581',
      },
    ],
    ...overrides,
  };
}

describe('isAllowedOpenLicense', () => {
  it('accepts CC0, CC-BY, CC-BY-SA, and Public Domain variants', () => {
    const allowed = [
      'CC0',
      'CC0 1.0',
      'CC0-1.0',
      'CC0 1.0 Universal',
      'CC-BY',
      'CC BY',
      'CC-BY 4.0',
      'CC-BY-4.0',
      'cc by 3.0',
      'CC-BY 4.0 International',
      'CC-BY-SA',
      'CC BY-SA 4.0',
      'CC-BY-SA-3.0 Unported',
      'Public Domain',
      'Public Domain Mark 1.0',
      'PD-old',
    ];
    for (const license of allowed) {
      expect(isAllowedOpenLicense(license)).toBe(true);
    }
  });

  it('rejects non-commercial, no-derivatives, proprietary, and malformed licenses', () => {
    const rejected: unknown[] = [
      'CC-BY-NC',
      'CC-BY-NC 4.0',
      'CC BY-NC-SA 4.0',
      'CC-BY-ND 4.0',
      'All Rights Reserved',
      'Copyright Elsevier',
      'Fair Use',
      '',
      '   ',
      null,
      undefined,
      42,
      {},
      [],
    ];
    for (const license of rejected) {
      expect(isAllowedOpenLicense(license)).toBe(false);
    }
  });
});

describe('validateCase', () => {
  it('accepts a valid case and strips unknown extraneous fields', () => {
    const valid = makeValidCase();
    const res = validateCase({ ...valid, extraField: 'ignored' });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.id).toBe('mimics-001');
      expect(res.value.heSlides).toHaveLength(2);
      expect('extraField' in res.value).toBe(false);
    }
  });

  it('never throws on null, undefined, primitives, cyclic objects, or throwing getters', () => {
    const cyclic: Record<string, unknown> = { id: 'cyc' };
    cyclic.self = cyclic;

    const cyclicSlides = makeValidCase() as unknown as Record<string, unknown>;
    (cyclicSlides.heSlides as unknown[]).push(cyclicSlides);

    const hostile = {};
    Object.defineProperty(hostile, 'id', {
      enumerable: true,
      get() {
        throw new Error('hostile getter');
      },
    });

    const malformedInputs: unknown[] = [
      null,
      undefined,
      123,
      'string',
      true,
      [],
      cyclic,
      cyclicSlides,
      hostile,
    ];

    for (const input of malformedInputs) {
      const res = validateCase(input);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.errors.length).toBeGreaterThan(0);
      }
    }
  });

  it('enforces non-empty heSlides, positive dimensions, open licenses, and valid URLs', () => {
    expect(validateCase(makeValidCase({ heSlides: [] })).ok).toBe(false);

    const badDim = makeValidCase();
    badDim.heSlides[0]!.width = 0;
    expect(validateCase(badDim).ok).toBe(false);

    const nanDim = makeValidCase();
    nanDim.heSlides[0]!.height = Number.NaN;
    expect(validateCase(nanDim).ok).toBe(false);

    const badLicense = makeValidCase();
    badLicense.heSlides[0]!.license = 'CC-BY-NC 4.0';
    expect(validateCase(badLicense).ok).toBe(false);

    const badIhcLicense = makeValidCase();
    badIhcLicense.ihcSlides[0]!.license = 'All Rights Reserved';
    expect(validateCase(badIhcLicense).ok).toBe(false);

    const badAttribution = makeValidCase();
    badAttribution.heSlides[0]!.attribution = '   ';
    expect(validateCase(badAttribution).ok).toBe(false);

    const badSourceUrl = makeValidCase();
    badSourceUrl.heSlides[0]!.sourceUrl = 'javascript:alert(1)';
    expect(validateCase(badSourceUrl).ok).toBe(false);

    const badSlideUrl = makeValidCase();
    badSlideUrl.heSlides[0]!.url = '/slides/../../etc/passwd';
    expect(validateCase(badSlideUrl).ok).toBe(false);
  });

  it('rejects prototype pollution keys and reserved prototype case IDs cleanly', () => {
    const polluted = JSON.parse(
      '{"id":"x","__proto__":{"polluted":true}}',
    ) as unknown;
    expect(validateCase(polluted).ok).toBe(false);

    const reservedIds = [
      '__proto__',
      ' __proto__ ',
      'constructor',
      ' constructor ',
      'prototype',
      ' prototype ',
    ];
    for (const id of reservedIds) {
      expect(validateCase(makeValidCase({ id })).ok).toBe(false);
    }
  });

  it('rejects backslash, encoded traversal, and protocol-relative slide URLs while allowing valid relative and https URLs', () => {
    const badUrls = [
      '/\\evil.com/x.webp',
      './\\evil.com/x.webp',
      '//evil.com/x.webp',
      './/evil.com/x.webp',
      '/slides/%2e%2e/etc/passwd',
      '/slides/%2E/secret.webp',
      '/slides/%2fetc/passwd',
      '/slides/%5cetc/passwd',
      '/slides/./x.webp',
      '/slides/../x.webp',
      'https://evil.com\\x.webp',
      '/',
      './',
    ];
    for (const url of badUrls) {
      const heCase = makeValidCase();
      heCase.heSlides[0]!.url = url;
      expect(validateCase(heCase).ok).toBe(false);

      const ihcCase = makeValidCase();
      ihcCase.ihcSlides[0]!.url = url;
      expect(validateCase(ihcCase).ok).toBe(false);
    }

    const relativeValid = makeValidCase();
    relativeValid.heSlides[0]!.url = './slides/mimics-001-low.webp';
    expect(validateCase(relativeValid).ok).toBe(true);
  });
});

describe('validateCategoryPack', () => {
  it('validates a well-formed category pack', () => {
    const pack: CategoryPack = {
      schemaVersion: 1,
      category: 'mimics',
      title: 'Benign Mimics of Malignancy',
      updatedAt: '2026-12-17T00:00:00Z',
      cases: [makeValidCase()],
    };
    const res = validateCategoryPack(pack);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.cases).toHaveLength(1);
    }
  });

  it('rejects wrong schemaVersion, category mismatch, and duplicate case IDs', () => {
    const wrongVersion = validateCategoryPack({
      schemaVersion: 2,
      category: 'mimics',
      title: 'Test',
      updatedAt: '2026-12-17T00:00:00Z',
      cases: [],
    });
    expect(wrongVersion.ok).toBe(false);

    const mismatch = validateCategoryPack({
      schemaVersion: 1,
      category: 'mimics',
      title: 'Test',
      updatedAt: '2026-12-17T00:00:00Z',
      cases: [makeValidCase({ category: 'papillary' })],
    });
    expect(mismatch.ok).toBe(false);

    const duplicate = validateCategoryPack({
      schemaVersion: 1,
      category: 'mimics',
      title: 'Test',
      updatedAt: '2026-12-17T00:00:00Z',
      cases: [makeValidCase({ id: 'dup-1', order: 1 }), makeValidCase({ id: 'dup-1', order: 2 })],
    });
    expect(duplicate.ok).toBe(false);

    const reservedInPack = validateCategoryPack({
      schemaVersion: 1,
      category: 'mimics',
      title: 'Test',
      updatedAt: '2026-12-17T00:00:00Z',
      cases: [makeValidCase({ id: ' __proto__ ', order: 1 })],
    });
    expect(reservedInPack.ok).toBe(false);
  });

  it('handles cyclic or null pack payloads without throwing', () => {
    const cyclicPack: Record<string, unknown> = {
      schemaVersion: 1,
      category: 'mimics',
      title: 'Cyclic',
      updatedAt: '2026-12-17',
    };
    cyclicPack.cases = [cyclicPack];

    expect(validateCategoryPack(cyclicPack).ok).toBe(false);
    expect(validateCategoryPack(null).ok).toBe(false);
    expect(validateCategoryPack(undefined).ok).toBe(false);
  });
});

describe('validateProgressBackup', () => {
  const validState: ProgressState = {
    schemaVersion: 1,
    cases: {
      'mimics-001': {
        caseId: 'mimics-001',
        status: 'nailed-it',
        maxLadderStep: 2,
        usedIhc: false,
        updatedAt: 1700000000000,
      },
    },
    settings: {
      difficultyFilter: 'core',
      activeCategory: 'mimics',
    },
  };

  it('accepts direct ProgressState and wrapped backup envelopes', () => {
    expect(validateProgressBackup(validState).ok).toBe(true);
    const wrapped = validateProgressBackup({
      schemaVersion: 1,
      exportedAt: 1700000001000,
      state: validState,
    });
    expect(wrapped.ok).toBe(true);
    if (wrapped.ok) {
      expect(wrapped.value.cases['mimics-001']?.status).toBe('nailed-it');
    }
  });

  it('fails closed on corrupted fields, key mismatches, cycles, and prototype pollution', () => {
    const keyMismatch = validateProgressBackup({
      ...validState,
      cases: {
        'mimics-001': {
          ...validState.cases['mimics-001']!,
          caseId: 'other-id',
        },
      },
    });
    expect(keyMismatch.ok).toBe(false);

    const badStep = validateProgressBackup({
      ...validState,
      cases: {
        'mimics-001': {
          ...validState.cases['mimics-001']!,
          maxLadderStep: 5,
        },
      },
    });
    expect(badStep.ok).toBe(false);

    const polluted = JSON.parse(
      '{"schemaVersion":1,"cases":{"__proto__":{"caseId":"__proto__","status":"nailed-it","maxLadderStep":1,"usedIhc":false,"updatedAt":1}},"settings":{"difficultyFilter":"all","activeCategory":"mimics"}}',
    ) as unknown;
    expect(validateProgressBackup(polluted).ok).toBe(false);

    const cyclic: Record<string, unknown> = { schemaVersion: 1 };
    cyclic.state = cyclic;
    expect(validateProgressBackup(cyclic).ok).toBe(false);
    expect(validateProgressBackup(null).ok).toBe(false);
    expect(validateProgressBackup('bad').ok).toBe(false);

    expect(
      validateProgressBackup({
        ...validState,
        exportedAt: 1700000000000,
      }).ok,
    ).toBe(true);
    for (const badExportedAt of [-1, Number.NaN, Number.POSITIVE_INFINITY, '170000']) {
      expect(
        validateProgressBackup({
          ...validState,
          exportedAt: badExportedAt,
        }).ok,
      ).toBe(false);
    }
  });
});

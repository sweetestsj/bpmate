import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { validatePacksDirectory } from '../../scripts/validate-packs';
import type { CategoryPack, PathologyCase } from '../../src/core';

const tempDirs: string[] = [];

function createTempWorkspace(): { publicDir: string; packsDir: string; slidesDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bpmate-pack-test-'));
  tempDirs.push(root);
  const publicDir = path.join(root, 'public');
  const packsDir = path.join(publicDir, 'packs');
  const slidesDir = path.join(publicDir, 'slides');
  fs.mkdirSync(packsDir, { recursive: true });
  fs.mkdirSync(slidesDir, { recursive: true });
  return { publicDir, packsDir, slidesDir };
}

function makeValidWebpVp8Bytes(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(30);
  buf.set([0x52, 0x49, 0x46, 0x46], 0);
  const view = new DataView(buf.buffer);
  view.setUint32(4, 22, true);
  buf.set([0x57, 0x45, 0x42, 0x50], 8);
  buf.set([0x56, 0x50, 0x38, 0x20], 12);
  view.setUint32(16, 10, true);
  buf[20] = 0x10;
  buf[23] = 0x9d;
  buf[24] = 0x01;
  buf[25] = 0x2a;
  view.setUint16(26, width & 0x3fff, true);
  view.setUint16(28, height & 0x3fff, true);
  return buf;
}

function makeValidPngBytes(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(29);
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(buf.buffer);
  view.setUint32(8, 13, false);
  buf.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  buf[24] = 8;
  buf[25] = 2;
  return buf;
}

function makeValidJpegBytes(width: number, height: number): Uint8Array {
  return new Uint8Array([
    0xff,
    0xd8,
    0xff,
    0xc0,
    0x00,
    0x0b,
    0x08,
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    0x03,
    0x01,
    0x22,
    0x00,
    0xff,
    0xd9,
  ]);
}

function makeSampleCase(overrides: Partial<PathologyCase> = {}): PathologyCase {
  return {
    id: 'mimics-001',
    category: 'mimics',
    difficulty: 'core',
    order: 1,
    clinicalStem: '48-year-old woman with screen-detected architectural distortion on mammography.',
    heSlides: [
      {
        power: 'low',
        magnificationLabel: '4x',
        url: '/slides/mimics-001-low.webp',
        width: 1200,
        height: 900,
        attribution: 'Nephron, Wikimedia Commons',
        license: 'CC-BY-SA 3.0',
        sourceUrl: 'https://commons.wikimedia.org/wiki/File:Sample_low.jpg',
      },
      {
        power: 'high',
        magnificationLabel: '20x',
        url: '/slides/mimics-001-high.jpg',
        width: 1000,
        height: 800,
        attribution: 'Yale Rosen, Wikimedia Commons',
        license: 'CC-BY 2.0',
        sourceUrl: 'https://commons.wikimedia.org/wiki/File:Sample_high.jpg',
      },
    ],
    ihcSlides: [
      {
        stain: 'p63',
        url: '/slides/mimics-001-p63.png',
        width: 800,
        height: 600,
        interpretation: 'Continuous nuclear myoepithelial staining.',
        attribution: 'PMC Open Access',
        license: 'CC0 1.0',
        sourceUrl: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC123456/',
      },
    ],
    clues: {
      architecture: 'Lobulocentric compressed glands.',
      cytology: 'Bland dual-layer epithelium.',
    },
    diagnosis: 'Sclerosing adenosis',
    differentials: [
      {
        entity: 'Tubular carcinoma',
        distinguishingFeatures: 'Lacks myoepithelial rim.',
      },
    ],
    criteria: ['Retained myoepithelial layer'],
    signOutPearl: 'Check lobular architecture at low power first.',
    references: [{ citation: 'WHO 5th Ed Breast Tumours' }],
    ...overrides,
  };
}

function makePack(category: CategoryPack['category'], cases: PathologyCase[]): CategoryPack {
  return {
    schemaVersion: 1,
    category,
    title: `Pack ${category}`,
    updatedAt: '2026-12-17T00:00:00Z',
    cases,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Tier 2 integration: validatePacksDirectory', () => {
  it('validates packs with real WebP, JPEG, and PNG headers within ±2px tolerance', () => {
    const { publicDir, packsDir, slidesDir } = createTempWorkspace();
    // Write WebP at 1201x899 (within ±2px of metadata 1200x900)
    fs.writeFileSync(path.join(slidesDir, 'mimics-001-low.webp'), makeValidWebpVp8Bytes(1201, 899));
    fs.writeFileSync(path.join(slidesDir, 'mimics-001-high.jpg'), makeValidJpegBytes(1000, 800));
    fs.writeFileSync(path.join(slidesDir, 'mimics-001-p63.png'), makeValidPngBytes(800, 600));

    fs.writeFileSync(
      path.join(packsDir, 'mimics.json'),
      JSON.stringify(makePack('mimics', [makeSampleCase()]), null, 2),
    );

    const report = validatePacksDirectory({ publicDir, packsDir });
    expect(report.ok).toBe(true);
    expect(report.packsChecked).toBe(1);
    expect(report.casesChecked).toBe(1);
    expect(report.slidesChecked).toBe(3);
    expect(report.errors).toEqual([]);
  });

  it('passes empty packsDir by default and fails when requireAll is true', () => {
    const { publicDir, packsDir } = createTempWorkspace();
    const defaultReport = validatePacksDirectory({ publicDir, packsDir });
    expect(defaultReport.ok).toBe(true);
    expect(defaultReport.packsChecked).toBe(0);

    const strictReport = validatePacksDirectory({ publicDir, packsDir, requireAll: true });
    expect(strictReport.ok).toBe(false);
    expect(strictReport.missingCategories).toHaveLength(6);
    expect(strictReport.errors.some((e) => e.includes('Missing required category pack'))).toBe(true);
  });

  it('fails closed on missing slide files, traversal URLs, bad licenses, spoilers, dimension mismatches, and cross-pack duplicate IDs', () => {
    const { publicDir, packsDir, slidesDir } = createTempWorkspace();
    // 450x450 image fails minDim >= 500
    fs.writeFileSync(path.join(slidesDir, 'small.webp'), makeValidWebpVp8Bytes(450, 450));
    // Mismatch image: metadata 1200x900 vs actual 800x600
    fs.writeFileSync(path.join(slidesDir, 'mismatch.webp'), makeValidWebpVp8Bytes(800, 600));
    // Corrupted file
    fs.writeFileSync(path.join(slidesDir, 'corrupt.webp'), Buffer.from('not-a-webp'));
    // Valid file for duplicate case test
    fs.writeFileSync(path.join(slidesDir, 'valid.webp'), makeValidWebpVp8Bytes(1000, 800));

    const badCase1 = makeSampleCase({
      id: 'shared-id',
      clinicalStem: 'Mammogram showing classic Sclerosing Adenosis lesion.',
      heSlides: [
        {
          power: 'low',
          url: '/slides/missing.webp',
          width: 1200,
          height: 900,
          attribution: 'Author',
          license: 'CC-BY 4.0',
          sourceUrl: 'https://commons.wikimedia.org/wiki/File:A.jpg',
        },
        {
          power: 'medium',
          url: '/slides/small.webp',
          width: 450,
          height: 450,
          attribution: 'Author',
          license: 'CC-BY-NC 4.0',
          sourceUrl: 'https://commons.wikimedia.org/wiki/File:B.jpg',
        },
        {
          power: 'high',
          url: '/slides/mismatch.webp',
          width: 1200,
          height: 900,
          attribution: 'Author',
          license: 'CC0',
          sourceUrl: 'https://commons.wikimedia.org/wiki/File:C.jpg',
        },
      ],
      ihcSlides: [
        {
          stain: 'p63',
          url: '/slides/corrupt.webp',
          width: 800,
          height: 600,
          interpretation: 'Positive',
          attribution: 'Author',
          license: 'CC0',
          sourceUrl: 'https://commons.wikimedia.org/wiki/File:D.jpg',
        },
      ],
    });

    // Write valid case on mimics + duplicate ID on papillary
    const validMimics = makeSampleCase({
      id: 'shared-id',
      heSlides: [
        {
          power: 'low',
          url: '/slides/valid.webp',
          width: 1000,
          height: 800,
          attribution: 'Author',
          license: 'CC0',
          sourceUrl: 'https://commons.wikimedia.org/wiki/File:Valid.jpg',
        },
      ],
      ihcSlides: [],
    });

    fs.writeFileSync(
      path.join(packsDir, 'mimics.json'),
      JSON.stringify(makePack('mimics', [validMimics])),
    );
    fs.writeFileSync(
      path.join(packsDir, 'papillary.json'),
      JSON.stringify(
        makePack('papillary', [
          {
            ...badCase1,
            category: 'papillary',
          },
        ]),
      ),
    );

    const report = validatePacksDirectory({ publicDir, packsDir });
    expect(report.ok).toBe(false);
    // Schema catches bad license on badCase1 before case-level checks on papillary,
    // so let's verify both license rejection and also run a valid-schema check for spoiler/missing/mismatch/dup!
    expect(report.errors.some((e) => e.includes('allowed open-access license'))).toBe(true);

    // Fix license in papillary so asset, spoiler, dimension, corruption, and duplicate checks all fire
    badCase1.heSlides[1]!.license = 'CC0';
    fs.writeFileSync(
      path.join(packsDir, 'papillary.json'),
      JSON.stringify(
        makePack('papillary', [
          {
            ...badCase1,
            category: 'papillary',
          },
        ]),
      ),
    );

    const report2 = validatePacksDirectory({ publicDir, packsDir });
    expect(report2.ok).toBe(false);
    const joined = report2.errors.join('\n');
    expect(joined).toContain('duplicate case ID across packs');
    expect(joined).toContain('clinicalStem leaks exact diagnosis');
    expect(joined).toContain('missing local slide asset');
    expect(joined).toContain('below minimum 500px');
    expect(joined).toContain('dimension mismatch');
    expect(joined).toContain('corrupted or unsupported image file');
  });

  it('rejects filename/category mismatches and non-slides asset paths', () => {
    const { publicDir, packsDir } = createTempWorkspace();
    const iconsDir = path.join(publicDir, 'icons');
    fs.mkdirSync(iconsDir, { recursive: true });
    fs.writeFileSync(path.join(iconsDir, 'icon.png'), makeValidPngBytes(600, 600));

    const caseWithNonSlidePath = makeSampleCase({
      heSlides: [
        {
          power: 'low',
          url: '/icons/icon.png',
          width: 600,
          height: 600,
          attribution: 'Author',
          license: 'CC0',
          sourceUrl: 'https://commons.wikimedia.org/wiki/File:Valid.jpg',
        },
      ],
      ihcSlides: [],
    });

    fs.writeFileSync(
      path.join(packsDir, 'wrong-name.json'),
      JSON.stringify(makePack('mimics', [caseWithNonSlidePath])),
    );

    const report = validatePacksDirectory({ publicDir, packsDir });
    expect(report.ok).toBe(false);
    const joined = report.errors.join('\n');
    expect(joined).toContain('pack filename must match pack.category');
    expect(joined).toContain('must live under /slides/');
  });

  it('rejects a symlinked public/slides directory that escapes publicDir', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bpmate-symlink-escape-'));
    tempDirs.push(root);
    const outsideDir = path.join(root, 'outside');
    const publicDir = path.join(root, 'public');
    const packsDir = path.join(publicDir, 'packs');
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.mkdirSync(packsDir, { recursive: true });
    fs.writeFileSync(path.join(outsideDir, 'leak.webp'), makeValidWebpVp8Bytes(1000, 800));

    // Symlink public/slides -> ../outside
    fs.symlinkSync(outsideDir, path.join(publicDir, 'slides'), 'dir');

    const escapingCase = makeSampleCase({
      heSlides: [
        {
          power: 'low',
          url: '/slides/leak.webp',
          width: 1000,
          height: 800,
          attribution: 'Author',
          license: 'CC0',
          sourceUrl: 'https://commons.wikimedia.org/wiki/File:Leak.jpg',
        },
      ],
      ihcSlides: [],
    });

    fs.writeFileSync(
      path.join(packsDir, 'mimics.json'),
      JSON.stringify(makePack('mimics', [escapingCase])),
    );

    const report = validatePacksDirectory({ publicDir, packsDir });
    expect(report.ok).toBe(false);
    const joined = report.errors.join('\n');
    expect(joined).toContain('resolves outside public directory');
    expect(joined).toContain('escapes public root');
  });
});

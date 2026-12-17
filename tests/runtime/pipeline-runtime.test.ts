import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CATEGORIES, type CategoryPack } from '../../src/core';
import { hasDiagnosisSpoiler } from '../../scripts/validate-packs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const TSX_BIN = path.join(REPO_ROOT, 'node_modules', '.bin', 'tsx');
const VALIDATE_PACKS_SCRIPT = path.join(REPO_ROOT, 'scripts', 'validate-packs.ts');
const SPLIT_PANELS_SCRIPT = path.join(REPO_ROOT, 'scripts', 'pipeline', 'split_panels.py');
const OPTIMIZE_SLIDE_SCRIPT = path.join(REPO_ROOT, 'scripts', 'pipeline', 'optimize_slide.py');

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Tier 3 real-runtime: validate-packs CLI & Python split+optimize round-trip', () => {
  it('runs scripts/validate-packs.ts --require-all CLI cleanly against populated repo public/ with zero orphaned slides', () => {
    const packsDir = path.join(REPO_ROOT, 'public', 'packs');
    const slidesDir = path.join(REPO_ROOT, 'public', 'slides');
    const hasAllSix =
      fs.existsSync(packsDir) &&
      CATEGORIES.every((c) => fs.existsSync(path.join(packsDir, `${c.id}.json`)));
    expect(hasAllSix).toBe(true);

    const stdout = execFileSync(TSX_BIN, [VALIDATE_PACKS_SCRIPT, '--require-all', '--json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    const parsed = JSON.parse(stdout) as {
      ok: boolean;
      packsChecked: number;
      casesChecked: number;
      slidesChecked: number;
      missingCategories: string[];
      errors: string[];
    };
    expect(parsed.ok).toBe(true);
    expect(parsed.packsChecked).toBe(6);
    expect(parsed.casesChecked).toBeGreaterThanOrEqual(40);
    expect(parsed.slidesChecked).toBeGreaterThanOrEqual(120);
    expect(parsed.missingCategories).toEqual([]);
    expect(parsed.errors).toEqual([]);

    const referencedSlideUrls = new Set<string>();
    for (const cat of CATEGORIES) {
      const pack = JSON.parse(
        fs.readFileSync(path.join(packsDir, `${cat.id}.json`), 'utf8'),
      ) as CategoryPack;
      expect(pack.cases.some((c) => c.difficulty === 'core')).toBe(true);
      expect(pack.cases.some((c) => c.difficulty === 'consult')).toBe(true);
      for (const c of pack.cases) {
        for (const s of [...c.heSlides, ...c.ihcSlides]) {
          referencedSlideUrls.add(s.url);
          expect(hasDiagnosisSpoiler(s.attribution, c.diagnosis)).toBe(false);
        }
        for (const ihc of c.ihcSlides) {
          expect(ihc.stain).not.toMatch(
            /(?:1\+|2\+|3\+|amplified|non-amplified|positive|negative|loss)/i,
          );
        }
      }
    }

    const diskSlideUrls = new Set<string>();
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile()) {
          diskSlideUrls.add(`/${path.relative(path.join(REPO_ROOT, 'public'), full)}`);
        }
      }
    };
    walk(slidesDir);
    expect([...diskSlideUrls].filter((u) => !referencedSlideUrls.has(u))).toEqual([]);
  });

  it(
    'round-trips a generated 2x2 composite PNG through split_panels.py -> optimize_slide.py -> validate-packs.ts CLI',
    () => {
    const workspace = makeTempDir('bpmate-rt-pipeline-');
    const compositePath = path.join(workspace, 'composite_2x2.png');
    const splitDir = path.join(workspace, 'split');
    const publicDir = path.join(workspace, 'public');
    const packsDir = path.join(publicDir, 'packs');
    const slidesDir = path.join(publicDir, 'slides');
    fs.mkdirSync(packsDir, { recursive: true });
    fs.mkdirSync(slidesDir, { recursive: true });

    // 1. Generate a crisp 1220x1220 2x2 composite PNG with 20px white gutters and top corner labels A/B/C/D
    execFileSync(
      'python3',
      [
        '-c',
        `
from PIL import Image, ImageDraw
panel = 600
gutter = 20
canvas = Image.new('RGB', (panel * 2 + gutter, panel * 2 + gutter), (255, 255, 255))
for r in range(2):
    for c in range(2):
        sub = Image.new('RGB', (panel, panel), (242, 232, 238))
        d = ImageDraw.Draw(sub)
        for y in range(60, panel - 24, 24):
            for x in range(24, panel - 24, 24):
                d.ellipse((x - 5, y - 5, x + 5, y + 5), fill=(115, 48, 136), outline=(60, 22, 84))
        d.rectangle((0, 0, 48, 38), fill=(15, 15, 15))
        canvas.paste(sub, (c * (panel + gutter), r * (panel + gutter)))
canvas.save(${JSON.stringify(compositePath)}, format='PNG')
        `,
      ],
      { cwd: REPO_ROOT },
    );

    // 2. Run split_panels.py CLI with --grid 2x2 --crop-corner-pct 0.08
    const splitStdout = execFileSync(
      'python3',
      [
        SPLIT_PANELS_SCRIPT,
        compositePath,
        '--out-dir',
        splitDir,
        '--grid',
        '2x2',
        '--crop-corner-pct',
        '0.08',
      ],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    const splitReport = JSON.parse(splitStdout) as {
      ok: boolean;
      panel_count: number;
      panels: Array<{ label: string; width: number; height: number; path: string }>;
    };
    expect(splitReport.ok).toBe(true);
    expect(splitReport.panel_count).toBe(4);

    // 3. Optimize all 4 split PNG panels into public/slides/*.webp via optimize_slide.py CLI
    const webpMeta: Array<{ url: string; width: number; height: number }> = [];
    for (const panel of splitReport.panels) {
      const slideFilename = `mimics-001-${panel.label.toLowerCase()}.webp`;
      const outPath = path.join(slidesDir, slideFilename);
      const optStdout = execFileSync(
        'python3',
        [OPTIMIZE_SLIDE_SCRIPT, panel.path, outPath],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      const optReport = JSON.parse(optStdout) as {
        ok: boolean;
        width: number;
        height: number;
        bytes: number;
        sharpness: number;
        sha256: string;
      };
      expect(optReport.ok).toBe(true);
      expect(optReport.width).toBeGreaterThanOrEqual(500);
      expect(optReport.height).toBeGreaterThanOrEqual(500);
      expect(optReport.bytes).toBeGreaterThan(0);
      expect(optReport.sha256).toHaveLength(64);
      webpMeta.push({
        url: `/slides/${slideFilename}`,
        width: optReport.width,
        height: optReport.height,
      });
    }

    // 4. Write a real CategoryPack JSON referencing the 4 WebP slides and run validate-packs.ts CLI
    const pack: CategoryPack = {
      schemaVersion: 1,
      category: 'mimics',
      title: 'Benign Mimics of Malignancy',
      updatedAt: '2026-12-17T00:00:00Z',
      cases: [
        {
          id: 'mimics-001',
          category: 'mimics',
          difficulty: 'core',
          order: 1,
          clinicalStem: '47-year-old woman with screen-detected architectural distortion.',
          heSlides: [
            {
              power: 'low',
              magnificationLabel: '4x',
              url: webpMeta[0]!.url,
              width: webpMeta[0]!.width,
              height: webpMeta[0]!.height,
              attribution: 'Nephron, Wikimedia Commons',
              license: 'CC-BY-SA 3.0',
              sourceUrl: 'https://commons.wikimedia.org/wiki/File:Sample.jpg',
            },
            {
              power: 'medium',
              magnificationLabel: '10x',
              url: webpMeta[1]!.url,
              width: webpMeta[1]!.width,
              height: webpMeta[1]!.height,
              attribution: 'Nephron, Wikimedia Commons',
              license: 'CC-BY-SA 3.0',
              sourceUrl: 'https://commons.wikimedia.org/wiki/File:Sample.jpg',
            },
            {
              power: 'high',
              magnificationLabel: '20x',
              url: webpMeta[2]!.url,
              width: webpMeta[2]!.width,
              height: webpMeta[2]!.height,
              attribution: 'Nephron, Wikimedia Commons',
              license: 'CC-BY-SA 3.0',
              sourceUrl: 'https://commons.wikimedia.org/wiki/File:Sample.jpg',
            },
          ],
          ihcSlides: [
            {
              stain: 'p63',
              url: webpMeta[3]!.url,
              width: webpMeta[3]!.width,
              height: webpMeta[3]!.height,
              interpretation: 'Continuous nuclear staining of myoepithelial cells.',
              attribution: 'Nephron, Wikimedia Commons',
              license: 'CC-BY-SA 3.0',
              sourceUrl: 'https://commons.wikimedia.org/wiki/File:Sample.jpg',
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
              distinguishingFeatures: 'Lacks myoepithelial layer.',
            },
          ],
          criteria: ['Retained myoepithelial rim'],
          signOutPearl: 'Always inspect low-power lobular contour.',
          references: [{ citation: 'WHO 5th Ed Breast Tumours' }],
        },
      ],
    };
    fs.writeFileSync(path.join(packsDir, 'mimics.json'), JSON.stringify(pack, null, 2));

    const valStdout = execFileSync(
      TSX_BIN,
      [VALIDATE_PACKS_SCRIPT, '--public-dir', publicDir, '--packs-dir', packsDir, '--json'],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    const valReport = JSON.parse(valStdout) as {
      ok: boolean;
      packsChecked: number;
      casesChecked: number;
      slidesChecked: number;
      errors: string[];
    };
    expect(valReport.ok).toBe(true);
    expect(valReport.packsChecked).toBe(1);
    expect(valReport.casesChecked).toBe(1);
    expect(valReport.slidesChecked).toBe(4);
    expect(valReport.errors).toEqual([]);

    // 5. Verify invalid fixture fails non-zero
    fs.writeFileSync(path.join(slidesDir, 'mimics-001-a.webp'), 'corrupt');
    let badExit = 0;
    try {
      execFileSync(
        TSX_BIN,
        [VALIDATE_PACKS_SCRIPT, '--public-dir', publicDir, '--packs-dir', packsDir],
        { cwd: REPO_ROOT, encoding: 'utf8', stdio: 'pipe' },
      );
    } catch (err) {
      badExit = (err as { status?: number }).status ?? 1;
    }
    expect(badExit).not.toBe(0);
    },
    15_000,
  );

  it('verifies CI workflow wires validate:packs -- --require-all and test:pipeline', () => {
    const ciYaml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
    expect(ciYaml).toContain('npm run validate:packs -- --require-all');
    expect(ciYaml).toContain('npm run test:pipeline');
    expect(ciYaml).toContain('scripts/pipeline/requirements.txt');
  });
});

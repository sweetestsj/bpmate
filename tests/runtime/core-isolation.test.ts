import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as core from '../../src/core';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const VITE_BIN = path.join(REPO_ROOT, 'node_modules', '.bin', 'vite');
const CORE_DIR = path.join(REPO_ROOT, 'src', 'core');

const FORBIDDEN_GLOBALS_PATTERN =
  /\b(window|document|navigator|localStorage|sessionStorage|indexedDB|caches|fetch|XMLHttpRequest|BroadcastChannel|setTimeout|setInterval|requestAnimationFrame|Date\.now|Math\.random|react)\b/;

describe('Tier 3 real-runtime verification: core isolation & PWA build config', () => {
  it('verifies src/core modules contain zero DOM, storage, network, or timer dependencies', () => {
    const files = fs
      .readdirSync(CORE_DIR)
      .filter((name) => name.endsWith('.ts'))
      .sort();

    expect(files).toEqual([
      'generation.ts',
      'index.ts',
      'ladder.ts',
      'navigation.ts',
      'progress.ts',
      'schema.ts',
      'types.ts',
      'viewport.ts',
    ]);

    for (const file of files) {
      const content = fs.readFileSync(path.join(CORE_DIR, file), 'utf8');
      expect(content).not.toMatch(FORBIDDEN_GLOBALS_PATTERN);
      expect(content).not.toMatch(/from\s+['"](?:react|node:|..\/storage|..\/ui)/);
    }
  });

  it('executes an end-to-end pure core workflow in Node runtime without browser globals', () => {
    const rawPack = {
      schemaVersion: 1,
      category: 'mimics',
      title: 'Benign Mimics',
      updatedAt: '2026-12-17T00:00:00Z',
      cases: [
        {
          id: 'mimics-01',
          category: 'mimics',
          difficulty: 'core',
          order: 1,
          clinicalStem: 'Screen-detected distortion in a 48-year-old woman.',
          heSlides: [
            {
              power: 'low',
              url: '/slides/mimics-01-low.webp',
              width: 1600,
              height: 1200,
              attribution: 'Wikimedia Contributor',
              license: 'CC-BY 4.0',
              sourceUrl: 'https://commons.wikimedia.org/wiki/File:Sample.jpg',
            },
          ],
          ihcSlides: [
            {
              stain: 'SMMHC',
              url: '/slides/mimics-01-smmhc.webp',
              width: 1200,
              height: 900,
              interpretation: 'Continuous myoepithelial rim retained.',
              attribution: 'Wikimedia Contributor',
              license: 'CC0',
              sourceUrl: 'https://commons.wikimedia.org/wiki/File:Sample_ihc.jpg',
            },
          ],
          clues: {
            architecture: 'Lobulocentric compressed tubules.',
            cytology: 'Bland dual-cell layer.',
          },
          diagnosis: 'Sclerosing adenosis',
          differentials: [
            {
              entity: 'Invasive carcinoma NST',
              distinguishingFeatures: 'Lacks myoepithelium.',
            },
          ],
          criteria: ['Retained myoepithelial layer'],
          signOutPearl: 'Confirm myoepithelium on compressed adenosis.',
          references: [{ citation: 'WHO 5th Ed Breast Tumours' }],
        },
      ],
    };

    const validated = core.validateCategoryPack(rawPack);
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    const filtered = core.filterCasesByDifficulty(validated.value.cases, 'core');
    expect(filtered).toHaveLength(1);

    let ladder = core.createLadderState();
    expect(core.isIhcVisible(ladder)).toBe(false);
    ladder = core.unlockToStep(ladder, 3);
    expect(core.isIhcVisible(ladder)).toBe(true);
    expect(core.isDiagnosisVisible(ladder)).toBe(false);
    ladder = core.advanceLadder(ladder);
    expect(core.isDiagnosisVisible(ladder)).toBe(true);

    const guard = core.createGenerationGuard();
    const g = guard.next();
    expect(guard.isCurrent(g)).toBe(true);

    const zoomed = core.doubleTapToggle(
      core.createViewportTransform(),
      { x: 200, y: 150 },
      { width: 400, height: 300 },
    );
    expect(core.transformSignature(zoomed)).not.toBe('1.0000:0.00:0.00');

    const progress = core.recordCaseOutcome(core.createInitialProgressState(), {
      caseId: filtered[0]!.id,
      status: 'needed-hints',
      maxLadderStep: ladder.maxStepReached,
      usedIhc: core.isIhcVisible(ladder),
      updatedAt: 1700000000000,
    });

    const json = core.serializeProgressBackup(progress, 1700000001000);
    const restored = core.parseProgressBackup(json);
    expect(restored.ok).toBe(true);
    if (restored.ok) {
      expect(restored.value).toEqual(progress);
    }
  });

  it(
    'verifies vite.config.ts and real VitePWA build produce app-shell-only precaching excluding slides/ and packs/',
    async () => {
      const viteConfig = fs.readFileSync(path.join(REPO_ROOT, 'vite.config.ts'), 'utf8');
      expect(viteConfig).toContain("name: 'BPMate'");
      expect(viteConfig).toContain("theme_color: '#121316'");
      expect(viteConfig).toContain("background_color: '#121316'");
      expect(viteConfig).toContain("display: 'standalone'");
      expect(viteConfig).toContain('StaleWhileRevalidate');
      expect(viteConfig).toContain('CacheFirst');
      expect(viteConfig).toContain('packs');
      expect(viteConfig).toContain('slides');
      expect(viteConfig).toMatch(
        /globIgnores:\s*\[\s*['"]slides\/\*\*['"]\s*,\s*['"]packs\/\*\*['"]\s*\]/,
      );
      expect(viteConfig).not.toMatch(/globPatterns:\s*\[[^\]]*\bwebp\b/);

      const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'bpmate-sw-build-'));
      try {
        execFileSync(VITE_BIN, ['build', '--outDir', tmpOut, '--logLevel', 'silent'], {
          cwd: REPO_ROOT,
          env: { ...process.env, NODE_ENV: 'production' },
          stdio: 'pipe',
        });
        const swSource = fs.readFileSync(path.join(tmpOut, 'sw.js'), 'utf8');
        const precacheUrls = [...swSource.matchAll(/url:\s*["']([^"']+)["']/g)].map((m) => m[1]!);
        expect(precacheUrls.length).toBeGreaterThan(0);
        expect(precacheUrls.length).toBeLessThan(30);
        expect(precacheUrls.some((u) => u.includes('slides/'))).toBe(false);
        expect(precacheUrls.some((u) => u.includes('packs/'))).toBe(false);
        expect(swSource).toContain('bpmate-packs-v1');
        expect(swSource).toContain('bpmate-slides-v1');
      } finally {
        fs.rmSync(tmpOut, { recursive: true, force: true });
      }
    },
    20_000,
  );
});

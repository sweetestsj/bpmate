import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PACK_CACHE_NAME,
  createPackLoader,
  createProgressStore,
  resetDefaultPackLoader,
} from '../../src/storage';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');

describe('Tier 3 real-runtime verification: storage shell fallback & cache contract alignment', () => {
  it('runs ProgressStore cleanly in bare Node runtime without browser globals', async () => {
    const store = createProgressStore({
      now: () => 1700000000000,
    });

    expect(store.isHydrated()).toBe(false);
    expect(store.getStorageMode()).toBe('memory');

    const hydrated = await store.hydrate();
    expect(store.isHydrated()).toBe(true);
    expect(hydrated.schemaVersion).toBe(1);

    await store.updateSettings({ activeCategory: 'papillary', difficultyFilter: 'core' });
    await store.recordOutcome({
      caseId: 'pap-runtime-01',
      status: 'nailed-it',
      maxLadderStep: 2,
      usedIhc: false,
    });

    const exported = store.exportBackupJson();
    const imported = await store.importBackupJson(exported, { mode: 'replace' });
    expect(imported.ok).toBe(true);
    if (imported.ok) {
      expect(imported.state.cases['pap-runtime-01']?.status).toBe('nailed-it');
    }

    store.dispose();
  });

  it('degrades PackLoader gracefully in bare Node runtime and matches Vite PWA cache naming', async () => {
    const viteConfig = fs.readFileSync(path.join(REPO_ROOT, 'vite.config.ts'), 'utf8');
    expect(viteConfig).toContain(`cacheName: '${PACK_CACHE_NAME}'`);

    const loader = createPackLoader();
    const status = await loader.getCachedCategoryStatus('mimics');
    expect(status).toEqual({
      category: 'mimics',
      cached: false,
      packCached: false,
      cacheAvailable: false,
      totalSlides: 0,
      cachedSlides: 0,
    });

    const offline = await loader.cacheCategoryPackOffline('mimics');
    expect(offline.ok).toBe(false);
    expect(offline.cacheAvailable).toBe(false);

    loader.dispose();
    resetDefaultPackLoader();
  });
});

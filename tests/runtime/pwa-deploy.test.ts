import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { types } from 'node:util';
import vm from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CATEGORIES,
  validateCategoryPack,
  type CategoryId,
  type CategoryPack,
} from '../../src/core';
import {
  PACK_CACHE_NAME,
  createPackLoader,
  getCategoryPackUrl,
  resolvePackAssetUrl,
  type CacheLike,
  type CacheStorageLike,
  type FetchResponseLike,
} from '../../src/storage';
import { DEFAULT_BASE_PATH, normalizeBasePath } from '../../vite.config';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const VITE_BIN = path.join(REPO_ROOT, 'node_modules', '.bin', 'vite');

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

interface EvaluatedSw {
  precacheEntries: Array<{ url: string; revision: string | null }>;
  navigationFallbackUrl: string | null;
  navigationDenylist: RegExp[];
  routes: Array<{
    pattern: RegExp;
    strategy: string;
    cacheName: string;
    method: string;
  }>;
}

function evaluateGeneratedSw(swSource: string): EvaluatedSw {
  const precacheEntries: Array<{ url: string; revision: string | null }> = [];
  let navigationFallbackUrl: string | null = null;
  let navigationDenylist: RegExp[] = [];
  const routes: EvaluatedSw['routes'] = [];

  class MockNavigationRoute {
    handler: unknown;
    denylist: RegExp[];
    constructor(handler: unknown, opts?: { denylist?: RegExp[] }) {
      this.handler = handler;
      this.denylist = opts?.denylist ?? [];
    }
  }

  class MockStaleWhileRevalidate {
    strategy = 'StaleWhileRevalidate';
    cacheName: string;
    constructor(opts: { cacheName: string }) {
      this.cacheName = opts.cacheName;
    }
  }

  class MockCacheFirst {
    strategy = 'CacheFirst';
    cacheName: string;
    constructor(opts: { cacheName: string }) {
      this.cacheName = opts.cacheName;
    }
  }

  class MockExpirationPlugin {}
  class MockCacheableResponsePlugin {}

  const workboxMock = {
    clientsClaim: () => {},
    cleanupOutdatedCaches: () => {},
    precacheAndRoute: (entries: Array<{ url: string; revision: string | null }>) => {
      precacheEntries.push(...entries);
    },
    createHandlerBoundToURL: (url: string) => {
      navigationFallbackUrl = url;
      return { boundUrl: url };
    },
    NavigationRoute: MockNavigationRoute,
    StaleWhileRevalidate: MockStaleWhileRevalidate,
    CacheFirst: MockCacheFirst,
    ExpirationPlugin: MockExpirationPlugin,
    CacheableResponsePlugin: MockCacheableResponsePlugin,
    registerRoute: (
      matcher: unknown,
      handler?: { strategy?: string; cacheName?: string },
      method = 'GET',
    ) => {
      if (matcher instanceof MockNavigationRoute) {
        navigationDenylist = matcher.denylist;
        return;
      }
      if (
        types.isRegExp(matcher) &&
        handler?.cacheName &&
        handler.strategy
      ) {
        routes.push({
          pattern: matcher,
          strategy: handler.strategy,
          cacheName: handler.cacheName,
          method,
        });
      }
    },
  };

  const selfObj: Record<string, unknown> = {
    skipWaiting: () => {},
    define: (_deps: string[], factory: (wb: typeof workboxMock) => void) => {
      factory(workboxMock);
    },
  };
  selfObj.self = selfObj;

  vm.runInNewContext(swSource, selfObj, { filename: 'sw.js' });

  return {
    precacheEntries,
    navigationFallbackUrl,
    navigationDenylist,
    routes,
  };
}

function buildProductionApp(basePath: string | undefined, outDir: string): void {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'production',
  };
  if (basePath === undefined) {
    delete env.VITE_BASE_PATH;
  } else {
    env.VITE_BASE_PATH = basePath;
  }
  execFileSync(VITE_BIN, ['build', '--outDir', outDir, '--logLevel', 'silent'], {
    cwd: REPO_ROOT,
    env,
    stdio: 'pipe',
  });
}

function createInMemoryCacheStorage(): {
  cacheStorage: CacheStorageLike;
  stores: Map<string, Map<string, Response>>;
} {
  const stores = new Map<string, Map<string, Response>>();
  const cacheStorage: CacheStorageLike = {
    async open(cacheName: string): Promise<CacheLike> {
      let entries = stores.get(cacheName);
      if (!entries) {
        entries = new Map<string, Response>();
        stores.set(cacheName, entries);
      }
      return {
        async match(request: string): Promise<FetchResponseLike | undefined> {
          const hit = entries.get(request);
          return hit ? hit.clone() : undefined;
        },
        async put(request: string, response: Response): Promise<void> {
          entries.set(request, response.clone());
        },
      };
    },
  };
  return { cacheStorage, stores };
}

function collectWebpFiles(dir: string, rootDir: string): string[] {
  const found: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...collectWebpFiles(full, rootDir));
    } else if (entry.isFile() && entry.name.endsWith('.webp')) {
      found.push(`/${path.relative(rootDir, full).replace(/\\/g, '/')}`);
    }
  }
  return found.sort();
}

describe('Tier 3 real-runtime verification: production PWA builds, subpath deploy & offline caching', () => {
  it('normalizes VITE_BASE_PATH consistently (defaulting to /bpmate/) and fails closed on traversal, schemes, queries, hashes, and backslashes', () => {
    expect(DEFAULT_BASE_PATH).toBe('/bpmate/');
    expect(normalizeBasePath(undefined)).toBe('/bpmate/');
    expect(normalizeBasePath('')).toBe('/bpmate/');
    expect(normalizeBasePath('   ')).toBe('/bpmate/');
    expect(normalizeBasePath(null as unknown as string)).toBe('/bpmate/');
    expect(normalizeBasePath('/')).toBe('/');
    expect(normalizeBasePath('///')).toBe('/');
    expect(normalizeBasePath('./')).toBe('/');
    expect(normalizeBasePath('.')).toBe('/');
    expect(normalizeBasePath('././')).toBe('/');
    expect(normalizeBasePath('bpmate')).toBe('/bpmate/');
    expect(normalizeBasePath('/bpmate')).toBe('/bpmate/');
    expect(normalizeBasePath('bpmate/')).toBe('/bpmate/');
    expect(normalizeBasePath('/bpmate/')).toBe('/bpmate/');
    expect(normalizeBasePath('./bpmate/')).toBe('/bpmate/');
    expect(normalizeBasePath('///bpmate///')).toBe('/bpmate/');
    expect(normalizeBasePath('//org/bpmate///')).toBe('/org/bpmate/');
    expect(normalizeBasePath('./org/./bpmate/')).toBe('/org/bpmate/');

    // Fail-closed cases must safely fall back to DEFAULT_BASE_PATH ('/bpmate/')
    expect(normalizeBasePath('../')).toBe('/bpmate/');
    expect(normalizeBasePath('..')).toBe('/bpmate/');
    expect(normalizeBasePath('../bpmate/')).toBe('/bpmate/');
    expect(normalizeBasePath('bpmate/../evil')).toBe('/bpmate/');
    expect(normalizeBasePath('%2e%2e/bpmate/')).toBe('/bpmate/');
    expect(normalizeBasePath('https://evil.com/bpmate/')).toBe('/bpmate/');
    expect(normalizeBasePath('javascript:alert(1)')).toBe('/bpmate/');
    expect(normalizeBasePath('bpmate?v=1')).toBe('/bpmate/');
    expect(normalizeBasePath('bpmate#frag')).toBe('/bpmate/');
    expect(normalizeBasePath('\\bpmate')).toBe('/bpmate/');
    expect(normalizeBasePath('bpmate\\sub')).toBe('/bpmate/');
    expect(normalizeBasePath('bp mate')).toBe('/bpmate/');
    expect(normalizeBasePath('bpmate\0')).toBe('/bpmate/');
  });

  it(
    'builds default subpath (/bpmate/) and explicit root (/) production PWA bundles with valid manifests, icons, SW routes, and all 6 packs / 141 slides',
    () => {
      const rootOut = makeTempDir('bpmate-dist-root-');
      const subpathOut = makeTempDir('bpmate-dist-subpath-');

      buildProductionApp('/', rootOut);
      buildProductionApp(undefined, subpathOut);

      const variants: Array<{
        basePath: string;
        outDir: string;
        sampleOrigin: string;
      }> = [
        {
          basePath: '/',
          outDir: rootOut,
          sampleOrigin: 'https://bpmate.pages.dev',
        },
        {
          basePath: '/bpmate/',
          outDir: subpathOut,
          sampleOrigin: 'https://sweetestsj.github.io',
        },
      ];

      for (const variant of variants) {
        const { basePath, outDir, sampleOrigin } = variant;

        // 1. Verify dist/manifest.webmanifest
        const manifestRaw = fs.readFileSync(
          path.join(outDir, 'manifest.webmanifest'),
          'utf8',
        );
        const manifest = JSON.parse(manifestRaw) as {
          name: string;
          short_name: string;
          theme_color: string;
          background_color: string;
          display: string;
          start_url: string;
          scope: string;
          icons: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
        };

        expect(manifest.name).toBe('BPMate');
        expect(manifest.short_name).toBe('BPMate');
        expect(manifest.theme_color).toBe('#121316');
        expect(manifest.background_color).toBe('#121316');
        expect(manifest.display).toBe('standalone');
        expect(manifest.start_url).toBe(basePath);
        expect(manifest.scope).toBe(basePath);
        expect(manifest.icons.length).toBeGreaterThanOrEqual(3);

        for (const icon of manifest.icons) {
          expect(icon.src.startsWith(basePath)).toBe(true);
          expect(icon.src).not.toContain('//');
          const relIconPath = icon.src.slice(basePath.length);
          expect(fs.existsSync(path.join(outDir, relIconPath))).toBe(true);
        }

        // 2. Verify dist/index.html & dist/registerSW.js subpath resolution
        const indexHtml = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
        expect(indexHtml).toContain(`href="${basePath}manifest.webmanifest"`);
        expect(indexHtml).toContain(`src="${basePath}registerSW.js"`);
        expect(indexHtml).toContain(`href="${basePath}icons/icon.svg"`);
        expect(indexHtml).toContain(`href="${basePath}icons/icon-192.png"`);
        expect(indexHtml).toContain(`src="${basePath}assets/`);

        const registerSw = fs.readFileSync(path.join(outDir, 'registerSW.js'), 'utf8');
        expect(registerSw).toContain(`'${basePath}sw.js'`);
        expect(registerSw).toContain(`scope: '${basePath}'`);

        // 3. Verify dist/_headers exists for Cloudflare Pages / static hosting
        const headersFile = fs.readFileSync(path.join(outDir, '_headers'), 'utf8');
        expect(headersFile).toMatch(/^\/\n\s+Cache-Control:/m);
        expect(headersFile).toContain('/index.html');
        expect(headersFile).toContain('/slides/*');
        expect(headersFile).toContain('/assets/*');
        expect(headersFile).toContain('immutable');
        expect(headersFile).toContain('/sw.js');
        expect(headersFile).toContain('/manifest.webmanifest');
        expect(headersFile).toContain('no-cache');
        expect(headersFile).toContain('X-Content-Type-Options: nosniff');

        // 4. Evaluate real generated dist/sw.js and verify precache + runtimeCaching routes
        const swSource = fs.readFileSync(path.join(outDir, 'sw.js'), 'utf8');
        const evaluated = evaluateGeneratedSw(swSource);

        expect(evaluated.precacheEntries.length).toBeGreaterThanOrEqual(7);
        expect(evaluated.precacheEntries.length).toBeLessThan(20);
        const precacheUrls = evaluated.precacheEntries.map((entry) => entry.url);
        expect(precacheUrls).toContain('index.html');
        expect(precacheUrls).toContain('manifest.webmanifest');
        expect(precacheUrls).toContain('icons/icon-192.png');
        expect(precacheUrls).toContain('icons/icon-512.png');
        expect(precacheUrls).toContain('icons/icon.svg');
        expect(precacheUrls.some((u) => u.includes('slides/'))).toBe(false);
        expect(precacheUrls.some((u) => u.includes('packs/'))).toBe(false);

        expect(evaluated.navigationFallbackUrl).toBe(`${basePath}index.html`);
        expect(
          evaluated.navigationDenylist.some((re) =>
            re.test(`${sampleOrigin}${basePath}slides/mimics/mimics-001/he-low.webp`),
          ),
        ).toBe(true);
        expect(
          evaluated.navigationDenylist.some((re) =>
            re.test(`${sampleOrigin}${basePath}packs/mimics.json`),
          ),
        ).toBe(true);

        const packsRoute = evaluated.routes.find(
          (r) => r.cacheName === 'bpmate-packs-v1',
        );
        const slidesRoute = evaluated.routes.find(
          (r) => r.cacheName === 'bpmate-slides-v1',
        );
        expect(packsRoute).toBeDefined();
        expect(packsRoute?.strategy).toBe('StaleWhileRevalidate');
        expect(slidesRoute).toBeDefined();
        expect(slidesRoute?.strategy).toBe('CacheFirst');

        // Verify runtimeCaching regexes match BOTH root and subpath URLs identically
        expect(packsRoute!.pattern.test('https://bpmate.pages.dev/packs/mimics.json')).toBe(
          true,
        );
        expect(
          packsRoute!.pattern.test(
            'https://sweetestsj.github.io/bpmate/packs/mimics.json',
          ),
        ).toBe(true);
        expect(
          packsRoute!.pattern.test(
            'https://sweetestsj.github.io/bpmate/packs/papillary.json?v=1',
          ),
        ).toBe(true);
        expect(
          packsRoute!.pattern.test('https://sweetestsj.github.io/bpmate/index.html'),
        ).toBe(false);

        expect(
          slidesRoute!.pattern.test(
            'https://bpmate.pages.dev/slides/mimics/mimics-001/he-low.webp',
          ),
        ).toBe(true);
        expect(
          slidesRoute!.pattern.test(
            'https://sweetestsj.github.io/bpmate/slides/mimics/mimics-001/he-low.webp',
          ),
        ).toBe(true);
        expect(
          slidesRoute!.pattern.test(
            'https://sweetestsj.github.io/bpmate/slides/papillary/papillary-001/ihc-p63.png',
          ),
        ).toBe(true);
        expect(
          slidesRoute!.pattern.test(
            'https://sweetestsj.github.io/bpmate/slides/readme.txt',
          ),
        ).toBe(false);

        // 5. Verify all 6 category packs and all 141 WebP slides exist in dist/
        const distPacksDir = path.join(outDir, 'packs');
        const distSlidesDir = path.join(outDir, 'slides');
        const referencedSlides = new Set<string>();
        let totalCases = 0;

        for (const cat of CATEGORIES) {
          const packPath = path.join(distPacksDir, `${cat.id}.json`);
          expect(fs.existsSync(packPath)).toBe(true);
          const rawPack = JSON.parse(fs.readFileSync(packPath, 'utf8')) as unknown;
          const validated = validateCategoryPack(rawPack);
          expect(validated.ok).toBe(true);
          if (!validated.ok) continue;

          expect(validated.value.category).toBe(cat.id);
          totalCases += validated.value.cases.length;
          for (const item of validated.value.cases) {
            for (const slide of [...item.heSlides, ...item.ihcSlides]) {
              referencedSlides.add(slide.url);
              const relativeSlide = slide.url.replace(/^\/+/, '');
              expect(fs.existsSync(path.join(outDir, relativeSlide))).toBe(true);
            }
          }
        }

        expect(totalCases).toBe(43);
        expect(referencedSlides.size).toBe(141);
        const diskWebpSlides = collectWebpFiles(distSlidesDir, outDir);
        expect(diskWebpSlides).toHaveLength(141);
      }
    },
    45_000,
  );

  it('resolves subpath (/bpmate/) pack and slide URLs cleanly in createPackLoader without double slashes', async () => {
    const publicDir = path.join(REPO_ROOT, 'public');
    const { cacheStorage, stores } = createInMemoryCacheStorage();
    const fetchedUrls: string[] = [];

    const loader = createPackLoader({
      baseUrl: '/bpmate/',
      caches: cacheStorage,
      fetch: async (url) => {
        fetchedUrls.push(url);
        expect(url.startsWith('/bpmate/')).toBe(true);
        expect(url).not.toContain('//');

        const relative = url.slice('/bpmate/'.length);
        const diskPath = path.join(publicDir, relative);
        if (!fs.existsSync(diskPath)) {
          return new Response('Not Found', { status: 404 });
        }
        if (relative.endsWith('.json')) {
          return new Response(fs.readFileSync(diskPath, 'utf8'), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(fs.readFileSync(diskPath), {
          status: 200,
          headers: { 'Content-Type': 'image/webp' },
        });
      },
    });

    for (const cat of CATEGORIES) {
      const packUrl = getCategoryPackUrl(cat.id, '/bpmate/');
      expect(packUrl).toBe(`/bpmate/packs/${cat.id}.json`);
      expect(packUrl).not.toContain('//');

      const loadResult = await loader.loadCategoryPack(cat.id);
      expect(loadResult.ok).toBe(true);
      if (!loadResult.ok) continue;

      for (const item of loadResult.pack.cases) {
        for (const slide of [...item.heSlides, ...item.ihcSlides]) {
          const resolved = resolvePackAssetUrl(slide.url, '/bpmate/');
          expect(resolved.startsWith('/bpmate/slides/')).toBe(true);
          expect(resolved).not.toContain('//');
          expect(fs.existsSync(path.join(publicDir, resolved.slice('/bpmate/'.length)))).toBe(
            true,
          );
        }
      }
    }

    const mimicsPack = JSON.parse(
      fs.readFileSync(path.join(publicDir, 'packs', 'mimics.json'), 'utf8'),
    ) as CategoryPack;
    const mimicsSlideCount = mimicsPack.cases.reduce(
      (sum, item) => sum + item.heSlides.length + item.ihcSlides.length,
      0,
    );

    const offlineResult = await loader.cacheCategoryPackOffline('mimics');
    expect(offlineResult.ok).toBe(true);
    expect(offlineResult.totalCount).toBe(1 + mimicsSlideCount);
    expect(offlineResult.cachedCount).toBe(1 + mimicsSlideCount);
    expect(offlineResult.failedUrls).toEqual([]);

    const cachedKeys = [...(stores.get(PACK_CACHE_NAME)?.keys() ?? [])];
    expect(cachedKeys).toContain('/bpmate/packs/mimics.json');
    expect(cachedKeys.every((key) => key.startsWith('/bpmate/') && !key.includes('//'))).toBe(
      true,
    );

    const cachedStatus = await loader.getCachedCategoryStatus('mimics' as CategoryId);
    expect(cachedStatus.cached).toBe(true);
    expect(cachedStatus.packCached).toBe(true);
    expect(cachedStatus.cachedSlides).toBe(mimicsSlideCount);

    expect(fetchedUrls.length).toBeGreaterThanOrEqual(6 + 1 + mimicsSlideCount);
    loader.dispose();
  });

  it('verifies .github/workflows/deploy.yml configures GitHub Pages subpath build and precache check', () => {
    const deployYml = fs.readFileSync(
      path.join(REPO_ROOT, '.github', 'workflows', 'deploy.yml'),
      'utf8',
    );
    expect(deployYml).toContain('branches: [main]');
    expect(deployYml).toContain('workflow_dispatch');
    expect(deployYml).toContain('contents: read');
    expect(deployYml).toContain('pages: write');
    expect(deployYml).toContain('id-token: write');
    expect(deployYml).toContain('group: pages');
    expect(deployYml).toContain('npm run validate:packs -- --require-all');
    expect(deployYml).toContain('VITE_BASE_PATH=/bpmate/ npm run build');
    expect(deployYml).toContain('actions/upload-pages-artifact@v3');
    expect(deployYml).toContain('actions/deploy-pages@v4');
  });
});

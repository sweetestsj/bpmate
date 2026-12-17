import { describe, expect, it } from 'vitest';
import type { CategoryId, CategoryPack } from '../../src/core';
import {
  PACK_CACHE_NAME,
  cacheCategoryPackOffline,
  createPackLoader,
  getCachedCategoryStatus,
  getCategoryPackUrl,
  loadCategoryPack,
  resetDefaultPackLoader,
  resolvePackAssetUrl,
  type CacheLike,
  type CacheStorageLike,
  type FetchLike,
  type FetchResponseLike,
  type OfflineCacheProgress,
  type PackLoaderSnapshot,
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

function makeSamplePack(category: CategoryId, overrides?: Partial<CategoryPack>): CategoryPack {
  return {
    schemaVersion: 1,
    category,
    title: `Pack ${category}`,
    updatedAt: '2026-12-17T00:00:00Z',
    cases: [
      {
        id: `${category}-01`,
        category,
        difficulty: 'core',
        order: 1,
        clinicalStem: 'Screen-detected lesion in a 52-year-old woman.',
        heSlides: [
          {
            power: 'low',
            url: `/slides/${category}-01-low.webp`,
            width: 1600,
            height: 1200,
            attribution: 'Open Pathology Archive',
            license: 'CC-BY 4.0',
            sourceUrl: 'https://commons.wikimedia.org/wiki/File:Sample_low.jpg',
          },
          {
            power: 'high',
            url: `/slides/${category}-01-high.webp`,
            width: 1600,
            height: 1200,
            attribution: 'Open Pathology Archive',
            license: 'CC0',
            sourceUrl: 'https://commons.wikimedia.org/wiki/File:Sample_high.jpg',
          },
        ],
        ihcSlides: [
          {
            stain: 'p63',
            url: `/slides/${category}-01-p63.webp`,
            width: 1200,
            height: 900,
            interpretation: 'Nuclear myoepithelial staining retained.',
            attribution: 'Open Pathology Archive',
            license: 'CC-BY-SA 4.0',
            sourceUrl: 'https://commons.wikimedia.org/wiki/File:Sample_ihc.jpg',
          },
        ],
        clues: {
          architecture: 'Lobulocentric arrangement.',
          cytology: 'Uniform bland nuclei.',
        },
        diagnosis: 'Sclerosing adenosis',
        differentials: [
          {
            entity: 'Invasive carcinoma NST',
            distinguishingFeatures: 'Lacks continuous myoepithelial layer.',
          },
        ],
        criteria: ['Preserved lobular architecture', 'Intact myoepithelial cells'],
        signOutPearl: 'Always evaluate myoepithelial markers before calling tubular carcinoma.',
        references: [{ citation: 'WHO Classification of Breast Tumours, 5th Ed' }],
      },
    ],
    ...overrides,
  };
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

describe('Tier 2 integration: PackLoader (on-demand fetch, BASE_URL, gen++ races, Cache API offline)', () => {
  it('resolves BASE_URL accurately while preserving absolute http(s) URLs', () => {
    expect(getCategoryPackUrl('mimics', '/')).toBe('/packs/mimics.json');
    expect(getCategoryPackUrl('papillary', '/bpmate/')).toBe('/bpmate/packs/papillary.json');
    expect(getCategoryPackUrl('papillary', '/bpmate')).toBe('/bpmate/packs/papillary.json');
    expect(getCategoryPackUrl('mimics', './')).toBe('./packs/mimics.json');
    expect(resolvePackAssetUrl('/slides/a.webp', '/bpmate/')).toBe('/bpmate/slides/a.webp');
    expect(resolvePackAssetUrl('./slides/a.webp', '/bpmate/')).toBe('/bpmate/slides/a.webp');
    expect(resolvePackAssetUrl('https://commons.wikimedia.org/a.jpg', '/bpmate/')).toBe(
      'https://commons.wikimedia.org/a.jpg',
    );
  });

  it('fetches, validates, and caches category packs in memory and Cache API', async () => {
    const mimicsPack = makeSamplePack('mimics');
    const { cacheStorage, stores } = createInMemoryCacheStorage();
    const requestedUrls: string[] = [];

    const mockFetch: FetchLike = async (url) => {
      requestedUrls.push(url);
      return new Response(JSON.stringify(mimicsPack), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const loader = createPackLoader({
      fetch: mockFetch,
      caches: cacheStorage,
      baseUrl: '/subpath/',
    });

    const first = await loader.loadCategoryPack('mimics');
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.source).toBe('network');
      expect(first.pack.category).toBe('mimics');
    }
    expect(requestedUrls).toEqual(['/subpath/packs/mimics.json']);
    expect(stores.get(PACK_CACHE_NAME)?.has('/subpath/packs/mimics.json')).toBe(true);
    expect(loader.getCurrentPack()?.category).toBe('mimics');

    // Second call uses in-memory cache without re-fetching
    const second = await loader.loadCategoryPack('mimics');
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.source).toBe('memory');
    }
    expect(requestedUrls).toHaveLength(1);

    loader.dispose();
  });

  it('fails closed on invalid categories, HTTP 404, malformed JSON, invalid licenses, and category mismatches', async () => {
    const { cacheStorage } = createInMemoryCacheStorage();
    // Even if cache already contains valid pack, HTTP 404 must fail closed rather than masking 404
    const preCache = await cacheStorage.open(PACK_CACHE_NAME);
    await preCache.put(
      '/packs/mimics.json',
      new Response(JSON.stringify(makeSamplePack('mimics')), { status: 200 }),
    );

    const responses = new Map<string, () => Promise<FetchResponseLike>>([
      ['/packs/mimics.json', async () => new Response('Not Found', { status: 404 })],
      ['/packs/papillary.json', async () => new Response('{bad json', { status: 200 })],
      [
        '/packs/invasive-special.json',
        async () => {
          const badLicense = makeSamplePack('invasive-special');
          badLicense.cases[0]!.heSlides[0]!.license = 'CC-BY-NC-ND 4.0';
          return new Response(JSON.stringify(badLicense), { status: 200 });
        },
      ],
      [
        '/packs/biomarkers-other.json',
        async () =>
          new Response(JSON.stringify(makeSamplePack('papillary')), { status: 200 }),
      ],
    ]);

    const loader = createPackLoader({
      fetch: async (url) => {
        const factory = responses.get(url);
        if (!factory) {
          throw new Error(`Unexpected URL ${url}`);
        }
        return factory();
      },
      caches: cacheStorage,
      baseUrl: '/',
    });

    const invalidCat = await loader.loadCategoryPack('../secret' as CategoryId);
    expect(invalidCat.ok).toBe(false);

    const notFound = await loader.loadCategoryPack('mimics');
    expect(notFound.ok).toBe(false);
    if (!notFound.ok) {
      expect(notFound.errors[0]).toContain('404');
    }

    const malformed = await loader.loadCategoryPack('papillary');
    expect(malformed.ok).toBe(false);

    const badLicense = await loader.loadCategoryPack('invasive-special');
    expect(badLicense.ok).toBe(false);

    const mismatch = await loader.loadCategoryPack('biomarkers-other');
    expect(mismatch.ok).toBe(false);
    expect(loader.getCurrentPack()).toBeNull();

    loader.dispose();
  });

  it('prevents slow vs fast category race commits via AbortController and gen++ even if fetch ignores signal', async () => {
    const slowMimicsDeferred = createDeferred<Response>();
    const fastPapillaryDeferred = createDeferred<Response>();
    const signalsByUrl = new Map<string, AbortSignal>();

    const mockFetch: FetchLike = async (url, init) => {
      if (init?.signal) {
        signalsByUrl.set(url, init.signal);
      }
      if (url === '/packs/mimics.json') {
        // Intentionally ignore signal to verify gen++ guards late resolutions too
        return slowMimicsDeferred.promise;
      }
      if (url === '/packs/papillary.json') {
        return fastPapillaryDeferred.promise;
      }
      throw new Error(`Unexpected URL ${url}`);
    };

    const loader = createPackLoader({
      fetch: mockFetch,
      caches: null,
      baseUrl: '/',
    });

    const snapshots: PackLoaderSnapshot[] = [];
    loader.subscribe((s) => snapshots.push(s));

    const slowPromise = loader.loadCategoryPack('mimics');
    const fastPromise = loader.loadCategoryPack('papillary');

    // Starting papillary immediately aborted mimics's AbortSignal
    expect(signalsByUrl.get('/packs/mimics.json')?.aborted).toBe(true);
    expect(signalsByUrl.get('/packs/papillary.json')?.aborted).toBe(false);

    fastPapillaryDeferred.resolve(
      new Response(JSON.stringify(makeSamplePack('papillary')), { status: 200 }),
    );
    const fastRes = await fastPromise;
    expect(fastRes.ok).toBe(true);
    expect(loader.getCurrentPack()?.category).toBe('papillary');

    // Even if rogue fetch resolves late for mimics, gen++ rejects it
    slowMimicsDeferred.resolve(
      new Response(JSON.stringify(makeSamplePack('mimics')), { status: 200 }),
    );
    const slowRes = await slowPromise;
    expect(slowRes.ok).toBe(false);
    if (!slowRes.ok) {
      expect(slowRes.stale).toBe(true);
      expect(slowRes.aborted).toBe(true);
    }

    expect(loader.getCurrentPack()?.category).toBe('papillary');
    expect(loader.getActiveCategory()).toBe('papillary');
    expect(loader.getCachedPack('mimics')).toBeNull();
    expect(snapshots.at(-1)?.currentPack?.category).toBe('papillary');

    loader.dispose();
  });

  it('guards cache-hit fast paths with gen++ against synchronous and in-flight interleavings', async () => {
    const slowInvasiveDeferred = createDeferred<Response>();
    const mimicsPack = makeSamplePack('mimics');
    const papillaryPack = makeSamplePack('papillary');
    const invasivePack = makeSamplePack('invasive-special');

    const loader = createPackLoader({
      fetch: async (url) => {
        if (url === '/packs/mimics.json') {
          return new Response(JSON.stringify(mimicsPack), { status: 200 });
        }
        if (url === '/packs/papillary.json') {
          return new Response(JSON.stringify(papillaryPack), { status: 200 });
        }
        if (url === '/packs/invasive-special.json') {
          return slowInvasiveDeferred.promise;
        }
        throw new Error(`Unexpected URL ${url}`);
      },
      caches: null,
      baseUrl: '/',
    });

    // Warm memory cache for mimics & papillary
    await loader.loadCategoryPack('mimics');
    await loader.loadCategoryPack('papillary');

    // Case 1: Cache-hit fast path ('mimics') dispatched synchronously before slower request ('invasive-special')
    const pCachedFast = loader.loadCategoryPack('mimics');
    const pSlowNetwork = loader.loadCategoryPack('invasive-special');

    const cachedResult = await pCachedFast;
    expect(cachedResult.ok).toBe(false);
    if (!cachedResult.ok) {
      expect(cachedResult.stale).toBe(true);
    }
    // Active current pack must NOT have reverted to 'mimics' while 'invasive-special' is loading
    expect(loader.getActiveCategory()).toBe('invasive-special');
    expect(loader.getCurrentPack()?.category).toBe('papillary');

    // Case 2: While 'invasive-special' is still in flight, switch back to cached 'mimics' -> cache hit wins, slow network loses!
    const pCachedWinner = loader.loadCategoryPack('mimics');
    const winnerRes = await pCachedWinner;
    expect(winnerRes.ok).toBe(true);
    if (winnerRes.ok) {
      expect(winnerRes.source).toBe('memory');
      expect(winnerRes.pack.category).toBe('mimics');
    }

    // Late resolution of 'invasive-special' cannot overwrite 'mimics'
    slowInvasiveDeferred.resolve(new Response(JSON.stringify(invasivePack), { status: 200 }));
    const slowRes = await pSlowNetwork;
    expect(slowRes.ok).toBe(false);
    if (!slowRes.ok) {
      expect(slowRes.stale).toBe(true);
    }
    expect(loader.getCurrentPack()?.category).toBe('mimics');

    // Case 3: Two cache hits dispatched in same event-loop turn -> only the second commits!
    const pHit1 = loader.loadCategoryPack('mimics');
    const pHit2 = loader.loadCategoryPack('papillary');
    const [res1, res2] = await Promise.all([pHit1, pHit2]);
    expect(res1.ok).toBe(false);
    if (!res1.ok) {
      expect(res1.stale).toBe(true);
    }
    expect(res2.ok).toBe(true);
    if (res2.ok) {
      expect(res2.pack.category).toBe('papillary');
    }
    expect(loader.getCurrentPack()?.category).toBe('papillary');

    loader.dispose();
  });

  it('respects caller AbortSignal without falling back to Cache API', async () => {
    const { cacheStorage } = createInMemoryCacheStorage();
    const preCache = await cacheStorage.open(PACK_CACHE_NAME);
    await preCache.put(
      '/packs/mimics.json',
      new Response(JSON.stringify(makeSamplePack('mimics')), { status: 200 }),
    );

    const loader = createPackLoader({
      fetch: async (_url, init) => {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
          });
        });
      },
      caches: cacheStorage,
      baseUrl: '/',
    });

    const ac = new AbortController();
    const promise = loader.loadCategoryPack('mimics', { signal: ac.signal });
    ac.abort();

    const res = await promise;
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.aborted).toBe(true);
      expect(res.stale).toBe(false);
    }
    expect(loader.getCurrentPack()).toBeNull();

    loader.dispose();
  });

  it('prefetches pack JSON and all H&E/IHC slides into Cache API and serves offline fallback when fetch fails', async () => {
    const mimicsPack = makeSamplePack('mimics');
    // Duplicate a slide URL across cases to verify deterministic deduplication
    mimicsPack.cases.push({
      ...mimicsPack.cases[0]!,
      id: 'mimics-02',
      order: 2,
      heSlides: [
        {
          ...mimicsPack.cases[0]!.heSlides[0]!,
          url: '/slides/mimics-01-low.webp', // shared slide URL
        },
      ],
      ihcSlides: [],
    });

    const { cacheStorage, stores } = createInMemoryCacheStorage();
    const fetchedUrls: string[] = [];

    const onlineLoader = createPackLoader({
      fetch: async (url) => {
        fetchedUrls.push(url);
        if (url === '/packs/mimics.json') {
          return new Response(JSON.stringify(mimicsPack), { status: 200 });
        }
        return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
      },
      caches: cacheStorage,
      baseUrl: '/',
    });

    const initialStatus = await onlineLoader.getCachedCategoryStatus('mimics');
    expect(initialStatus).toEqual({
      category: 'mimics',
      cached: false,
      packCached: false,
      cacheAvailable: true,
      totalSlides: 0,
      cachedSlides: 0,
    });

    const progressUpdates: OfflineCacheProgress[] = [];
    const offlineResult = await onlineLoader.cacheCategoryPackOffline('mimics', (p) => {
      progressUpdates.push(p);
    });

    // 1 pack JSON + 3 unique slide URLs = 4 total items
    expect(offlineResult).toEqual({
      ok: true,
      category: 'mimics',
      cacheAvailable: true,
      cachedCount: 4,
      totalCount: 4,
      failedUrls: [],
      errors: [],
    });
    expect(progressUpdates.map((p) => `${p.cachedCount}/${p.totalCount}`)).toEqual([
      '1/4',
      '2/4',
      '3/4',
      '4/4',
    ]);
    expect(fetchedUrls).toEqual([
      '/packs/mimics.json',
      '/slides/mimics-01-low.webp',
      '/slides/mimics-01-high.webp',
      '/slides/mimics-01-p63.webp',
    ]);

    const cachedStatus = await onlineLoader.getCachedCategoryStatus('mimics');
    expect(cachedStatus).toEqual({
      category: 'mimics',
      cached: true,
      packCached: true,
      cacheAvailable: true,
      totalSlides: 3,
      cachedSlides: 3,
    });
    expect(stores.get(PACK_CACHE_NAME)?.size).toBe(4);
    onlineLoader.dispose();

    // Fresh PackLoader instance with cold memory cache & offline network (fetch rejects)
    const offlineLoader = createPackLoader({
      fetch: async () => {
        throw new TypeError('Failed to fetch');
      },
      caches: cacheStorage,
      baseUrl: '/',
    });

    const loadedOffline = await offlineLoader.loadCategoryPack('mimics');
    expect(loadedOffline.ok).toBe(true);
    if (loadedOffline.ok) {
      expect(loadedOffline.source).toBe('cache');
      expect(loadedOffline.pack.cases).toHaveLength(2);
    }

    offlineLoader.dispose();
  });

  it('reports partial slide caching failures and degrades gracefully when Cache API is unavailable', async () => {
    const papillaryPack = makeSamplePack('papillary');
    const { cacheStorage } = createInMemoryCacheStorage();

    const partialLoader = createPackLoader({
      fetch: async (url) => {
        if (url === '/packs/papillary.json') {
          return new Response(JSON.stringify(papillaryPack), { status: 200 });
        }
        if (url.endsWith('p63.webp')) {
          return new Response('Missing', { status: 404 });
        }
        return new Response('ok', { status: 200 });
      },
      caches: cacheStorage,
      baseUrl: '/',
    });

    const partialRes = await partialLoader.cacheCategoryPackOffline('papillary');
    expect(partialRes.ok).toBe(false);
    expect(partialRes.cachedCount).toBe(3);
    expect(partialRes.totalCount).toBe(4);
    expect(partialRes.failedUrls).toEqual(['/slides/papillary-01-p63.webp']);

    const status = await partialLoader.getCachedCategoryStatus('papillary');
    expect(status).toEqual({
      category: 'papillary',
      cached: false,
      packCached: true,
      cacheAvailable: true,
      totalSlides: 3,
      cachedSlides: 2,
    });
    partialLoader.dispose();

    // Unavailable Cache API degrades gracefully
    const noCacheLoader = createPackLoader({
      fetch: async () => new Response(JSON.stringify(papillaryPack), { status: 200 }),
      caches: null,
      baseUrl: '/',
    });

    const netOk = await noCacheLoader.loadCategoryPack('papillary');
    expect(netOk.ok).toBe(true);

    const offlineNoCache = await noCacheLoader.cacheCategoryPackOffline('papillary');
    expect(offlineNoCache.ok).toBe(false);
    expect(offlineNoCache.cacheAvailable).toBe(false);

    const statusNoCache = await noCacheLoader.getCachedCategoryStatus('papillary');
    expect(statusNoCache).toEqual({
      category: 'papillary',
      cached: false,
      packCached: false,
      cacheAvailable: false,
      totalSlides: 0,
      cachedSlides: 0,
    });

    noCacheLoader.dispose();
  });

  it('supports standalone loadCategoryPack, cacheCategoryPackOffline, and getCachedCategoryStatus exports', async () => {
    const mimicsPack = makeSamplePack('mimics');
    const { cacheStorage } = createInMemoryCacheStorage();

    const mockFetch: FetchLike = async (url) => {
      if (url === '/packs/mimics.json') {
        return new Response(JSON.stringify(mimicsPack), { status: 200 });
      }
      return new Response('slide-bytes', { status: 200 });
    };

    const loadRes = await loadCategoryPack('mimics', {
      fetch: mockFetch,
      caches: cacheStorage,
      baseUrl: '/',
    });
    expect(loadRes.ok).toBe(true);

    const cacheRes = await cacheCategoryPackOffline('mimics', undefined, {
      fetch: mockFetch,
      caches: cacheStorage,
      baseUrl: '/',
    });
    expect(cacheRes.ok).toBe(true);
    expect(cacheRes.cachedCount).toBe(4);

    const status = await getCachedCategoryStatus('mimics', {
      caches: cacheStorage,
      baseUrl: '/',
    });
    expect(status.cached).toBe(true);
    resetDefaultPackLoader();
  });

  it('QA regression #4: resets snapshot.loading to false on all abort paths (memory hit, readJsonResponse, writePackToCache, offline fallback)', async () => {
    const mimicsPack = makeSamplePack('mimics');
    const { cacheStorage } = createInMemoryCacheStorage();

    // 4a. Abort during memory-cache hit microtask
    const memLoader = createPackLoader({
      fetch: async () => new Response(JSON.stringify(mimicsPack), { status: 200 }),
      caches: cacheStorage,
      baseUrl: '/',
    });
    await memLoader.loadCategoryPack('mimics');
    const acMem = new AbortController();
    const pMemAbort = memLoader.loadCategoryPack('mimics', { signal: acMem.signal });
    acMem.abort();
    const resMem = await pMemAbort;
    expect(resMem).toMatchObject({ ok: false, aborted: true });
    expect(memLoader.getSnapshot().loading).toBe(false);
    memLoader.dispose();

    // 4b. Abort during response.text() / readJsonResponse
    const acText = new AbortController();
    const textGate = createDeferred<string>();
    const textLoader = createPackLoader({
      fetch: async () => ({
        ok: true,
        status: 200,
        text: async () => {
          acText.abort();
          return textGate.promise;
        },
      }),
      caches: null,
      baseUrl: '/',
    });
    const pTextAbort = textLoader.loadCategoryPack('mimics', { signal: acText.signal });
    textGate.resolve(JSON.stringify(mimicsPack));
    const resText = await pTextAbort;
    expect(resText).toMatchObject({ ok: false, aborted: true });
    expect(textLoader.getSnapshot().loading).toBe(false);
    textLoader.dispose();

    // 4c. Abort during writePackToCache (cache.put)
    const acPut = new AbortController();
    const putGate = createDeferred<void>();
    const putLoader = createPackLoader({
      fetch: async () => new Response(JSON.stringify(mimicsPack), { status: 200 }),
      caches: {
        open: async () => ({
          match: async () => undefined,
          put: async () => {
            acPut.abort();
            return putGate.promise;
          },
        }),
      },
      baseUrl: '/',
    });
    const pPutAbort = putLoader.loadCategoryPack('mimics', { signal: acPut.signal });
    putGate.resolve();
    const resPut = await pPutAbort;
    expect(resPut).toMatchObject({ ok: false, aborted: true });
    expect(putLoader.getSnapshot().loading).toBe(false);
    putLoader.dispose();

    // 4d. Abort during offline fallback readPackFromCache (cache.match)
    const acCache = new AbortController();
    const matchGate = createDeferred<FetchResponseLike | undefined>();
    const cacheLoader = createPackLoader({
      fetch: async () => {
        throw new TypeError('Offline');
      },
      caches: {
        open: async () => ({
          match: async () => {
            acCache.abort();
            return matchGate.promise;
          },
          put: async () => {},
        }),
      },
      baseUrl: '/',
    });
    const pCacheAbort = cacheLoader.loadCategoryPack('mimics', { signal: acCache.signal });
    matchGate.resolve(new Response(JSON.stringify(mimicsPack), { status: 200 }));
    const resCache = await pCacheAbort;
    expect(resCache).toMatchObject({ ok: false, aborted: true });
    expect(cacheLoader.getSnapshot().loading).toBe(false);
    cacheLoader.dispose();
  });

  it('QA regression #5: cacheCategoryPackOffline avoids post-dispose side effects and handles cache.put QuotaExceededError fail-closed', async () => {
    const mimicsPack = makeSamplePack('mimics');

    // 5a. Post-dispose fetch resolution must not write Cache API, memoryCache, or invoke onProgress
    const fetchGate = createDeferred<Response>();
    let putCalls = 0;
    const progressCalls: OfflineCacheProgress[] = [];

    const disposeLoader = createPackLoader({
      fetch: async () => fetchGate.promise,
      caches: {
        open: async () => ({
          match: async () => undefined,
          put: async () => {
            putCalls += 1;
          },
        }),
      },
      baseUrl: '/',
    });

    const pOffline = disposeLoader.cacheCategoryPackOffline('mimics', (p) => {
      progressCalls.push(p);
    });
    // Wait a microtask so openPackCache() completes and fetchFn is active
    await Promise.resolve();
    disposeLoader.dispose();
    fetchGate.resolve(new Response(JSON.stringify(mimicsPack), { status: 200 }));

    const disposedRes = await pOffline;
    expect(disposedRes.ok).toBe(false);
    expect(disposeLoader.getCachedPack('mimics')).toBeNull();
    expect(putCalls).toBe(0);
    expect(progressCalls).toHaveLength(0);

    // 5b. cache.put rejecting with QuotaExceededError must fail closed without throwing
    const quotaLoader = createPackLoader({
      fetch: async () => new Response(JSON.stringify(mimicsPack), { status: 200 }),
      caches: {
        open: async () => ({
          match: async () => undefined,
          put: async () => {
            throw new Error('QuotaExceededError');
          },
        }),
      },
      baseUrl: '/',
    });

    const quotaRes = await quotaLoader.cacheCategoryPackOffline('mimics');
    expect(quotaRes.ok).toBe(false);
    expect(quotaRes.failedUrls).toEqual(['/packs/mimics.json']);
    expect(quotaRes.errors[0]).toContain('QuotaExceededError');
    quotaLoader.dispose();
  });
});

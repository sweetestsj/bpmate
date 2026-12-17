import {
  CATEGORIES,
  createGenerationGuard,
  isCategoryId,
  validateCategoryPack,
  type CategoryId,
  type CategoryMeta,
  type CategoryPack,
} from '../core';

export const PACK_CACHE_NAME = 'bpmate-packs-v1';

export interface FetchResponseLike {
  ok: boolean;
  status: number;
  statusText?: string;
  json?: () => Promise<unknown>;
  text?: () => Promise<string>;
  clone?: () => FetchResponseLike;
}

export type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<FetchResponseLike>;

export interface CacheLike {
  match(request: string): Promise<FetchResponseLike | undefined>;
  put(request: string, response: Response): Promise<void>;
}

export interface CacheStorageLike {
  open(cacheName: string): Promise<CacheLike>;
}

export interface PackLoaderDeps {
  fetch?: FetchLike | null;
  caches?: CacheStorageLike | null;
  baseUrl?: string;
  cacheName?: string;
}

export interface LoadPackOptions {
  signal?: AbortSignal;
  forceRefresh?: boolean;
}

export type PackLoadSource = 'memory' | 'network' | 'cache';

export type LoadPackResult =
  | {
      ok: true;
      pack: CategoryPack;
      source: PackLoadSource;
      stale: false;
    }
  | {
      ok: false;
      stale: boolean;
      aborted: boolean;
      errors: string[];
    };

export interface OfflineCacheProgress {
  category: CategoryId;
  cachedCount: number;
  totalCount: number;
  currentUrl: string;
}

export interface OfflineCacheOptions {
  signal?: AbortSignal;
}

export interface OfflineCacheResult {
  ok: boolean;
  category: CategoryId | string;
  cacheAvailable: boolean;
  cachedCount: number;
  totalCount: number;
  failedUrls: string[];
  errors: string[];
}

export interface CachedCategoryStatus {
  category: CategoryId | string;
  cached: boolean;
  packCached: boolean;
  cacheAvailable: boolean;
  totalSlides: number;
  cachedSlides: number;
}

export interface PackLoaderSnapshot {
  activeCategory: CategoryId | null;
  currentPack: CategoryPack | null;
  loading: boolean;
  error: string | null;
}

export type PackLoaderListener = (snapshot: PackLoaderSnapshot) => void;

export interface PackLoader {
  loadCategoryPack(category: CategoryId, options?: LoadPackOptions): Promise<LoadPackResult>;
  cacheCategoryPackOffline(
    category: CategoryId,
    onProgress?: (progress: OfflineCacheProgress) => void,
    options?: OfflineCacheOptions,
  ): Promise<OfflineCacheResult>;
  getCachedCategoryStatus(category: CategoryId): Promise<CachedCategoryStatus>;
  getSnapshot(): PackLoaderSnapshot;
  getCurrentPack(): CategoryPack | null;
  getActiveCategory(): CategoryId | null;
  getCachedPack(category: CategoryId): CategoryPack | null;
  subscribe(listener: PackLoaderListener): () => void;
  clearMemoryCache(): void;
  dispose(): void;
}

const CATEGORY_META_MAP: ReadonlyMap<CategoryId, CategoryMeta> = new Map(
  CATEGORIES.map((meta) => [meta.id, meta]),
);

function getDefaultBaseUrl(): string {
  try {
    const metaEnv = (import.meta as ImportMeta & { env?: { BASE_URL?: unknown } }).env;
    if (metaEnv && typeof metaEnv.BASE_URL === 'string' && metaEnv.BASE_URL.trim().length > 0) {
      return metaEnv.BASE_URL;
    }
  } catch {
    // Ignore when import.meta.env is unavailable
  }
  return '/';
}

export function normalizeBaseUrl(baseUrl?: string): string {
  if (typeof baseUrl !== 'string' || baseUrl.trim().length === 0) {
    return '/';
  }
  const trimmed = baseUrl.trim();
  return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
}

export function resolvePackAssetUrl(assetPath: string, baseUrl?: string): string {
  const trimmed = assetPath.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  const base = normalizeBaseUrl(baseUrl ?? getDefaultBaseUrl());
  const relative = trimmed.startsWith('./')
    ? trimmed.slice(2)
    : trimmed.replace(/^\/+/, '');
  return `${base}${relative}`;
}

export function getCategoryPackUrl(category: CategoryId, baseUrl?: string): string {
  const meta = CATEGORY_META_MAP.get(category);
  const packPath = meta ? meta.packPath : `/packs/${category}.json`;
  return resolvePackAssetUrl(packPath, baseUrl);
}

function getSafeGlobalFetch(): FetchLike | null {
  try {
    if (typeof globalThis !== 'undefined' && typeof globalThis.fetch === 'function') {
      return (input: string, init?: RequestInit) => globalThis.fetch(input, init);
    }
  } catch {
    return null;
  }
  return null;
}

function getSafeGlobalCaches(): CacheStorageLike | null {
  try {
    if (
      typeof globalThis !== 'undefined' &&
      globalThis.caches &&
      typeof globalThis.caches.open === 'function'
    ) {
      return globalThis.caches as unknown as CacheStorageLike;
    }
  } catch {
    return null;
  }
  return null;
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

function formatErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return fallback;
}

async function readJsonResponse(response: FetchResponseLike): Promise<unknown> {
  if (typeof response.text === 'function') {
    const rawText = await response.text();
    return JSON.parse(rawText);
  }
  if (typeof response.json === 'function') {
    return response.json();
  }
  throw new Error('Response does not implement text() or json()');
}

function createJsonCacheResponse(pack: CategoryPack): Response | null {
  if (typeof Response !== 'function') {
    return null;
  }
  return new Response(JSON.stringify(pack), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function collectUniqueSlideUrls(pack: CategoryPack, baseUrl: string): string[] {
  const seen = new Set<string>();
  const urls: string[] = [];

  for (const item of pack.cases) {
    for (const slide of item.heSlides) {
      const resolved = resolvePackAssetUrl(slide.url, baseUrl);
      if (!seen.has(resolved)) {
        seen.add(resolved);
        urls.push(resolved);
      }
    }
    for (const slide of item.ihcSlides) {
      const resolved = resolvePackAssetUrl(slide.url, baseUrl);
      if (!seen.has(resolved)) {
        seen.add(resolved);
        urls.push(resolved);
      }
    }
  }

  return urls;
}

export function createPackLoader(deps: PackLoaderDeps = {}): PackLoader {
  const fetchFn = deps.fetch === undefined ? getSafeGlobalFetch() : deps.fetch;
  const cacheStorage = deps.caches === undefined ? getSafeGlobalCaches() : deps.caches;
  const baseUrl = normalizeBaseUrl(deps.baseUrl ?? getDefaultBaseUrl());
  const cacheName =
    typeof deps.cacheName === 'string' && deps.cacheName.trim().length > 0
      ? deps.cacheName.trim()
      : PACK_CACHE_NAME;

  const guard = createGenerationGuard();
  const memoryCache = new Map<CategoryId, CategoryPack>();
  const offlineControllers = new Set<AbortController>();
  const listeners = new Set<PackLoaderListener>();

  let activeController: AbortController | null = null;
  let disposed = false;

  let snapshot: PackLoaderSnapshot = {
    activeCategory: null,
    currentPack: null,
    loading: false,
    error: null,
  };

  function notifyListeners(next: PackLoaderSnapshot): void {
    if (disposed) {
      return;
    }
    if (
      snapshot.activeCategory === next.activeCategory &&
      snapshot.currentPack === next.currentPack &&
      snapshot.loading === next.loading &&
      snapshot.error === next.error
    ) {
      return;
    }
    snapshot = next;
    const currentListeners = [...listeners];
    for (const listener of currentListeners) {
      try {
        listener(snapshot);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  async function openPackCache(): Promise<CacheLike | null> {
    if (!cacheStorage) {
      return null;
    }
    try {
      return await cacheStorage.open(cacheName);
    } catch {
      return null;
    }
  }

  async function writePackToCache(packUrl: string, pack: CategoryPack): Promise<void> {
    const cache = await openPackCache();
    if (!cache) {
      return;
    }
    const cacheResponse = createJsonCacheResponse(pack);
    if (!cacheResponse) {
      return;
    }
    try {
      await cache.put(packUrl, cacheResponse);
    } catch {
      // Cache API failure should never break live network pack loading
    }
  }

  async function readPackFromCache(
    packUrl: string,
    expectedCategory: CategoryId,
  ): Promise<CategoryPack | null> {
    const cache = await openPackCache();
    if (!cache) {
      return null;
    }
    try {
      const matched = await cache.match(packUrl);
      if (!matched) {
        return null;
      }
      const rawJson = await readJsonResponse(matched);
      const validated = validateCategoryPack(rawJson);
      if (!validated.ok || validated.value.category !== expectedCategory) {
        return null;
      }
      return validated.value;
    } catch {
      return null;
    }
  }

  function finishAbortedOrSuperseded(
    gen: number,
    controller: AbortController,
  ): LoadPackResult {
    const isCurrent = guard.isCurrent(gen);
    const aborted = controller.signal.aborted || disposed;
    if (isCurrent && !disposed) {
      notifyListeners({
        activeCategory: snapshot.activeCategory,
        currentPack: snapshot.currentPack,
        loading: false,
        error: null,
      });
    }
    return {
      ok: false,
      stale: !isCurrent,
      aborted,
      errors: [aborted && isCurrent ? 'Pack load aborted' : 'Pack load superseded or aborted'],
    };
  }

  async function loadCategoryPack(
    category: CategoryId,
    options: LoadPackOptions = {},
  ): Promise<LoadPackResult> {
    if (disposed) {
      return {
        ok: false,
        stale: false,
        aborted: true,
        errors: ['PackLoader has been disposed'],
      };
    }

    if (!isCategoryId(category)) {
      return {
        ok: false,
        stale: false,
        aborted: false,
        errors: [`Invalid category "${String(category)}"`],
      };
    }

    const gen = guard.next();

    if (activeController) {
      activeController.abort();
      activeController = null;
    }

    const controller = new AbortController();
    activeController = controller;

    const externalSignal = options.signal;
    const onExternalAbort = () => {
      controller.abort();
    };
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    try {
      if (controller.signal.aborted) {
        return finishAbortedOrSuperseded(gen, controller);
      }

      notifyListeners({
        activeCategory: category,
        currentPack: snapshot.currentPack,
        loading: true,
        error: null,
      });

      const memoryHit = !options.forceRefresh ? memoryCache.get(category) : undefined;
      if (memoryHit) {
        // Yield a microtask so concurrent same-turn category switches cannot race past gen++.
        await Promise.resolve();
        if (disposed || controller.signal.aborted || !guard.isCurrent(gen)) {
          return finishAbortedOrSuperseded(gen, controller);
        }

        notifyListeners({
          activeCategory: category,
          currentPack: memoryHit,
          loading: false,
          error: null,
        });

        return {
          ok: true,
          pack: memoryHit,
          source: 'memory',
          stale: false,
        };
      }

      const packUrl = getCategoryPackUrl(category, baseUrl);
      let networkFailureMessage = 'Fetch API is unavailable';

      if (fetchFn) {
        try {
          const response = await fetchFn(packUrl, { signal: controller.signal });

          if (disposed || controller.signal.aborted || !guard.isCurrent(gen)) {
            return finishAbortedOrSuperseded(gen, controller);
          }

          if (!response.ok) {
            const errorMessage = `Failed to load category pack "${category}": HTTP ${response.status}`;
            if (guard.isCurrent(gen)) {
              notifyListeners({
                activeCategory: category,
                currentPack: snapshot.currentPack,
                loading: false,
                error: errorMessage,
              });
            }
            return {
              ok: false,
              stale: false,
              aborted: false,
              errors: [errorMessage],
            };
          }

          let rawPayload: unknown;
          try {
            rawPayload = await readJsonResponse(response);
          } catch (parseErr) {
            if (disposed || controller.signal.aborted || !guard.isCurrent(gen)) {
              return finishAbortedOrSuperseded(gen, controller);
            }
            const errorMessage = `Invalid JSON in category pack "${category}": ${formatErrorMessage(parseErr, 'Parse failure')}`;
            notifyListeners({
              activeCategory: category,
              currentPack: snapshot.currentPack,
              loading: false,
              error: errorMessage,
            });
            return {
              ok: false,
              stale: false,
              aborted: false,
              errors: [errorMessage],
            };
          }

          if (disposed || controller.signal.aborted || !guard.isCurrent(gen)) {
            return finishAbortedOrSuperseded(gen, controller);
          }

          const validated = validateCategoryPack(rawPayload);
          if (!validated.ok) {
            notifyListeners({
              activeCategory: category,
              currentPack: snapshot.currentPack,
              loading: false,
              error: validated.errors[0] ?? 'Invalid category pack schema',
            });
            return {
              ok: false,
              stale: false,
              aborted: false,
              errors: validated.errors,
            };
          }

          if (validated.value.category !== category) {
            const mismatchError = `Category pack mismatch: expected "${category}", received "${validated.value.category}"`;
            notifyListeners({
              activeCategory: category,
              currentPack: snapshot.currentPack,
              loading: false,
              error: mismatchError,
            });
            return {
              ok: false,
              stale: false,
              aborted: false,
              errors: [mismatchError],
            };
          }

          await writePackToCache(packUrl, validated.value);

          if (disposed || controller.signal.aborted || !guard.isCurrent(gen)) {
            return finishAbortedOrSuperseded(gen, controller);
          }

          memoryCache.set(category, validated.value);
          notifyListeners({
            activeCategory: category,
            currentPack: validated.value,
            loading: false,
            error: null,
          });

          return {
            ok: true,
            pack: validated.value,
            source: 'network',
            stale: false,
          };
        } catch (fetchErr) {
          if (
            disposed ||
            controller.signal.aborted ||
            isAbortError(fetchErr) ||
            !guard.isCurrent(gen)
          ) {
            return finishAbortedOrSuperseded(gen, controller);
          }
          networkFailureMessage = formatErrorMessage(
            fetchErr,
            `Network failure loading category pack "${category}"`,
          );
        }
      }

      // Network fetch failed (offline or unavailable): fall back to Cache API.
      const cachedPack = await readPackFromCache(packUrl, category);

      if (disposed || controller.signal.aborted || !guard.isCurrent(gen)) {
        return finishAbortedOrSuperseded(gen, controller);
      }

      if (cachedPack) {
        memoryCache.set(category, cachedPack);
        notifyListeners({
          activeCategory: category,
          currentPack: cachedPack,
          loading: false,
          error: null,
        });
        return {
          ok: true,
          pack: cachedPack,
          source: 'cache',
          stale: false,
        };
      }

      notifyListeners({
        activeCategory: category,
        currentPack: snapshot.currentPack,
        loading: false,
        error: networkFailureMessage,
      });

      return {
        ok: false,
        stale: false,
        aborted: false,
        errors: [networkFailureMessage],
      };
    } finally {
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
      if (activeController === controller) {
        activeController = null;
      }
    }
  }

  async function cacheCategoryPackOffline(
    category: CategoryId,
    onProgress?: (progress: OfflineCacheProgress) => void,
    options: OfflineCacheOptions = {},
  ): Promise<OfflineCacheResult> {
    if (!isCategoryId(category)) {
      return {
        ok: false,
        category,
        cacheAvailable: Boolean(cacheStorage),
        cachedCount: 0,
        totalCount: 0,
        failedUrls: [],
        errors: [`Invalid category "${String(category)}"`],
      };
    }

    if (disposed) {
      return {
        ok: false,
        category,
        cacheAvailable: Boolean(cacheStorage),
        cachedCount: 0,
        totalCount: 0,
        failedUrls: [],
        errors: ['PackLoader has been disposed'],
      };
    }

    const cache = await openPackCache();
    if (disposed) {
      return {
        ok: false,
        category,
        cacheAvailable: Boolean(cache),
        cachedCount: 0,
        totalCount: 0,
        failedUrls: [],
        errors: ['PackLoader has been disposed'],
      };
    }
    if (!cache) {
      return {
        ok: false,
        category,
        cacheAvailable: false,
        cachedCount: 0,
        totalCount: 0,
        failedUrls: [],
        errors: ['Cache API is unavailable'],
      };
    }

    const controller = new AbortController();
    offlineControllers.add(controller);

    const externalSignal = options.signal;
    const onExternalAbort = () => {
      controller.abort();
    };
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    const packUrl = getCategoryPackUrl(category, baseUrl);
    const failedUrls: string[] = [];
    const errors: string[] = [];

    const abortedOfflineResult = (): OfflineCacheResult => ({
      ok: false,
      category,
      cacheAvailable: true,
      cachedCount: 0,
      totalCount: 0,
      failedUrls: [],
      errors: ['Offline caching aborted'],
    });

    try {
      if (controller.signal.aborted || disposed) {
        return abortedOfflineResult();
      }

      let pack: CategoryPack | null = null;

      if (fetchFn) {
        try {
          const response = await fetchFn(packUrl, { signal: controller.signal });
          if (disposed || controller.signal.aborted) {
            return abortedOfflineResult();
          }

          if (!response.ok) {
            return {
              ok: false,
              category,
              cacheAvailable: true,
              cachedCount: 0,
              totalCount: 0,
              failedUrls: [packUrl],
              errors: [`Failed to fetch category pack "${category}": HTTP ${response.status}`],
            };
          }

          let rawJson: unknown;
          try {
            rawJson = await readJsonResponse(response);
          } catch (parseErr) {
            if (disposed || controller.signal.aborted) {
              return abortedOfflineResult();
            }
            return {
              ok: false,
              category,
              cacheAvailable: true,
              cachedCount: 0,
              totalCount: 0,
              failedUrls: [packUrl],
              errors: [
                `Invalid JSON in category pack "${category}": ${formatErrorMessage(parseErr, 'Parse failure')}`,
              ],
            };
          }

          if (disposed || controller.signal.aborted) {
            return abortedOfflineResult();
          }

          const validated = validateCategoryPack(rawJson);
          if (!validated.ok) {
            return {
              ok: false,
              category,
              cacheAvailable: true,
              cachedCount: 0,
              totalCount: 0,
              failedUrls: [packUrl],
              errors: validated.errors,
            };
          }
          if (validated.value.category !== category) {
            return {
              ok: false,
              category,
              cacheAvailable: true,
              cachedCount: 0,
              totalCount: 0,
              failedUrls: [packUrl],
              errors: [
                `Category pack mismatch: expected "${category}", received "${validated.value.category}"`,
              ],
            };
          }
          pack = validated.value;
        } catch (err) {
          if (disposed || controller.signal.aborted || isAbortError(err)) {
            return abortedOfflineResult();
          }
          pack = await readPackFromCache(packUrl, category);
          if (disposed || controller.signal.aborted) {
            return abortedOfflineResult();
          }
          if (!pack) {
            return {
              ok: false,
              category,
              cacheAvailable: true,
              cachedCount: 0,
              totalCount: 0,
              failedUrls: [packUrl],
              errors: [
                formatErrorMessage(err, `Failed to fetch category pack "${category}"`),
              ],
            };
          }
        }
      } else {
        pack = await readPackFromCache(packUrl, category);
        if (disposed || controller.signal.aborted) {
          return abortedOfflineResult();
        }
        if (!pack) {
          return {
            ok: false,
            category,
            cacheAvailable: true,
            cachedCount: 0,
            totalCount: 0,
            failedUrls: [packUrl],
            errors: ['Fetch API is unavailable and pack is not cached'],
          };
        }
      }

      if (disposed || controller.signal.aborted) {
        return abortedOfflineResult();
      }

      const jsonCacheResponse = createJsonCacheResponse(pack);
      if (!jsonCacheResponse) {
        return {
          ok: false,
          category,
          cacheAvailable: false,
          cachedCount: 0,
          totalCount: 0,
          failedUrls: [packUrl],
          errors: ['Response constructor is unavailable for Cache API storage'],
        };
      }

      try {
        await cache.put(packUrl, jsonCacheResponse);
      } catch (cachePutErr) {
        return {
          ok: false,
          category,
          cacheAvailable: true,
          cachedCount: 0,
          totalCount: 0,
          failedUrls: [packUrl],
          errors: [
            formatErrorMessage(cachePutErr, `Failed to store pack "${category}" in Cache API`),
          ],
        };
      }

      if (disposed || controller.signal.aborted) {
        return abortedOfflineResult();
      }

      memoryCache.set(category, pack);

      const slideUrls = collectUniqueSlideUrls(pack, baseUrl);
      const totalCount = 1 + slideUrls.length;
      let cachedCount = 1;

      onProgress?.({
        category,
        cachedCount,
        totalCount,
        currentUrl: packUrl,
      });

      for (const slideUrl of slideUrls) {
        if (disposed || controller.signal.aborted) {
          errors.push('Offline caching aborted');
          break;
        }

        if (fetchFn) {
          let slideResponse: FetchResponseLike | null = null;
          try {
            slideResponse = await fetchFn(slideUrl, { signal: controller.signal });
          } catch (slideErr) {
            if (disposed || controller.signal.aborted || isAbortError(slideErr)) {
              errors.push('Offline caching aborted');
              break;
            }
            let existing: FetchResponseLike | undefined;
            try {
              existing = await cache.match(slideUrl);
            } catch {
              existing = undefined;
            }
            if (disposed || controller.signal.aborted) {
              errors.push('Offline caching aborted');
              break;
            }
            if (existing) {
              cachedCount += 1;
            } else {
              failedUrls.push(slideUrl);
              errors.push(formatErrorMessage(slideErr, `Failed to cache slide "${slideUrl}"`));
            }
          }

          if (slideResponse !== null) {
            if (disposed || controller.signal.aborted) {
              errors.push('Offline caching aborted');
              break;
            }
            if (slideResponse.ok && slideResponse instanceof Response) {
              try {
                await cache.put(slideUrl, slideResponse.clone());
                cachedCount += 1;
              } catch (putErr) {
                failedUrls.push(slideUrl);
                errors.push(formatErrorMessage(putErr, `Failed to store slide "${slideUrl}"`));
              }
            } else if (slideResponse.ok && typeof Response === 'function') {
              try {
                const body =
                  typeof slideResponse.text === 'function' ? await slideResponse.text() : '';
                if (disposed || controller.signal.aborted) {
                  errors.push('Offline caching aborted');
                  break;
                }
                await cache.put(slideUrl, new Response(body, { status: slideResponse.status }));
                cachedCount += 1;
              } catch (putErr) {
                failedUrls.push(slideUrl);
                errors.push(formatErrorMessage(putErr, `Failed to store slide "${slideUrl}"`));
              }
            } else {
              failedUrls.push(slideUrl);
              errors.push(`HTTP ${slideResponse.status} caching slide "${slideUrl}"`);
            }
          }
        } else {
          let existing: FetchResponseLike | undefined;
          try {
            existing = await cache.match(slideUrl);
          } catch {
            existing = undefined;
          }
          if (disposed || controller.signal.aborted) {
            errors.push('Offline caching aborted');
            break;
          }
          if (existing) {
            cachedCount += 1;
          } else {
            failedUrls.push(slideUrl);
            errors.push(`Fetch API unavailable for slide "${slideUrl}"`);
          }
        }

        if (disposed || controller.signal.aborted) {
          errors.push('Offline caching aborted');
          break;
        }

        onProgress?.({
          category,
          cachedCount,
          totalCount,
          currentUrl: slideUrl,
        });
      }

      return {
        ok: failedUrls.length === 0 && errors.length === 0,
        category,
        cacheAvailable: true,
        cachedCount,
        totalCount,
        failedUrls,
        errors,
      };
    } finally {
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
      offlineControllers.delete(controller);
    }
  }

  async function getCachedCategoryStatus(category: CategoryId): Promise<CachedCategoryStatus> {
    if (!isCategoryId(category)) {
      return {
        category,
        cached: false,
        packCached: false,
        cacheAvailable: Boolean(cacheStorage),
        totalSlides: 0,
        cachedSlides: 0,
      };
    }

    const cache = await openPackCache();
    if (!cache) {
      return {
        category,
        cached: false,
        packCached: false,
        cacheAvailable: false,
        totalSlides: 0,
        cachedSlides: 0,
      };
    }

    const packUrl = getCategoryPackUrl(category, baseUrl);
    const pack = await readPackFromCache(packUrl, category);
    if (!pack) {
      return {
        category,
        cached: false,
        packCached: false,
        cacheAvailable: true,
        totalSlides: 0,
        cachedSlides: 0,
      };
    }

    const slideUrls = collectUniqueSlideUrls(pack, baseUrl);
    let cachedSlides = 0;

    for (const slideUrl of slideUrls) {
      try {
        const hit = await cache.match(slideUrl);
        if (hit) {
          cachedSlides += 1;
        }
      } catch {
        // Ignore single entry lookup errors
      }
    }

    return {
      category,
      cached: cachedSlides === slideUrls.length,
      packCached: true,
      cacheAvailable: true,
      totalSlides: slideUrls.length,
      cachedSlides,
    };
  }

  function dispose(): void {
    if (disposed) {
      return;
    }
    disposed = true;
    guard.invalidate();

    if (activeController) {
      activeController.abort();
      activeController = null;
    }
    for (const controller of offlineControllers) {
      controller.abort();
    }
    offlineControllers.clear();
    memoryCache.clear();
    listeners.clear();
    snapshot = {
      ...snapshot,
      loading: false,
    };
  }

  return {
    loadCategoryPack,
    cacheCategoryPackOffline,
    getCachedCategoryStatus,
    getSnapshot: () => snapshot,
    getCurrentPack: () => snapshot.currentPack,
    getActiveCategory: () => snapshot.activeCategory,
    getCachedPack: (category: CategoryId) => memoryCache.get(category) ?? null,
    subscribe(listener: PackLoaderListener): () => void {
      if (disposed) {
        return () => {};
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    clearMemoryCache(): void {
      memoryCache.clear();
    },
    dispose,
  };
}

let defaultPackLoader: PackLoader | null = null;

function getDefaultPackLoader(): PackLoader {
  if (!defaultPackLoader) {
    defaultPackLoader = createPackLoader();
  }
  return defaultPackLoader;
}

export function resetDefaultPackLoader(): void {
  if (defaultPackLoader) {
    defaultPackLoader.dispose();
    defaultPackLoader = null;
  }
}

export type StandaloneLoadPackOptions = LoadPackOptions & PackLoaderDeps;
export type StandaloneOfflineCacheOptions = OfflineCacheOptions & PackLoaderDeps;

export function loadCategoryPack(
  category: CategoryId,
  options: StandaloneLoadPackOptions = {},
): Promise<LoadPackResult> {
  if (
    options.fetch !== undefined ||
    options.caches !== undefined ||
    options.baseUrl !== undefined ||
    options.cacheName !== undefined
  ) {
    const loader = createPackLoader({
      fetch: options.fetch,
      caches: options.caches,
      baseUrl: options.baseUrl,
      cacheName: options.cacheName,
    });
    return loader.loadCategoryPack(category, {
      signal: options.signal,
      forceRefresh: options.forceRefresh,
    });
  }
  return getDefaultPackLoader().loadCategoryPack(category, options);
}

export function cacheCategoryPackOffline(
  category: CategoryId,
  onProgress?: (progress: OfflineCacheProgress) => void,
  options: StandaloneOfflineCacheOptions = {},
): Promise<OfflineCacheResult> {
  if (
    options.fetch !== undefined ||
    options.caches !== undefined ||
    options.baseUrl !== undefined ||
    options.cacheName !== undefined
  ) {
    const loader = createPackLoader({
      fetch: options.fetch,
      caches: options.caches,
      baseUrl: options.baseUrl,
      cacheName: options.cacheName,
    });
    return loader.cacheCategoryPackOffline(category, onProgress, {
      signal: options.signal,
    });
  }
  return getDefaultPackLoader().cacheCategoryPackOffline(category, onProgress, options);
}

export function getCachedCategoryStatus(
  category: CategoryId,
  deps: PackLoaderDeps = {},
): Promise<CachedCategoryStatus> {
  if (
    deps.fetch !== undefined ||
    deps.caches !== undefined ||
    deps.baseUrl !== undefined ||
    deps.cacheName !== undefined
  ) {
    const loader = createPackLoader(deps);
    return loader.getCachedCategoryStatus(category);
  }
  return getDefaultPackLoader().getCachedCategoryStatus(category);
}

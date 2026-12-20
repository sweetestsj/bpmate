# BPMate Architecture

BPMate is an offline-capable, mobile-first Progressive Web App (PWA) designed as a slide-first visual sign-out trainer for breast pathology fellows.

## 1. Stack & Build Architecture

- **Framework**: React 19 + TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`)
- **Bundler**: Vite 6 (`@vitejs/plugin-react`), configurable `base` via `VITE_BASE_PATH` (`normalizeBasePath`, defaulting `DEFAULT_BASE_PATH` to `'/bpmate/'`, with explicit `VITE_BASE_PATH=/` for root deployments)
- **Styling**: Tailwind CSS v4 (`@tailwindcss/vite`) with Neutral Darkroom palette (`#121316` canvas, `#1A1C20` cards, `#E5E7EB` foreground)
- **Offline PWA**: `vite-plugin-pwa` (Workbox `generateSW`, `registerType: 'autoUpdate'`, `display: 'standalone'`, subpath-safe `start_url`/`scope`/icons/`navigateFallback`)
- **Testing**: Vitest (`tests/unit/`, `tests/integration/` with `fake-indexeddb`, and `tests/runtime/`), Python `unittest` (`tests/pipeline/`), and build-time pack validation (`tsx scripts/validate-packs.ts`)
- **Image Procurement & Optimization Pipeline (Phase 2)**: Python 3.12 + Pillow (`scripts/pipeline/`) for open-access Wikimedia/PMC curation, composite panel splitting, and metadata-stripped WebP encoding
- **Static Deployment & Containers (Phase 4)**: GitHub Actions Pages workflow (`.github/workflows/deploy.yml`), Cloudflare Pages / static host caching & security headers (`public/_headers`), and reproducible Docker + Docker Compose v2 workflow (`Dockerfile`, `compose.yaml`, `docker/nginx.conf`, `.dockerignore`)

## 2. Pure Core, Thin Shell Layering

BPMate strictly separates deterministic domain logic from browser, storage, network, and DOM side effects:

```
┌──────────────────────────────────────────────────────────┐
│ Thin UI Shell (src/ui/, src/App.tsx) — Phase 1C          │
│ - Neutral Darkroom UI, pointer gestures, ladder drawer   │
├──────────────────────────────────────────────────────────┤
│ Thin Storage & Cache Shell (src/storage/) — Phase 1B     │
│ - IndexedDB + in-memory fallback, BroadcastChannel sync  │
│ - On-demand pack loader + Cache API prefetch + gen++     │
├──────────────────────────────────────────────────────────┤
│ Pure Domain Core (src/core/) — Phase 1A                  │
│ - ES2022 only: NO DOM, NO fetch, NO storage, NO timers   │
│ - Deterministic, <1 ms execution, fail-closed contracts  │
└──────────────────────────────────────────────────────────┘
```

### Boundary Enforcement
The pure-core boundary is enforced at three independent layers:
1. **TypeScript (`tsconfig.core.json`)**: Compiles `src/core/**/*` with `"lib": ["ES2022"]` and `"types": []` so any accidental reference to `window`, `document`, `fetch`, `indexedDB`, `localStorage`, or Node globals fails `npm run typecheck`.
2. **ESLint (`eslint.config.js`)**: Applies `no-restricted-globals`, `no-restricted-properties` (forbidding `Date.now` and `Math.random`), and `no-restricted-imports` to `src/core/**/*.ts`.
3. **Runtime Smoke Tests (`tests/runtime/core-isolation.test.ts` & `tests/runtime/pwa-deploy.test.ts`)**: Import `src/core/index.ts` in a clean environment to verify zero browser/storage/network imports, and execute real production Vite builds across default (`/bpmate/`) and explicit root (`/`) base paths to audit PWA manifests, Service Worker precaching, and subpath route matching.

## 3. Pure Domain Core (`src/core/`)

| Module | Responsibility |
| --- | --- |
| `src/core/types.ts` | Canonical domain types (`CategoryId`, `CATEGORIES`, `PathologyCase`, `CategoryPack`, `HeSlide`, `IhcSlide`, `CaseProgress`, `AppSettings`, `ProgressState`, `ValidationResult<T>`). |
| `src/core/schema.ts` | Fail-closed runtime validators (`validateCase`, `validateCategoryPack`, `validateProgressBackup`, `isAllowedOpenLicense`). Never throws on `null`, `undefined`, primitives, cyclic objects, hostile getters, or prototype-pollution keys. Enforces open-access licenses (`CC0`, `CC-BY`, `CC-BY-SA`, `Public Domain`), valid slide URLs, positive dimensions, and non-empty `heSlides`. |
| `src/core/ladder.ts` | Pure 5-step Sign-Out Ladder state machine (`0` Slide Only → `1` Architecture Clue → `2` Cytology Clue → `3` Order IHC → `4` Sign-Out Diagnosis & Pearls). Guarantees `isIhcVisible(state)` is strictly `false` for steps `0..2` and `true` for steps `3..4`, and `isDiagnosisVisible(state)` is strictly `step === 4`. |
| `src/core/navigation.ts` | Pure deterministic case sorting (`order`, then ASCII `id`), difficulty filtering (`core`, `consult`, `all`), `getCategoryProgressSummary`, wrap-around `getNextCaseIndex`, and non-intrusive `buildReviewQueue` (`review-again` prioritized before `needed-hints`, ordered deterministically). |
| `src/core/progress.ts` | Pure state reducer (`createInitialProgressState`, `recordCaseOutcome`, `updateSettings`), symmetric per-case Last-Write-Wins `mergeProgressStates` for cross-tab sync, legacy v0 migration (`migrateProgressState`), deterministic `serializeProgressBackup`, and fail-closed `parseProgressBackup`. |
| `src/core/generation.ts` | Monotonic generation guard (`createGenerationGuard`) providing `{ next, isCurrent, current, invalidate }` to cancel stale async storage/network/cache-hit commits. |
| `src/core/viewport.ts` | Pure pinch-to-zoom and pan clamping (`MIN_SCALE = 1`, `MAX_SCALE = 6`, `ZOOMED_EPSILON = 0.01`, `isViewportZoomed`), focal-point `zoomAtPoint`, `panBy`, `doubleTapToggle`, and idempotent `transformSignature`. Handles `NaN`, `Infinity`, `-0`, and zero-size viewports fail-closed. |
| `src/core/index.ts` | Public barrel export for `src/core/`. |

## 4. Thin Storage & Cache Shell (`src/storage/`)

`src/storage/` bridges the pure ES2022 domain core with browser persistence, cross-tab messaging, network fetches, and Cache API offline storage while preserving instant deterministic baselines and `gen++` race safety.

| Module | Responsibility |
| --- | --- |
| `src/storage/progressStore.ts` | IndexedDB store (`bpmate-db`, object store `progress`, record key `v1`) with graceful in-memory fallback when `indexedDB` is unavailable or throws. Exposes an anti-flash hydration gate (`hydrate()`, `isHydrated()`), legacy v0 migration (`migrateProgressState`), monotonic `createGenerationGuard()` (`gen++`) write/hydrate/replace guards (merging pre-hydration mutations with persisted IDB state while keeping `'replace'` imports authoritative), fail-closed live cross-tab sync over `BroadcastChannel('bpmate-progress-sync')` with `window` `storage` event fallback, `instanceId` self-echo suppression, and `mode`/`epoch`-aware `'replace'` propagation (using `mergeProgressStates` LWW for merges), fail-closed JSON backup export/import (`exportBackupJson`, `importBackupJson`), deterministic `flush()`, and `dispose()`. |
| `src/storage/packLoader.ts` | Stateful `createPackLoader(deps?)` controller and standalone helpers (`loadCategoryPack`, `cacheCategoryPackOffline`, `getCachedCategoryStatus`). Resolves `/packs/<category>.json` and relative slide URLs against Vite `BASE_URL` (or `baseUrl`), validates fail-closed via `validateCategoryPack` + category match, caches in memory and Cache API (`bpmate-packs-v1`), falls back to Cache API when `fetch` fails offline, cancels superseded `AbortController` fetches (resetting `snapshot.loading = false` on all abort paths), and enforces `createGenerationGuard()` (`gen++`) on **all** commit paths including in-memory cache-hit fast paths. Also prefetches pack JSON plus deduplicated `heSlides` and `ihcSlides` URLs into `bpmate-packs-v1` with `{ cachedCount, totalCount }` progress reporting, post-dispose/abort guards, and fail-closed `cache.put` error handling when `caches` is unavailable or full. |
| `src/storage/index.ts` | Public barrel export for `src/storage/`. |

## 5. Thin UI Shell (`src/ui/` & `src/App.tsx`) — Phase 1C

The UI layer implements a slide-first **Neutral Darkroom** interface (`#121316` canvas, `#1A1C20` cards, `#E5E7EB` primary text, `#2A2D34` subtle borders, `#9CA3AF` secondary text) clamped to `100dvh` with `@media (prefers-reduced-motion: reduce)` support and non-blocking HUD overlays (`pointer-events: none` container with `pointer-events: auto` only on interactive controls).

| Module | Responsibility |
| --- | --- |
| `src/App.tsx` | Top-level application shell wiring `createProgressStore()` and `createPackLoader()`. Holds persisted difficulty filter, active category, and progress UI behind the `store.isHydrated()` anti-flash gate (rendering a neutral `#121316` darkroom skeleton whose slide placeholder matches the responsive `44dvh`/`54dvh`/`60dvh` heights), holds `slide-loading-state` until the active category pack load settles (avoiding Render-1 empty-pack flashes and duplicate hydrated-store fetches), subscribes to live cross-tab sync, guards category switches with `createGenerationGuard()` (`gen++`), auto-expands the Sign-Out Ladder when advancing/unlocking Steps 1, 2, or 4 (or Step 3 when a case has no `ihcSlides`) while preserving collapsed state on Step 3 with `ihcSlides` so the newly loaded IHC slide stays prominent, and cleanly resets case ladder and slide viewport on navigation, empty-filter transitions, and outcomes. |
| `src/ui/HeaderBar.tsx` | Compact header (2 slim rows on mobile, single row on `sm:`+) displaying category & non-truncating zero-padded counter (`Papillary · 04/28`), prev/next case buttons, difficulty filter pills (`Core`/`Consult`/`All` on mobile, full labels on `sm:`+ while preserving full `aria-label`s), Review Queue badge/button (`Queue` on mobile), and Category Map trigger (`Map` on mobile). |
| `src/ui/ClinicalStemBar.tsx` | Spoiler-free clinical stem bar showing the full clinical stem without `line-clamp-*` truncation (`break-words` wrapping on mobile and desktop), difficulty tag, and concise `Flagged`/`Reviewed` status badge (`getCaseStatusBadgeLabel`, omitted when `'unseen'`). |
| `src/ui/SlideViewer.tsx` | Adaptive-height centerpiece slide viewer (`h-[44dvh] min-h-[200px] max-h-[58dvh] sm:h-[54dvh] md:h-[60dvh]` collapsed; `h-[28dvh] min-h-[150px] max-h-[38dvh] sm:h-[36dvh]` expanded; `100dvh` in fullscreen) powered by `src/core/viewport.ts` (`transformOrigin: 0 0`). Keys the viewer by slide/case identity and resets transform, pointer/touch tracking, zoom badge, and cursor cleanly to `1.0×` across slide switches and image retries, applying imperative CSS `transform` updates only when `transformSignature(next)` changes (`lastSignatureRef`) and storing unrounded scale in `zoomStore` so UI and gesture states share `isViewportZoomed` identically. Uses persistent native `{ passive: false }` Touch Event listeners (`touchstart`/`touchmove`/`touchend`/`touchcancel` reading live `e.touches` with `preventDefault()` on `touchmove` and multi-touch `touchstart`) so Android Chrome never hijacks zoomed drags or leaks stale pointer IDs—handling 1-finger zoomed pan, simultaneous 2-finger pinch+pan pivoting `zoomAtPoint` on `prevMid` before `panBy(midDx, midDy)` for zero focal drift, `< 4px` pinch-ref clearing, smooth `2 → 1` and `3 → 2` transitions, double-tap zoom toggle, and 1× horizontal power swipe—while guarding `PointerEvent` handlers against `pointerType === 'touch'` on native-touch environments/gestures so mouse/pen drag and synthetic pointer tests remain intact. Also provides a non-blocking `Drag to pan` hint when zoomed, mouse wheel zoom, double-click zoom toggle, `ArrowLeft`/`ArrowRight` H&E power switching (`Low 2×–4×`, `Medium 10×`, `High 20×–40×`), seamless H&E ↔ IHC switching, spoiler-free attribution/license popover (`i`), Fullscreen API with CSS fixed-inset fallback (with a `window` `Escape` listener so closing the popover never traps fullscreen), and graceful offline/image-error retry states. |
| `src/ui/SignOutLadder.tsx` | Progressive 5-stage Sign-Out Ladder driven strictly by `src/core/ladder.ts`, featuring a sticky single-row frosted toolbar (`Sign-Out Ladder`, `Step X/4`, `Reveal Next Step`, `Expand Panel`/`Collapse Panel` with compact mobile labels preserving `aria-label`s), comfortable `min-h-[40px]` step accordion tap targets with locked/unlocked status indicators, and auto-scroll targeting Step 4 when diagnosis becomes visible (both `0 → 4` and `3 → 4`) or Step 3 only when IHC becomes visible without diagnosis (`!diagnosisVisible`). Enforces the **hidden-IHC DOM invariant**: IHC stain names, stain slide URLs, and interpretations are completely omitted from the DOM before Step 3 (`isIhcVisible(ladder) === true`), and diagnosis/differentials/WHO criteria/sign-out pearls/citations (`rel="noopener noreferrer"`) appear strictly at Step 4 (`isDiagnosisVisible(ladder) === true`). |
| `src/ui/OutcomeBar.tsx` | Simplified thumb-friendly 3-button bottom bar (`‹ Prev` \| `Review`/`Flagged` toggle \| `Next ›`): `‹ Prev` steps backward (`disabled` when `totalFilteredCases <= 1`), `Review`/`Flagged` toggles `'review-again'` vs `'nailed-it'` in place (updating the manual Review Queue live without losing place and unflagging legacy `'needed-hints'` entries cleanly), and `Next ›` records unseen cases as completed (`'nailed-it'`) while preserving flagged status before advancing via `getNextCaseIndex` and resetting ladder/viewport. |
| `src/ui/CategoryMapModal.tsx` | Modal drawer to browse all 6 categories, inspect completion/review summaries and offline cache status, toggle difficulty filter, trigger on-demand offline pack/slide caching (`cacheCategoryPackOffline`), jump to specific cases, and export/import JSON backups fail-closed. |
| `src/ui/ReviewQueueModal.tsx` | Optional manual Review Queue drawer driven by `buildReviewQueue` (`review-again` prioritized before `needed-hints`), instructing users to tap `Review` and letting them jump directly to queued cases without interrupting normal forward progression. |
| `src/ui/slideUtils.ts` | Pure UI formatting, H&E power ordering (`low` → `medium` → `high`), pinch geometry, CSS transform stringification, external `http(s)` URL guards, backwards-compatible `getOutcomeLabel`, and concise `getCaseStatusBadgeLabel` (`Flagged`/`Reviewed`/`null`). |

## 6. Fellowship Categories & Populated Case Packs (Phase 3)

Cases are grouped into 6 modular JSON packs served under `/packs/<slug>.json` with WebP slide assets stored under `/slides/<category>/<case-id>/*.webp` (43 curated fellowship cases and 141 unique optimized WebP slides total, spanning both `core` and `consult` difficulties in every category):
1. `mimics` — Benign Mimics of Malignancy (`/packs/mimics.json`, 7 cases)
2. `intraductal-lobular` — Intraductal & Lobular Proliferations (`/packs/intraductal-lobular.json`, 7 cases)
3. `papillary` — Papillary Lesions (`/packs/papillary.json`, 6 cases)
4. `invasive-special` — Invasive & Special Types (`/packs/invasive-special.json`, 8 cases)
5. `fibroepithelial-spindle` — Fibroepithelial & Spindle Cell Lesions (`/packs/fibroepithelial-spindle.json`, 7 cases)
6. `biomarkers-other` — Biomarkers & Other Entities (`/packs/biomarkers-other.json`, 8 cases)

## 7. PWA, Subpath Base-URL & Offline Caching Strategy

- **Base-Path Normalization (`vite.config.ts`)**: `normalizeBasePath(process.env.VITE_BASE_PATH)` defaults empty/unset inputs to `DEFAULT_BASE_PATH` (`'/bpmate/'`), normalizes explicit paths (including `.` segments such as `./` → `/` and `./bpmate/` → `/bpmate/`) to start and end with `/`, and fails closed to `DEFAULT_BASE_PATH` (`'/bpmate/'`) on `..` traversal, encoded traversal, URL schemes/colons, `?` queries, `#` hashes, backslashes, or whitespace/null bytes. Vite `base`, `VitePWA` `scope`, `manifest.start_url`, `manifest.scope`, `manifest.icons[].src`, `workbox.navigateFallback`, and `index.html` (`%BASE_URL%icons/icon.svg` and `%BASE_URL%icons/icon-192.png`) all derive from this normalized base path so default subpath hosting (`/bpmate/`, including Tailscale Funnel and GitHub Pages) and explicit root hosting (`/`) work identically.
- **Runtime Subpath Asset Resolution**: `src/storage/packLoader.ts` resolves `/packs/<category>.json` and `/slides/...` paths against `import.meta.env.BASE_URL` (or an explicit `baseUrl` override) via `normalizeBaseUrl` and `resolvePackAssetUrl` with zero double slashes.
- **App Shell Precache**: Workbox precaches only the lightweight app shell (`js`, `css`, `html`, `ico`, `png`, `svg`, `woff2`, `includeManifestIcons: false`) with `globIgnores: ['slides/**', 'packs/**']` and `navigateFallbackDenylist: [/\/(?:packs|slides)\//i]` so initial SW install stays minimal (<500 KiB) and never eagerly downloads slide packs.
- **Case Packs (`/packs/*.json`)**: On-demand `StaleWhileRevalidate` (`bpmate-packs-v1`, max 24 entries, 30-day TTL, matching `/\/packs\/[^/?#]+\.json(?:[?#].*)?$/i` at both `/` and `/bpmate/`) plus explicit per-category offline prefetching (`cacheCategoryPackOffline`).
- **Slide Images (`/slides/*`)**: On-demand `CacheFirst` (`bpmate-slides-v1`, max 500 entries, 90-day TTL, matching `/\/slides\/.+\.(?:webp|jpe?g|png)(?:[?#].*)?$/i` at both `/` and `/bpmate/`) for fast zero-revalidation offline viewing of immutable WebP slides.
- **Darkroom Startup**: `index.html`, `src/index.css`, and manifest (`theme_color: #121316`, `background_color: #121316`, `display: 'standalone'`) match the neutral darkroom canvas to eliminate startup flash.

## 8. Open-Access Procurement, Panel Splitting & Pack Validation Pipeline — Phase 2

Phase 2 provides repeatable offline-curatable procurement, multi-panel splitting, WebP optimization, and CI-runnable pack validation under `scripts/` while maintaining the pure-core / thin-shell separation.

### Python Procurement & Image Pipeline (`scripts/pipeline/`)

| Module | Responsibility |
| --- | --- |
| `scripts/pipeline/common.py` | Pure, zero-I/O deterministic helpers (`normalize_open_license`, `is_allowed_open_license`, `has_forbidden_license_terms`, `strip_html_tags`, `sanitize_slug`, `sanitize_filename`, `parse_caption`, `magnification_to_power`). Maintains exact license allowlist parity with `src/core/schema.ts` (`CC0`, `CC-BY`, `CC-BY-SA`, `Public Domain`, `PD-*`), failing closed on NC/ND (including digit-adjacent `NC4.0`/`ND4.0`), commercial prohibitions, unknown modifiers/versions, malformed inputs, and reserved prototype/filesystem slugs while allowing `unrestricted use` prose. |
| `scripts/pipeline/fetch_wikimedia.py` | Wikimedia Commons MediaWiki Action API fetcher (`--query`, `--category`, `--contributor` modes). Separates pure parameter construction (`build_wikimedia_query_params`) and fail-closed JSON filtering (`parse_wikimedia_response` enforcing MIME allowlists, `min_dim >= 500`, valid HTTP(S) URLs, non-contradictory `UsageTerms`, and open licenses) from staged image download I/O. |
| `scripts/pipeline/fetch_pmc.py` | PubMed Central Open Access fetcher combining E-utilities (`esearch.fcgi` automatically scoped with `open access[filter]` + `efetch.fcgi` JATS XML) and `oa.fcgi` package lookup. Pure XML/JSON parsers (`_safe_parse_xml` blocking `<!ENTITY>` and inline DTDs against XXE, `parse_oa_fcgi_response` marking `retracted: True` and dropping NC/ND packages, and `parse_pmc_jats_xml` rejecting retracted PMCIDs, verifying `<ali:license_ref>`/`<license-p>` while stripping only the exact literal Springer Nature CC-BY third-party boilerplate sentence without wildcards, failing closed on restrictive figure captions, and extracting `<fig>`/`<graphic>` captions) pair with traversal-safe `.tar.gz` extraction (`extract_safe_pmc_images_from_tar` rejecting `..`, absolute paths, symlinks, and oversized members). |
| `scripts/pipeline/split_panels.py` | Deterministic Pillow composite figure splitter (`detect_gutters`, `split_image_panels`, `split_panels_file`, `crop_panel_borders`, `crop_corner_label`, `parse_grid_spec`). Computes row/column luminance profiles to detect uniform white (`mean >= 248.0`) or dark (`mean <= 28.0`) gutters separating `2×1`/`1×2`/`2×2`/`2×3` panels, converts CMYK/non-PNG modes safely before saving, supports explicit `RxC` grids or auto-detection, and cleanly strips corner letter labels (`A`/`B`/`C`/`D`) and border margins. |
| `scripts/pipeline/optimize_slide.py` | Deterministic quality gate and WebP encoder (`compute_sharpness_score`, `to_clean_rgb`, `optimize_slide_image`, `optimize_slide_file`). Enforces minimum short-side dimensions (`>= 500px`), Pillow `FIND_EDGES` variance sharpness (`>= 20.0`, or `12.0` on visually verified pale-field 40×/100× oil-immersion stains), EXIF orientation transposition, alpha-on-white flattening, full EXIF/XMP/ICC metadata stripping, LANCZOS downscaling (`max_dim = 1200` for curated packs, default `1600`), and SHA-256 checksum reporting. |
| `scripts/pipeline/requirements.txt` | Python pipeline runtime dependencies (`pillow>=10.0.0`). |

### Build-Time & CI Pack Validator (`scripts/validate-packs.ts`)

`scripts/validate-packs.ts` (invoked via `npm run validate:packs -- --require-all` in CI) validates populated `public/packs/*.json` packs and `public/slides/*` assets against the exact runtime domain contracts:

1. **Shared Core Schema**: Imports `CATEGORY_IDS` and `validateCategoryPack` from `src/core` so build-time validation cannot drift from runtime validation.
2. **Zero-Dependency Binary Image Verification**: Parses real WebP (`VP8 `, `VP8L`, `VP8X`), PNG (`IHDR` requiring `ihdrLength === 13` and `>= 29` bytes), and JPEG (`SOF*`) headers (`parseImageDimensions`), verifying format-vs-extension match, actual short-side resolution (`>= 500px`), and metadata-to-binary dimension parity within `±2px` tolerance.
3. **Security & Pedagogical Guardrails**: Enforces filename-to-category matching (`<category>.json`), globally unique case IDs across packs, spoiler-free `clinicalStem` (`hasDiagnosisSpoiler`, normalizing punctuation/hyphens/apostrophes, trailing parenthetical acronyms, and short-acronym boundaries), and traversal-safe `/slides/...` asset resolution (`resolveSafeLocalSlidePath` + symlink `realpathSync` containment verifying both `public/slides` and slide files stay strictly within `public/`).
4. **Full-Catalog CI Enforcement**: CI runs `npm run validate:packs -- --require-all` on every PR and push to guarantee all 6 category packs remain populated, schema-valid, open-access licensed, and backed by verified WebP slide assets.

## 9. Static Deployment Config — Phase 4

BPMate ships zero-backend static artifacts (`dist/`) supporting both root-domain and subpath origins:

1. **GitHub Pages (`.github/workflows/deploy.yml`)**:
   - Triggers on `push` to `main` and manual `workflow_dispatch` under `concurrency: pages` with `contents: read`, `pages: write`, and `id-token: write` permissions.
   - Runs `npm ci`, `npm run typecheck`, `npm run validate:packs -- --require-all`, and `VITE_BASE_PATH=/bpmate/ npm run build`.
   - Audits `dist/sw.js` `precacheAndRoute` entries to verify zero `slides/` or `packs/` files are precached, then uploads `dist/` with `actions/upload-pages-artifact@v3` and deploys via `actions/deploy-pages@v4`.
2. **Cloudflare Pages & Root Static Hosts (`public/_headers`)**:
   - Build with `VITE_BASE_PATH=/ npm run build` (overrides the `/bpmate/` default to root `/`, output directory `dist`).
   - `public/_headers` is copied into `dist/_headers` and configures `public, max-age=31536000, immutable` for `/slides/*` and `/assets/*`, `public, max-age=0, must-revalidate` for `/` and `/index.html`, `no-cache` for `/sw.js`, `/registerSW.js`, and `/manifest.webmanifest`, `stale-while-revalidate` for `/packs/*`, and baseline security headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`).
3. **Docker & Docker Compose (`Dockerfile`, `compose.yaml`, `docker/nginx.conf`, `.dockerignore`)**:
   - **Multi-stage `Dockerfile`**:
     - `toolchain` (`node:22-bookworm-slim` + `python3` and `python3-pil` via `apt-get`, `npm ci`) provides the shared Node + Pillow build/test environment.
     - `dev` exposes Vite HMR on port `5173` (`--host 0.0.0.0 --port 5173`).
     - `test` runs the full CI verification suite (`typecheck`, `lint`, `npm test`, `test:pipeline`, `validate:packs -- --require-all`, `build`).
     - `builder` defaults to `ARG VITE_BASE_PATH=/bpmate/`, builds `dist/`, and asserts `dist/sw.js` `precacheAndRoute` excludes `slides/` and `packs/`. Use `--target builder --build-arg VITE_BASE_PATH=/` when exporting static root-domain assets (e.g., Cloudflare Pages).
     - `app` (`nginxinc/nginx-unprivileged:1.27-alpine`) runs non-root (UID `101`) on port `8080`, copying `/app/dist` into `/usr/share/nginx/html/bpmate` with a `/healthz` `HEALTHCHECK`.
   - **`docker/nginx.conf`**: Listens on `8080` with `absolute_redirect off;` (so custom `BPMATE_PORT` overrides never redirect to internal `:8080`), enables gzip compression (`text/html` via `gzip on`, `text/css`, `application/javascript`, `application/json`, `image/svg+xml`, `application/manifest+json`), serves `/healthz` (`200 text/plain "ok\n"`, `Cache-Control: no-store`), redirects `/bpmate` → `/bpmate/` (`301`), and handles **both** prefix-preserved (`/bpmate/...`, e.g., `http://127.0.0.1:6270/bpmate/` or `tailscale funnel --set-path=/bpmate http://127.0.0.1:6270/bpmate`) and prefix-stripped (`/...`, e.g., `tailscale funnel --set-path=/bpmate 6270`) requests seamlessly without conflict:
     - Mirrors `public/_headers` cache policies on both `/bpmate/...` (root `/usr/share/nginx/html`) and `/...` (root `/usr/share/nginx/html/bpmate`): `no-cache, no-store, must-revalidate` on `sw.js`, `registerSW.js`, and `manifest.webmanifest` (`application/manifest+json; charset=utf-8`); `stale-while-revalidate` on `packs/`; `immutable` on `slides/` and `assets/`; `public, max-age=86400` on `icons/`; `max-age=0, must-revalidate` on `/`, `/index.html`, `/bpmate/index.html`, and SPA fallback HTML.
     - Enforces `try_files $uri =404;` (with zero `Cache-Control` and all 4 security headers) for missing files under both `/bpmate/{packs,slides,assets,icons}/` and `/{packs,slides,assets,icons}/` (never falling back to `index.html`).
     - Uses `try_files $uri $uri/ /bpmate/index.html;` under `location ^~ /bpmate/` and `try_files $uri $uri/ /index.html;` under `location /`, repeating all 4 security headers (`always`) in every `location` block that sets `add_header`.
   - **`compose.yaml`**: Exposes `app` (`read_only: true`, `tmpfs` for `/tmp` and `/var/cache/nginx`, `no-new-privileges:true`, `/healthz` healthcheck, loopback-bound `${BPMATE_BIND:-127.0.0.1}:${BPMATE_PORT:-6270}:8080` — default host port `6270` = 4-digit ASCII hex of `"bp"` from `bpmate`: `'b'=0x62`, `'p'=0x70`, mapped to internal container port `8080` — safe behind Tailscale Funnel and Colima SSH port-forwarding), `dev` (`profiles: ["dev"]`, bind-mount `.:/app` + anonymous `/app/node_modules`, `${BPMATE_DEV_PORT:-5173}:5173`), and `test` (`profiles: ["test"]`).
4. **macOS `launchd` Auto-Deploy Tooling (`scripts/mac-auto-deploy.sh`, `scripts/install-mac-autodeploy.sh`)**:
   - **`scripts/mac-auto-deploy.sh`**: Bash 3.2-compatible (`set -euo pipefail`) script invoked at login and every 60 seconds. Prepends `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin` to `PATH` (ensuring Homebrew/Colima/Docker precede system tools under `launchd`, with optional `BPMATE_PREPEND_PATH` override for custom shims/tests); supports `BPMATE_REPO_DIR`, `BPMATE_BRANCH`, `BPMATE_LOCK_DIR`, and `BPMATE_STALE_LOCK_SECONDS` (default `120`) overrides; exits `0` gracefully with timestamped logs when `BPMATE_REPO_DIR`/`HOME` is unset, the repository or Docker/Colima daemon is unavailable (reboot-safe), or `git fetch` fails transiently; coordinates on a fixed shared `/tmp/bpmate-autodeploy.lock` path (so `launchd` and interactive macOS shells share the same lock despite `TMPDIR` differences) with atomic `pid` writes (`tmp` + `mv`), owner-checked `cleanup()`, overflow- and non-UTF8-safe PID parsing, age-based recovery for missing/empty/corrupt/zero PID locks, and a secondary `${LOCK_DIR}.recover` lock + atomic `mv` stale-directory removal to prevent TOCTOU lock stealing; resolves `FETCH_HEAD` before `refs/remotes/origin/$BRANCH`; persists `.git/bpmate-deploy-pending` before pulling and removes it only after `docker compose up -d --build --force-recreate --wait app` succeeds so transient Compose failures automatically retry on the next 60s tick; stays quiet when `HEAD` matches or contains `FETCH_HEAD` and no pending marker exists; and relies on `compose.yaml`'s Colima SSH port-forwarding-safe `127.0.0.1:${BPMATE_PORT:-6270}:8080` binding.
   - **`scripts/install-mac-autodeploy.sh`**: Idempotent installer (`--uninstall`, `-h`/`--help`, plus `BPMATE_REPO_DIR`, `BPMATE_LAUNCHAGENTS_DIR`, `BPMATE_LOGS_DIR`, and `BPMATE_LAUNCHCTL_BIN` overrides) using `CDPATH='' cd --` for relative paths, XML-escaping (`&`, `<`, `>`, `"`, `'`) all paths, atomically writing `~/Library/LaunchAgents/com.bpmate.autodeploy.plist` (`Label: com.bpmate.autodeploy`, `RunAtLoad: true`, `StartInterval: 60`, `StandardOutPath`/`StandardErrorPath` at `~/Library/Logs/bpmate-autodeploy.log`, and `EnvironmentVariables` for `PATH`, `HOME`, and `BPMATE_REPO_DIR`), backing up any existing plist so failed `launchctl bootstrap` rolls back cleanly (or removes a freshly written plist on initial install failure), and reloading via `launchctl bootout` + `launchctl bootstrap` under `gui/$(id -u)`. Install in one line via `cd ~/projects/bpmate && git pull && bash scripts/install-mac-autodeploy.sh`.


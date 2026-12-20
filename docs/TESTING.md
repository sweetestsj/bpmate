# BPMate Testing Guide

BPMate uses a deterministic **three-tier testing strategy** designed to keep pure domain checks sub-millisecond while still verifying real runtime and build invariants.

## 1. Commands

| Command | Purpose |
| --- | --- |
| `npm run typecheck` | Runs `tsc --noEmit` (full app + tests) and `tsc --noEmit -p tsconfig.core.json` (strict ES2022 pure-core isolation check). |
| `npm run lint` | Runs ESLint across `src/` and `tests/`, enforcing TypeScript, React Hooks, and `src/core/` purity restrictions. |
| `npm test` | Runs the complete Vitest suite (`tests/unit/` + `tests/integration/` + `tests/runtime/`). |
| `npm run test:unit` | Runs Tier 1 pure unit tests under `tests/unit/`. |
| `npm run test:integration` | Runs Tier 2 integration and concurrency race tests under `tests/integration/`. |
| `npm run test:runtime` | Runs Tier 3 real-runtime verification tests under `tests/runtime/`. |
| `npm run test:pipeline` | Runs Python `unittest` pipeline suite (`python3 -m unittest discover -s tests/pipeline`). |
| `npm run validate:packs` | Runs `tsx scripts/validate-packs.ts` against `public/packs/` and `public/slides/` (supports `--require-all`, `--json`). |
| `npm run build` | Builds the production Vite + React + Tailwind + Workbox PWA bundle into `dist/` (defaults to `VITE_BASE_PATH=/bpmate/`; override with `VITE_BASE_PATH=/` for root deployments). |
| `docker compose run --rm test` | Executes the full verification suite (`typecheck`, `lint`, `npm test`, `test:pipeline`, `validate:packs -- --require-all`, `build`) inside the reproducible Node 22 + Python/Pillow container. |
| `docker compose up -d --build --wait app` | Builds and starts the production unprivileged Nginx container bound to `127.0.0.1:6270` (`BPMATE_BIND`/`BPMATE_PORT`; default `6270` = ASCII hex of `"bp"` from `bpmate`: `'b'=0x62`, `'p'=0x70`, mapped to internal container port `8080`), serving both `/bpmate/` and prefix-stripped `/` routes, and waits for `/healthz` to become healthy. |
| `docker compose --profile dev up dev` | Starts the containerized Vite HMR dev server on port `5173` (`BPMATE_DEV_PORT`). |

## 2. Three-Tier Test Architecture

### Tier 1 — Pure Unit Tests (`tests/unit/`)
- **Target speed**: `< 1 ms` per test, zero network, zero DOM, zero mocking of core modules.
- **Suites in Phase 1A**:
  - `tests/unit/schema.test.ts`: Validates `isAllowedOpenLicense` (CC0, CC-BY, CC-BY-SA, Public Domain vs CC-BY-NC/ND/Copyright), `validateCase`, `validateCategoryPack`, and `validateProgressBackup`. Explicitly probes `null`, `undefined`, primitives, cyclic objects, throwing getters, prototype-pollution keys (`__proto__`, `constructor`, `prototype`), invalid URLs, zero/negative dimensions, empty `heSlides`, duplicate pack IDs, and cross-category mismatches.
  - `tests/unit/ladder.test.ts`: Verifies the 5-stage Sign-Out Ladder (`0..4`), `advanceLadder` saturation at 4, monotonic `unlockToStep`, `resetLadder`, and the strict **hidden-IHC invariant** (`isIhcVisible` is strictly `false` on steps `0`, `1`, `2`, and `true` on `3`, `4`; `isDiagnosisVisible` is strictly `step === 4`).
  - `tests/unit/navigation.test.ts`: Verifies deterministic sorting (`order` then ASCII `id`), difficulty filtering (`core`, `consult`, `all`), `getCategoryProgressSummary` (including empty packs with zero `NaN`), wrap-around `getNextCaseIndex` (`next`/`prev`, negative/non-finite inputs, empty lists), and non-intrusive `buildReviewQueue`.
  - `tests/unit/progress.test.ts`: Verifies `createInitialProgressState`, `recordCaseOutcome` (including out-of-order timestamp rejection and invalid key guard), idempotent `updateSettings`, symmetric/commutative/associative per-case LWW `mergeProgressStates` (including exact timestamp ties), `migrateProgressState` across legacy v0 shapes, and `serializeProgressBackup` / `parseProgressBackup` fail-closed round-trips.
  - `tests/unit/generation.test.ts`: Verifies monotonic `next()`, `isCurrent()`, `current()`, and `invalidate()` behavior across concurrent async interleavings and invalid tokens (`NaN`, `-1`, floats).
  - `tests/unit/viewport.test.ts`: Verifies `MIN_SCALE = 1`, `MAX_SCALE = 6`, pan bounds clamping, focal-point preservation in `zoomAtPoint`, `doubleTapToggle`, idempotent `transformSignature` (including `-0` normalization), and fail-closed safety on zero/negative/NaN/Infinity viewport sizes and inputs.
  - `tests/unit/slideUtils.test.ts`: Verifies H&E power sorting (`low` → `medium` → `high`), magnification label formatting, zero-padded case counters, CSS `translate3d`/`scale` formatting with `-0`/`NaN` safety, two-pointer pinch geometry, `http(s)` external URL filtering, and case selection retention.
  - `tests/unit/validatePacks.test.ts`: Verifies pure binary header parsers (`parsePngDimensions` including truncated `<29`-byte / invalid-IHDR rejection, `parseJpegDimensions` baseline/progressive, `parseWebpDimensions` `VP8 `/`VP8L`/`VP8X`, fail-closed handling on truncated/corrupted/zero-dim buffers), `hasDiagnosisSpoiler` (punctuation, hyphenation, curly apostrophes, parenthetical acronyms, and short-acronym boundaries), and `resolveSafeLocalSlidePath` (blocking `..`, encoded traversal, backslashes, null bytes, and non-`/slides/` assets).
  - `tests/pipeline/test_pipeline.py` (Python Tier 1 + synthetic image checks): Verifies `scripts/pipeline/common.py` (license allowlist parity, `NC4.0`/`ND4.0`/commercial-prohibition/unknown-suffix/unknown-version/`PDF`/proprietary fail-closed rejection, `unrestricted use` acceptance, HTML stripping, slug sanitization including `__proto__` and traversal tokens, caption magnification/IHC stain/panel-hint parsing), `fetch_wikimedia.py` (API parameter builders and fail-closed `extmetadata` parsing including `UsageTerms` word-boundary safety), `fetch_pmc.py` (`esearch`, `oa.fcgi` retracted flag propagation, JATS XML XXE/NC/retracted-PMCID rejection, exact Springer Nature CC-BY third-party boilerplate handling with wildcard-injection fail-closed checks and restrictive figure caption rejection, and traversal/symlink-safe `.tar.gz` extraction), `split_panels.py` (white 2×2 and dark 2×3 gutter detection, CMYK JPEG to PNG/WebP conversion, corner label cropping, CLI file outputs), and `optimize_slide.py` (sharpness/blurry/low-res rejection, LANCZOS resize, EXIF stripping, and clean WebP encoding).

### Tier 2 — Integration & Wiring Tests (`tests/integration/`)
- `tests/integration/progressStore.test.ts`: Exercises real IndexedDB semantics via `fake-indexeddb` across store restarts, anti-flash hydration ordering (`isHydrated()` gate + concurrent `hydrate()` calls), legacy v0 migration on hydrate, JSON export/import round-trips (`merge` & `replace`) plus fail-closed malformed/prototype-polluted backup rejection, live cross-tab LWW sync and `'replace'` epoch propagation via in-process `BroadcastChannel` (verifying zero self-echo loops and fail-closed handling of hostile getter payloads) and `window` `storage` event fallback, `gen++` stale async read/write/pre-hydration merge race guards, and graceful in-memory fallback when `indexedDB` is unavailable or throws.
- `tests/integration/packLoader.test.ts`: Exercises on-demand `/packs/<category>.json` fetching, `BASE_URL` asset path resolution, fail-closed rejection on HTTP 404 / malformed JSON / invalid licenses / category mismatches, adversarial `gen++` + `AbortController` concurrency race probes (slow vs fast requests, rogue late resolutions ignoring `AbortSignal`, cache-hit fast paths interleaved with synchronous/in-flight requests, and `snapshot.loading` reset across all abort stages), Cache API (`bpmate-packs-v1`) offline slide + JSON prefetching with `{ cachedCount, totalCount }` progress, post-dispose/abort safety, `QuotaExceededError` fail-closed handling, offline fallback when `fetch` fails, and graceful degradation when `caches` is unavailable.
- `tests/integration/appUi.test.tsx`: Exercises the React Neutral Darkroom UI (`@testing-library/react` + `jsdom` + `fake-indexeddb`, opted into JSDOM per-file via `@vitest-environment jsdom` so Node runtime tests remain unpolluted): anti-flash startup gate holding persisted `difficultyFilter` & `activeCategory` behind `store.isHydrated()`, zero Render-1 `slide-empty-pack-state` flash and single non-aborted initial pack fetch on hydrated mount (`<Profiler>` + fetch/abort spy), strict hidden-IHC & hidden-diagnosis DOM invariants across Ladder Steps `0..4`, 1-tap `OutcomeBar` persistence + ladder/viewport reset + manual `ReviewQueueModal`, `SlideViewer` multi-power switching (`Low`/`Medium`/`High` + keyboard + pinch/pan/wheel/double-click/swipe), zoom badge/cursor reset across `Low`↔`Med`, `Low`↔`IHC`, and image-error retry, idempotent `style.transform` DOM write verification, non-blocking HUD (`pointer-events: none`), fullscreen fallback & `window` `Escape` exit after closing attribution popover, spoiler-free attribution popover, `CategoryMapModal` `gen++` race safety, offline pack caching, fail-closed JSON backup export/import, live cross-tab UI sync, empty-filter round-trip reset, non-sticky retryable empty-pack fallback, and end-to-end rendering of the real curated `public/packs/*.json` datasets.
- `tests/integration/validatePacks.integration.test.ts`: Exercises `validatePacksDirectory` against temporary workspaces with real WebP/JPEG/PNG binary headers within `±2px` tolerance, default empty-pack vs `--require-all` strict enforcement, missing/corrupt/undersized/mismatched slide files, disallowed licenses, diagnosis spoilers, cross-pack duplicate case IDs, filename/category mismatch, non-`/slides/` asset rejection, and symlinked `public/slides` escaping `publicDir`.

### Tier 3 — Real-Runtime Verification (`tests/runtime/`)
- **Never mock away the core engine or build pipeline.**
- `tests/runtime/core-isolation.test.ts`:
  - Verifies `src/core/index.ts` imports and executes cleanly in a bare runtime without `window`, `document`, `fetch`, `localStorage`, or `indexedDB`.
  - Scans all `src/core/*.ts` files to guarantee zero references to browser/storage/network/DOM APIs or non-deterministic globals.
  - Verifies `vite.config.ts` PWA manifest, app-shell-only precaching (`globIgnores: ['slides/**', 'packs/**']`, omitting `webp`), and runtime caching patterns (`/packs/*.json` `StaleWhileRevalidate`, `/slides/*` `CacheFirst`), and executes an isolated `vite` + `VitePWA` build into a temporary directory to assert the generated `sw.js` excludes `slides/` and `packs/` from precaching.
- `tests/runtime/storage-fallback.test.ts`:
  - Verifies `src/storage/` imports and executes cleanly in bare Node runtime without browser globals (`indexedDB`, `BroadcastChannel`, `caches`, `window`), executing real `ProgressStore` and `PackLoader` fallback paths against the unmocked core engine and confirming cache name alignment with `vite.config.ts`.
- `tests/runtime/ui-darkroom-contract.test.ts`:
  - Verifies Neutral Darkroom palette (`#121316`, `#E5E7EB`) and `prefers-reduced-motion` media query in `src/index.css` / `index.html`, guarantees `src/ui/` and `src/App.tsx` never bypass `src/storage/` with direct `fetch`/`indexedDB`/`localStorage` calls or `dangerouslySetInnerHTML`, and confirms `SlideViewer.tsx` preserves `pointer-events-none` overlays, `transformOrigin: '0 0'`, and `transformSignature`.
- `tests/runtime/pipeline-runtime.test.ts`:
  - Executes `tsx scripts/validate-packs.ts --require-all --json` against the real populated `public/packs/` (6 packs, 43 cases, 141 unique WebP slides) and `public/slides/` workspace, verifying zero errors, both `core` and `consult` cases in every category, spoiler-free slide attributions and IHC stain tab labels, and zero orphaned slide files on disk.
  - Runs an end-to-end real-process pipeline round-trip: generates a 1220×1220 2×2 composite PNG → splits via `python3 scripts/pipeline/split_panels.py --grid 2x2 --crop-corner-pct 0.08` → optimizes all 4 panels to WebP via `python3 scripts/pipeline/optimize_slide.py` → verifies a real `CategoryPack` JSON via `tsx scripts/validate-packs.ts`, then confirms corrupted WebP bytes fail non-zero.
  - Verifies `.github/workflows/ci.yml` installs `scripts/pipeline/requirements.txt` and executes `npm run test:pipeline` and `npm run validate:packs -- --require-all`.
- `tests/runtime/pwa-deploy.test.ts`:
  - Tests `DEFAULT_BASE_PATH` (`'/bpmate/'`) and `normalizeBasePath` across unset/empty inputs, explicit root dot/slash segments (`'/'`, `'.'`, `'./'`), valid subpath segments (`'./bpmate/'`), and fail-closed adversarial inputs (`'../'`, `'../bpmate/'`, `'https://evil.com/bpmate/'`, `'bpmate?v=1'`, `'bpmate#frag'`, `'\\bpmate'`, `'%2e%2e/bpmate/'`, internal whitespace, null bytes).
  - Executes two real production Vite + `VitePWA` builds (default unset `VITE_BASE_PATH` resolving to `/bpmate/` and explicit `VITE_BASE_PATH=/`) into isolated temporary output directories and verifies:
    - `dist/manifest.webmanifest` neutral darkroom colors (`#121316`), `display: 'standalone'`, base-specific `start_url` and `scope`, and physical existence of every referenced icon inside `dist/`.
    - `dist/index.html`, `dist/registerSW.js`, and `dist/_headers` subpath links and caching/security rules.
    - Sandboxed `node:vm` evaluation of the real generated `dist/sw.js` confirming lightweight app-shell-only precaching (zero `slides/` or `packs/` entries), subpath-aware `navigateFallback` + denylist, and `bpmate-packs-v1` / `bpmate-slides-v1` `RegExp` routes matching both root (`/packs/mimics.json`, `/slides/mimics/...webp`) and subpath (`/bpmate/packs/mimics.json`, `/bpmate/slides/mimics/...webp`) URLs while rejecting non-matching paths.
    - Presence and schema validity of all 6 category JSON files (`43` cases) and all `141` WebP slide files inside each built `dist/`.
    - Subpath `createPackLoader({ baseUrl: '/bpmate/' })` resolution and `cacheCategoryPackOffline` prefetching against all 6 real packs without double slashes or broken paths.
    - `.github/workflows/deploy.yml` configuration (triggers, Pages permissions, `concurrency: pages`, pack validation, `VITE_BASE_PATH=/bpmate/ npm run build`, and Pages upload/deploy actions).
- `tests/runtime/docker-compose.test.ts`:
  - Verifies `.dockerignore` excludes `.git`, `node_modules`, `dist`, caches, and build artifacts without excluding source, pack/slide assets, or Docker files.
  - Brace-parses `docker/nginx.conf` to verify port `8080`, `absolute_redirect off;`, `gzip` MIME coverage, `/healthz` (`200 text/plain "ok\n"`, `Cache-Control: no-store`), `= /bpmate` (`301 /bpmate/`), dual-path routing across both prefix-preserved `/bpmate/*` (root `/usr/share/nginx/html`) and prefix-stripped `/*` (root `/usr/share/nginx/html/bpmate`) locations (`index.html`, `/`, `sw.js`, `registerSW.js`, `manifest.webmanifest`, `packs/`, `slides/`, `assets/`, `icons/`, SPA fallback), `public/_headers` cache parity, strict `try_files $uri =404;` on asset prefixes, and zero dropped security headers across every `location` block that sets `add_header`.
  - Verifies multi-stage `Dockerfile` (`toolchain`, `dev`, `test`, `builder` defaulting `ARG VITE_BASE_PATH=/bpmate/`, non-root `nginxinc/nginx-unprivileged:1.27-alpine` `app` copying `/app/dist` to `/usr/share/nginx/html/bpmate` + `/healthz` `HEALTHCHECK`), `compose.yaml` (`app` bound to `${BPMATE_BIND:-127.0.0.1}:${BPMATE_PORT:-6270}:8080` with `read_only` + `tmpfs`, `dev`, and `test` services), and `.github/workflows/ci.yml` dual-path `docker-smoke` checks against `http://127.0.0.1:6270`.
- `tests/runtime/mac-autodeploy.test.ts`:
  - Verifies `scripts/mac-auto-deploy.sh` and `scripts/install-mac-autodeploy.sh` exist, carry executable permissions (`0o111`), declare `#!/usr/bin/env bash` + `set -euo pipefail`, and pass `bash -n` syntax validation.
  - Exercises `scripts/mac-auto-deploy.sh` against real temporary bare/cloned Git repositories and a stubbed `docker` in `PATH`: missing/non-git `BPMATE_REPO_DIR` exits `0` gracefully; failing `docker info` (Colima not ready) exits `0` without touching Git; up-to-date and locally-ahead branches exit `0` quietly without rebuilding; new upstream commits fast-forward `HEAD`, log timestamps/SHAs, invoke `docker compose up -d --build --force-recreate --wait app`, and clean up the lock; transient `git fetch` failure exits `0` and releases the lock; active PID locks skip cleanly without mutating Git; and stale dead-PID locks recover automatically.
  - Exercises `scripts/install-mac-autodeploy.sh` with a stubbed `launchctl` in temp directories: XML-escapes special characters (`&`, `'`) and parses the generated plist via Python `plistlib` to confirm `com.bpmate.autodeploy`, `RunAtLoad = true`, `StartInterval = 60`, `StandardOutPath`/`StandardErrorPath` (`bpmate-autodeploy.log`), `PATH`/`HOME`/`BPMATE_REPO_DIR` env vars, and `bootout` → `bootstrap` `gui/<uid>` ordering; verifies idempotent re-install, clean/repeatable `--uninstall`, `--help`, unknown-flag rejection, and missing-script fail-closed behavior.

## 3. Continuous Integration & Deployment (`.github/workflows/ci.yml` & `.github/workflows/deploy.yml`)

CI (`.github/workflows/ci.yml`) runs on every `pull_request` to `main` and every `push` to `main` across two parallel jobs:

1. **`verify` (`Node.js 22` + `Python 3.12`)**:
   1. `npm ci`
   2. `python3 -m pip install --no-cache-dir -r scripts/pipeline/requirements.txt`
   3. `npm run typecheck`
   4. `npm run lint`
   5. `npm test`
   6. `npm run test:pipeline`
   7. `npm run validate:packs -- --require-all`
   8. `npm run build`
   9. Service Worker precache check verifying `dist/sw.js` excludes `slides/` and `packs/` (< 50 precache entries)
2. **`docker-smoke`**:
   1. `docker compose config --quiet`
   2. `docker compose up -d --build --wait app`
   3. Verifies live HTTP status codes, `Content-Type`, `X-Content-Type-Options: nosniff` (plus all 4 baseline security headers), and `Cache-Control` headers across `/healthz`, **prefix-preserved** `/bpmate` (`301` → `Location: /bpmate/`), `/bpmate/`, `/bpmate/index.html`, `/bpmate/manifest.webmanifest`, `/bpmate/sw.js`, `/bpmate/registerSW.js`, `/bpmate/packs/mimics.json`, `/bpmate/slides/mimics/mimics-001/he-low.webp`, hashed `/bpmate/assets/index-*.js`, `/bpmate/icons/icon-192.png`, SPA fallback `/bpmate/deep/route` (`200`), relative directory redirect `/bpmate/packs` (`301` → `Location: /bpmate/packs/`), missing `/bpmate/{packs,slides,icons,assets}/nope.*` & `/bpmate/icons/` (`404` with zero `Cache-Control`), AND **prefix-stripped** `/`, `/index.html`, `/manifest.webmanifest`, `/sw.js`, `/registerSW.js`, `/packs/mimics.json`, `/slides/mimics/mimics-001/he-low.webp`, hashed `/assets/index-*.js`, `/icons/icon-192.png`, `/deep/route` (`200`), `/packs` (`301` → `Location: /packs/`), and missing `/{packs,slides,icons,assets}/nope.*` & `/icons/` (`404`)
   4. Tears down cleanly with `docker compose down -v` (`if: always()`)

Deployment (`.github/workflows/deploy.yml`) runs on `push` to `main` and `workflow_dispatch`, validating packs (`--require-all`), building with `VITE_BASE_PATH=/bpmate/`, verifying `dist/sw.js` excludes `slides/` and `packs/`, and publishing `dist/` to GitHub Pages via `actions/upload-pages-artifact@v3` and `actions/deploy-pages@v4`.

All assertions are strictly deterministic — no wall-clock sleeps or flaky network calls are permitted in CI tests.

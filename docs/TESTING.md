# BPMate Testing Guide

BPMate uses a deterministic **three-tier testing strategy** designed to keep pure domain checks sub-millisecond while still verifying real runtime and build invariants.

## 1. Commands

| Command | Purpose |
| --- | --- |
| `npm run typecheck` | Runs `tsc --noEmit` (full app + tests) and `tsc --noEmit -p tsconfig.core.json` (strict ES2022 pure-core isolation check). |
| `npm run lint` | Runs ESLint across `src/` and `tests/`, enforcing TypeScript, React Hooks, and `src/core/` purity restrictions. |
| `npm test` | Runs the complete Vitest suite (`tests/unit/` + `tests/runtime/` + upcoming `tests/integration/`). |
| `npm run test:unit` | Runs Tier 1 pure unit tests under `tests/unit/`. |
| `npm run test:runtime` | Runs Tier 3 real-runtime verification tests under `tests/runtime/`. |
| `npm run build` | Builds the production Vite + React + Tailwind + Workbox PWA bundle into `dist/`. |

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

### Tier 2 — Integration & Wiring Tests (`tests/integration/`)
- Scheduled in Phase 1B & Phase 1C for IndexedDB (`fake-indexeddb`) persistence, anti-flash startup hydration gate, `BroadcastChannel` cross-tab sync, Cache API pack loader race probes, and React UI component wiring.

### Tier 3 — Real-Runtime Verification (`tests/runtime/`)
- **Never mock away the core engine or build pipeline.**
- `tests/runtime/core-isolation.test.ts`:
  - Verifies `src/core/index.ts` imports and executes cleanly in a bare runtime without `window`, `document`, `fetch`, `localStorage`, or `indexedDB`.
  - Scans all `src/core/*.ts` files to guarantee zero references to browser/storage/network/DOM APIs or non-deterministic globals.
  - Verifies `vite.config.ts` PWA manifest & runtime caching patterns (`/packs/*.json` `StaleWhileRevalidate`, `/slides/*` `CacheFirst`).

## 3. Continuous Integration (`.github/workflows/ci.yml`)

CI runs on every `pull_request` to `main` and every `push` to `main` on **Node.js 22**:
1. `npm ci`
2. `npm run typecheck`
3. `npm run lint`
4. `npm test`
5. `npm run build`

All assertions are strictly deterministic — no wall-clock sleeps or flaky network calls are permitted in CI tests.

# BPMate — Agent & Engineering Operating Guide

BPMate is an offline-capable, mobile-first Progressive Web App (PWA) designed as a slide-first visual sign-out trainer for breast pathology fellows.

This document codifies the non-negotiable engineering principles, testing tiers, GitHub workflow, and merge governance gates for all contributors and agents working on this repository.

---

## 1. The 5 Core Engineering Principles

1. **Pure Core, Thin Shell**
   - All domain types, runtime schema validation, Sign-Out Ladder state transitions, category/difficulty navigation, progress reduction/migration, concurrency guards, and pinch-zoom/pan viewport math live in `src/core/`.
   - `src/core/` MUST remain 100% pure, deterministic, and side-effect-free: **no DOM (`document`, `window`), no network (`fetch`), no storage (`indexedDB`, `localStorage`, `caches`), no timers, and no nondeterministic `Math.random()` / `Date.now()` calls inside core logic** (timestamps are injected as arguments).
   - Pure core functions must execute in `< 1 ms` and be exhaustively unit-testable without mocks.
   - Browser/IO concerns (IndexedDB, Cache API, `BroadcastChannel`, React rendering, pointer gesture listeners) live strictly in thin shell layers (`src/storage/`, `src/ui/`).

2. **Instant Deterministic Baseline + Cancellable Async & `gen++` Concurrency Guards**
   - Render immediate deterministic baseline state first (e.g., cached/local case state and instant viewport transform) before any asynchronous enhancement.
   - Treat pack fetching, image decoding, and storage hydration as cancellable, non-blocking upgrades with graceful offline fallbacks.
   - Guard **every** async flow—including cache-hit fast paths—with monotonic generation counters (`createGenerationGuard()` / `gen++`). Before committing any async result to state or DOM, verify `guard.isCurrent(gen)`.

3. **Idempotent UI & Clean Layering**
   - Never emit redundant DOM mutations or React/style updates when computed state has not changed (e.g., check `transformSignature(t)` before applying CSS `transform`).
   - Isolate visual layers cleanly: slide viewport, overlays/HUD, and sign-out ladder drawer must never hijack unrelated gestures.
   - Non-blocking overlays use `pointer-events: none` (with interactive controls explicitly re-enabled) so zoom/pan stays fluid.
   - Respect `prefers-reduced-motion`, clamp all viewport transforms and pan offsets strictly within bounds, and protect against `NaN`/`Infinity` or zero-dimension containers.

4. **Anti-Flash Startup & Live Cross-Tab Sync**
   - Hold UI rendering of persisted preferences behind an explicit async hydration gate so default settings never flash over saved user settings during IndexedDB startup.
   - Sync progress updates across open tabs live (`BroadcastChannel` / `storage` events) using deterministic Last-Write-Wins (LWW) per-case merging (`mergeProgressStates`).
   - Support forward migration from legacy persisted shapes (`migrateProgressState`) cleanly and fail-closed.

5. **Preserve Contracts & Fail-Closed Validation**
   - Parsers, validators, and backup importers (`validateCase`, `validateCategoryPack`, `validateProgressBackup`, `parseProgressBackup`) must **never throw** on `null`, `undefined`, primitives, cyclic objects, prototype-pollution keys, or malformed JSON.
   - Return explicit discriminated results: `{ ok: true, value } | { ok: false, errors: string[] }`.
   - Enforce open-access license allowlists (`CC0`, `CC-BY`, `CC-BY-SA`, `Public Domain`), non-empty attribution and source URLs, valid positive image dimensions, non-empty `heSlides`, and spoiler-free clinical stems.

---

## 2. Three-Tier Testing Discipline

Every feature or bug fix requires deterministic CI coverage across the applicable tiers:

1. **Tier 1 — Fast Pure Unit Tests (`tests/unit/`)**
   - Exercise `src/core/` (and pure pipeline helpers) directly with zero mocks.
   - Target `< 1 ms` per test. Include boundary, malformed-input, cyclic-object, `NaN`/`Infinity`, and invariant tests (e.g., IHC visibility strictly hidden prior to Step 3).
2. **Tier 2 — Integration & Wiring Tests (`tests/integration/`)**
   - Test storage adapters (`fake-indexeddb`), pack loader caching + `gen++` race cancellation, React UI wiring, keyboard/pointer gesture wiring, and backup import/export round-trips.
3. **Tier 3 — Real-Runtime Verification (`tests/runtime/`)**
   - Verify real module/build/PWA/runtime invariants without mocking away the core engine (e.g., verifying `src/core/` imports zero browser/IO globals, production `vite build` output, Service Worker manifest/runtimeCaching config, or real image pipeline checks).
   - **Deterministic assertions only**: never rely on brittle wall-clock sleeps or flaky network calls in CI.

---

## 3. Documentation in the Same PR

- `docs/architecture.md` and `docs/TESTING.md` MUST be updated in the same PR whenever architecture boundaries, schemas, storage contracts, build configs, or test suites change.
- Preserve existing unrelated documentation and comments.

---

## 4. GitHub Workflow, Labels, Agent Roles & Model Routing

### Branching & PR Rules
- Always branch from `main` using `issue-<n>-<slug>` (e.g., `issue-1-scaffold-pure-core`).
- **NEVER push directly to `main`.**
- Open a **non-draft** Pull Request targeting `main` with `Closes #<n>` in the PR body.
- Implementing agents MUST NOT merge their own PRs and MUST NOT add `reviewer:approved` or `qa:approved`.

### Issue & PR Labels
- **Workflow status**: `status:ready` → `in-progress` → `in-review` → `done`
- **Review & QA gates**: `reviewer:approved`, `reviewer:changes`, `qa:approved`, `qa:changes`
- **Phase & Domain**: `phase-1`, `phase-2`, `phase-3`, `phase-4`, `core`, `ui`, `pipeline`, `data`

### Agent Roles & Model Routing
- **Dev Agent**: Implements issue scope, maintains pure-core/thin-shell boundaries, writes three-tier tests, updates docs, verifies all checks locally, pushes feature branch, opens PR, and moves issue label from `in-progress` to `in-review`.
- **Reviewer Agent**: Audits adherence to the 5 Core Engineering Principles, TypeScript strictness, fail-closed validation, licensing/attribution compliance, and documentation completeness. Applies `reviewer:approved` or `reviewer:changes`.
- **Adversarial QA Agent**: Probes concurrency races (`gen++`), offline/PWA edge cases, degenerate viewports, malformed backups, and hidden-IHC / spoiler-free invariants. Applies `qa:approved` or `qa:changes`.
- **Model Routing**: Route complex architectural design, state-machine/concurrency reasoning, and adversarial debugging to high-reasoning models; route mechanical scaffolding, formatting, and templated case-pack validation passes to fast models while relying on strict schema/CI gates.

---

## 5. Merge Governance — The 5 Gates

A PR may be merged to `main` ONLY when all 5 gates are satisfied:

1. **CI Green**: `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build` all pass on the latest PR commit.
2. **Docs Current**: `docs/architecture.md` and `docs/TESTING.md` reflect all changes in the PR.
3. **Reviewer Approved**: `reviewer:approved` label applied (no unresolved `reviewer:changes`).
4. **Adversarial QA Approved**: `qa:approved` label applied (no unresolved `qa:changes`).
5. **Clean Scope & Compliance**: Branch `issue-<n>-<slug>`, non-draft PR with `Closes #<n>`, zero secrets, verified open-access image licenses/attributions, and no direct push to `main`.

---

## 6. Auto-Deploy, Auto-Merge & Live-Verification Discipline

1. **Local Verification First**: Before pushing or opening a PR, execute the relevant local checks cleanly (`npm run typecheck`, `npm run lint`, `npm test`, `npm run test:pipeline`, `npm run validate:packs -- --require-all`, `npm run build`, and `bash -n` on any modified shell scripts).
2. **PR, CI Watch & Auto-Squash-Merge via Merger**: Push strictly to `issue-<n>-<slug>`, open a non-draft PR with `Closes #<n>`, watch GitHub Actions CI to green on the latest commit, and let the Merger squash-merge only once **all 5 governance gates** (Section 5) are satisfied (never push directly to `main` and never self-merge without Reviewer + Adversarial QA approval).
3. **Mandatory Post-Merge Live-Site Polling**: After a PR merges to `main`, poll the live deployed endpoint every **60 seconds** for up to **30 minutes** until the new build is active and verified:
   - Confirm HTTP `200` on the health endpoint (`/healthz`) and homepage (`/bpmate/`).
   - Confirm **change-specific proof** on the live endpoint (e.g., updated asset hash, header, pack content, or behavior directly tied to the merged change) before reporting completion.
4. **Auto-Fix on Regression**: If live verification fails, times out without serving the healthy build, or surfaces a regression post-merge, immediately diagnose, open a targeted follow-up fix branch + PR through the same 5-gate workflow, and re-verify live — never leave `main` broken.

---

## 7. Communication Rule

- Report results concisely with verifiable evidence: **branch name**, **PR URL**, **commit SHA(s)**, **files changed**, and **exact observed test/typecheck/build results**.
- Never claim a command or check passed unless it was explicitly executed and observed after the final edit.

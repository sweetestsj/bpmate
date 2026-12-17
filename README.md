# BPMate — Breast Pathology Sign-Out Trainer

BPMate is an offline-capable, mobile-first Progressive Web App (PWA) designed as a slide-first visual sign-out trainer for breast pathology fellows.

## Key Capabilities

- **Slide-First Neutral Darkroom UI**: Viewport-clamped (`100dvh`) `#121316` darkroom canvas with non-blocking HUD overlays (`pointer-events: none`) and `prefers-reduced-motion` support.
- **Multi-Power H&E & IHC Slide Viewer**: Smooth pinch-to-zoom (`1×–6×`), single-finger pan, wheel/double-tap zoom, `ArrowLeft`/`ArrowRight` or 1× horizontal swipe H&E power switching (`Low`, `Medium`, `High`), seamless H&E ↔ IHC switching, and fullscreen viewing.
- **5-Step Sign-Out Ladder**: Progressive diagnostic workflow (`Slide Only` → `Architecture Clue` → `Cytology Clue` → `Order IHC` → `Sign-Out Diagnosis & Pearls`). IHC panels and interpretations remain omitted from the DOM until Step 3, and the final diagnosis stays hidden until Step 4.
- **Offline-First & Local Persistence**: Lightweight app-shell-only Service Worker precaching (`vite-plugin-pwa` / Workbox), on-demand caching for `/packs/*.json` (`StaleWhileRevalidate`) and `/slides/*` (`CacheFirst`), explicit per-category offline downloads via Cache API, IndexedDB progress storage with live cross-tab sync, and fail-closed JSON backup export/import.

## Fellowship Categories & Curated Case Catalog

All **6 categories** (**43 cases** and **141 open-access WebP slides**) carry verified open-access licenses (`CC0`, `CC-BY`, `CC-BY-SA`, or `Public Domain`), spoiler-free clinical stems, and both `core` and `consult` cases:

| Category | Slug | Cases (Core / Consult) | Slides |
| --- | --- | --- | --- |
| Benign Mimics of Malignancy | `mimics` | 7 (5 / 2) | 19 |
| Intraductal & Lobular Proliferations | `intraductal-lobular` | 7 (5 / 2) | 27 |
| Papillary Lesions | `papillary` | 6 (2 / 4) | 18 |
| Invasive & Special Types | `invasive-special` | 8 (4 / 4) | 26 |
| Fibroepithelial & Spindle Cell Lesions | `fibroepithelial-spindle` | 7 (3 / 4) | 21 |
| Biomarkers & Other Entities | `biomarkers-other` | 8 (3 / 5) | 30 |
| **Total** | **6 Packs** | **43 Cases** | **141 Slides** |

## Local Development, Testing & Pipeline Commands

```bash
npm install
npm run dev                               # Start Vite dev server at /
```

### Verification & Builds

```bash
npm run typecheck                         # Full TS check + strict ES2022 src/core check
npm run lint                              # ESLint across src/, tests/, and scripts/
npm test                                  # Tier 1 (unit) + Tier 2 (integration) + Tier 3 (runtime)
npm run test:pipeline                     # Python unittest suite for scripts/pipeline/
npm run validate:packs -- --require-all   # Validate all 6 packs, licenses, spoilers, & 141 WebPs
npm run build                             # Production PWA bundle at root base (/)
VITE_BASE_PATH=/bpmate/ npm run build     # Production PWA bundle at subpath (/bpmate/)
npm run preview                           # Preview production dist/ bundle locally
```

*(Running `npm run test:pipeline` requires Python 3.12+ with `python3 -m pip install -r scripts/pipeline/requirements.txt`.)*

## Static PWA Deployment

BPMate produces a fully static `dist/` bundle that deploys cleanly at both root (`/`) and subpath (`/bpmate/`) origins:

### GitHub Pages (`.github/workflows/deploy.yml`)
- Triggers automatically on pushes to `main` (and via manual `workflow_dispatch`).
- Runs `npm ci`, `npm run typecheck`, `npm run validate:packs -- --require-all`, and `VITE_BASE_PATH=/bpmate/ npm run build`.
- Verifies `dist/sw.js` precaches only the lightweight app shell (zero `slides/` or `packs/` entries), then deploys `dist/` via `actions/upload-pages-artifact@v3` and `actions/deploy-pages@v4`.
- In repository **Settings → Pages**, ensure **Source** is set to **GitHub Actions**.

### Cloudflare Pages / Root Static Hosts (`public/_headers`)
- **Build command**: `npm run build` (defaults `VITE_BASE_PATH` to `/`)
- **Build output directory**: `dist`
- `public/_headers` configures 1-year `immutable` caching for `/slides/*` and `/assets/*`, `no-cache` for `/sw.js`, `/registerSW.js`, and `/manifest.webmanifest`, `stale-while-revalidate` for `/packs/*`, and baseline security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`).

## Docker & Docker Compose Workflow

BPMate includes a multi-stage [`Dockerfile`](Dockerfile), [`compose.yaml`](compose.yaml), and [`docker/nginx.conf`](docker/nginx.conf) for reproducible local hosting, Vite HMR development, and containerized full-suite testing:

```bash
# Production static PWA via unprivileged Nginx (http://localhost:8080, override with BPMATE_PORT)
docker compose up app
# Or detached with healthcheck wait (/healthz):
docker compose up -d --build --wait app

# Vite HMR development server (http://localhost:5173, override with BPMATE_DEV_PORT)
docker compose --profile dev up dev

# Full verification suite in Node 22 + Python/Pillow (typecheck, lint, test, test:pipeline, validate:packs, build)
docker compose run --rm test

# Tear down containers and networks
docker compose down -v
```

- The standalone `app` service runs non-root (`nginxinc/nginx-unprivileged:1.27-alpine`, port `8080`) with a read-only root filesystem, `/healthz` healthcheck, gzip compression, relative redirects (`absolute_redirect off;` so custom `BPMATE_PORT` mappings never redirect to `:8080`), `public/_headers` security/cache parity, SPA fallback on app routes, and strict `404` responses for missing `/packs/*`, `/slides/*`, `/assets/*`, and `/icons/*` files.
- The `app` Nginx container serves exclusively at root `/` (`VITE_BASE_PATH=/`). To export static assets for a subpath host (such as GitHub Pages at `/bpmate/`) or a prefix-stripping reverse proxy, target the `builder` stage directly: `docker build --target builder --build-arg VITE_BASE_PATH=/bpmate/ -t bpmate-subpath .`.

## Documentation

- [docs/architecture.md](docs/architecture.md) — Pure-core/thin-shell architecture, schemas, storage, UI, procurement pipeline, and PWA deployment config.
- [docs/TESTING.md](docs/TESTING.md) — Three-tier testing strategy, CI gates, and runtime PWA build verification.
- [AGENTS.md](AGENTS.md) — Engineering principles, branching rules, and merge governance gates.

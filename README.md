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
npm run dev                               # Start Vite dev server at /bpmate/
```

### Verification & Builds

```bash
npm run typecheck                         # Full TS check + strict ES2022 src/core check
npm run lint                              # ESLint across src/, tests/, and scripts/
npm test                                  # Tier 1 (unit) + Tier 2 (integration) + Tier 3 (runtime)
npm run test:pipeline                     # Python unittest suite for scripts/pipeline/
npm run validate:packs -- --require-all   # Validate all 6 packs, licenses, spoilers, & 141 WebPs
npm run build                             # Production PWA bundle at default subpath (/bpmate/)
VITE_BASE_PATH=/ npm run build            # Production PWA bundle at root base (/)
npm run preview                           # Preview production dist/ bundle locally
```

*(Running `npm run test:pipeline` requires Python 3.12+ with `python3 -m pip install -r scripts/pipeline/requirements.txt`.)*

## Static PWA Deployment

BPMate produces a fully static `dist/` bundle that defaults to subpath `/bpmate/` and also deploys cleanly at root (`/`) origins:

### GitHub Pages (`.github/workflows/deploy.yml`)
- Triggers automatically on pushes to `main` (and via manual `workflow_dispatch`).
- Runs `npm ci`, `npm run typecheck`, `npm run validate:packs -- --require-all`, and `VITE_BASE_PATH=/bpmate/ npm run build`.
- Verifies `dist/sw.js` precaches only the lightweight app shell (zero `slides/` or `packs/` entries), then deploys `dist/` via `actions/upload-pages-artifact@v3` and `actions/deploy-pages@v4`.
- In repository **Settings → Pages**, ensure **Source** is set to **GitHub Actions**.

### Cloudflare Pages / Root Static Hosts (`public/_headers`)
- **Build command**: `VITE_BASE_PATH=/ npm run build` (overrides the `/bpmate/` default to root `/`)
- **Build output directory**: `dist`
- `public/_headers` configures 1-year `immutable` caching for `/slides/*` and `/assets/*`, `no-cache` for `/sw.js`, `/registerSW.js`, and `/manifest.webmanifest`, `stale-while-revalidate` for `/packs/*`, and baseline security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`).

## Docker & Docker Compose Workflow

BPMate includes a multi-stage [`Dockerfile`](Dockerfile), [`compose.yaml`](compose.yaml), and [`docker/nginx.conf`](docker/nginx.conf) for reproducible subpath-native hosting, Vite HMR development, and containerized full-suite testing:

```bash
# Production static PWA via unprivileged Nginx (http://127.0.0.1:6270/bpmate/, default host port 6270 = ASCII hex of 'bp', override with BPMATE_BIND/BPMATE_PORT)
docker compose up app
# Or detached with healthcheck wait (/healthz):
docker compose up -d --build --wait app

# Vite HMR development server (http://localhost:5173/bpmate/, override with BPMATE_DEV_PORT)
docker compose --profile dev up dev

# Full verification suite in Node 22 + Python/Pillow (typecheck, lint, test, test:pipeline, validate:packs, build)
docker compose run --rm test

# Tear down containers and networks
docker compose down -v
```

- The standalone `app` service runs non-root (`nginxinc/nginx-unprivileged:1.27-alpine`, internal container port `8080`, mapped to host `127.0.0.1:6270` by default — 4-digit ASCII hex of `"bp"` from `bpmate`: `'b'=0x62`, `'p'=0x70`) with a read-only root filesystem, loopback host binding (`127.0.0.1` by default; set `BPMATE_BIND=0.0.0.0` for direct LAN access), `/healthz` healthcheck, gzip compression, relative redirects (`absolute_redirect off;` so custom `BPMATE_PORT` mappings never redirect to `:8080`), `public/_headers` security/cache parity, dual-path routing supporting **both** prefix-preserved `/bpmate/...` requests and prefix-stripped `/...` reverse-proxy requests, SPA fallback on app routes, and strict `404` responses for missing `/bpmate/packs/*`, `/packs/*`, `/bpmate/slides/*`, `/slides/*`, `/bpmate/assets/*`, `/assets/*`, `/bpmate/icons/*`, and `/icons/*` files.
- The `builder` stage defaults to `ARG VITE_BASE_PATH=/bpmate/`. To export static assets for a root-domain static host (such as Cloudflare Pages at `/`), target `builder` with `VITE_BASE_PATH=/`: `docker build --target builder --build-arg VITE_BASE_PATH=/ -t bpmate-root .`.

## Mac mini / Self-Host with Docker Compose + Tailscale Funnel (`/bpmate/`)

When Tailscale Funnel's 3 public ports (`443`, `8443`, `10000`) and root path (`/`) are already serving another app on your Mac mini, BPMate shares the existing Funnel listener cleanly under `/bpmate/`:

```bash
# 1. Clone BPMate on your Mac mini
mkdir -p ~/projects
git clone https://github.com/sweetestsj/bpmate.git ~/projects/bpmate
cd ~/projects/bpmate

# 2. Build and start the container (bound safely to 127.0.0.1:6270; 6270 = ASCII hex of "bp" from bpmate: 'b'=0x62, 'p'=0x70)
docker compose up -d --build --wait app
# If port 6270 is already busy on your host, pick another local port:
# BPMATE_PORT=6271 docker compose up -d --build --wait app

# 3. Verify local health and subpath serving
curl -fsS http://127.0.0.1:6270/healthz
curl -I http://127.0.0.1:6270/bpmate/

# 4. Expose BPMate under /bpmate via Tailscale Funnel (leaves existing root / and other paths intact)
tailscale funnel --bg --https=443 --set-path=/bpmate http://127.0.0.1:6270/bpmate
# Alternatives if you prefer another Funnel port or used a custom BPMATE_PORT:
# tailscale funnel --bg --https=8443 --set-path=/bpmate http://127.0.0.1:6270/bpmate
# tailscale funnel --bg --https=10000 --set-path=/bpmate http://127.0.0.1:6270/bpmate
# Strip-prefix form (`... --set-path=/bpmate 6270`) is also supported by docker/nginx.conf.

# 5. Confirm active Funnel routes and open https://<your-node>.<your-tailnet>.ts.net/bpmate/
tailscale funnel status
```

### Automatic Deployments on macOS (`launchd`)

Install the `com.bpmate.autodeploy` LaunchAgent to poll `origin/main` at login and every 60 seconds, fast-forward when new commits land, and rebuild/recreate the container automatically (`compose.yaml` binds the host port to `127.0.0.1:${BPMATE_PORT:-6270}:8080`, which is Colima SSH port-forwarding safe):

```bash
cd ~/projects/bpmate && git pull && bash scripts/install-mac-autodeploy.sh
```

- **What it runs**: `scripts/mac-auto-deploy.sh` prepends `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin` to `PATH` (with optional `BPMATE_PREPEND_PATH` override for shims/tests), skips cleanly if the repo or Docker/Colima daemon is not ready yet (e.g., right after reboot), uses a shared `/tmp/bpmate-autodeploy.lock` directory (matching `launchd` and interactive shells) with atomic `mkdir` locking and recovery-serialized `mv` stale-lock cleanup (including age-based recovery for missing/corrupt PID files), stays quiet when `HEAD` matches or leads `origin/main` with no pending deploy, resolves `FETCH_HEAD` first, records a `.git/bpmate-deploy-pending` marker so transient `docker compose` failures retry automatically on the next 60s tick, and runs `git pull --ff-only origin main` followed by `docker compose up -d --build --force-recreate --wait app`.
- **Logs**: `~/Library/Logs/bpmate-autodeploy.log`
- **Uninstall**: `bash ~/projects/bpmate/scripts/install-mac-autodeploy.sh --uninstall`
- **Idempotent updates**: Re-running `bash scripts/install-mac-autodeploy.sh` safely replaces the plist via `launchctl bootout` and `launchctl bootstrap` (rolling back to the previous plist or removing the new plist if `bootstrap` fails).

## Documentation

- [docs/architecture.md](docs/architecture.md) — Pure-core/thin-shell architecture, schemas, storage, UI, procurement pipeline, and PWA deployment config.
- [docs/TESTING.md](docs/TESTING.md) — Three-tier testing strategy, CI gates, and runtime PWA build verification.
- [AGENTS.md](AGENTS.md) — Engineering principles, branching rules, and merge governance gates.

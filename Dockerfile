# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS toolchain
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 python3-pil \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM toolchain AS dev
COPY . .
EXPOSE 5173
CMD ["npm", "run", "dev", "--", "--host", "0.0.0.0", "--port", "5173"]

FROM toolchain AS test
COPY . .
CMD ["sh", "-c", "npm run typecheck && npm run lint && npm test && npm run test:pipeline && npm run validate:packs -- --require-all && npm run build"]

FROM toolchain AS builder
# Default build targets `/bpmate/` subpath hosting (Tailscale Funnel `--set-path=/bpmate` or GitHub Pages).
# Override `--build-arg VITE_BASE_PATH=/` when exporting static assets for root-domain hosting (such as Cloudflare Pages).
ARG VITE_BASE_PATH=/bpmate/
ENV VITE_BASE_PATH=${VITE_BASE_PATH}
COPY . .
RUN npm run build && node -e " \
  const fs = require('node:fs'); \
  const sw = fs.readFileSync('dist/sw.js', 'utf8'); \
  const match = sw.match(/precacheAndRoute\(\s*(\[[\s\S]*?\])/); \
  if (!match) { \
    console.error('Missing precacheAndRoute manifest in dist/sw.js'); \
    process.exit(1); \
  } \
  const urls = [...match[1].matchAll(/url:\s*[\"']([^\"']+)[\"']/g)].map((m) => m[1]); \
  const bad = urls.filter((u) => u.includes('slides/') || u.includes('packs/')); \
  if (urls.length === 0 || urls.length >= 50 || bad.length > 0) { \
    console.error('Unexpected SW precache entries:', { count: urls.length, bad }); \
    process.exit(1); \
  } \
  console.log('Verified lightweight SW precache entries:', urls.length); \
"

FROM nginxinc/nginx-unprivileged:1.27-alpine AS app
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/dist /usr/share/nginx/html/bpmate
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1

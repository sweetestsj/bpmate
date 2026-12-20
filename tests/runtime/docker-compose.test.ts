import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');

interface NginxLocationBlock {
  selector: string;
  body: string;
}

function parseNginxLocations(nginxConf: string): NginxLocationBlock[] {
  const withoutComments = nginxConf.replace(/^\s*#.*$/gm, '');
  const blocks: NginxLocationBlock[] = [];
  const locationHeaderRe = /^\s*location\s+([^{}]+?)\s*\{/gm;
  let match: RegExpExecArray | null;

  while ((match = locationHeaderRe.exec(withoutComments)) !== null) {
    const selector = match[1]!.trim();
    const openBraceIndex = match.index + match[0].length - 1;
    let depth = 1;
    let cursor = openBraceIndex + 1;

    while (cursor < withoutComments.length && depth > 0) {
      const ch = withoutComments[cursor];
      if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
      }
      cursor += 1;
    }

    expect(depth).toBe(0);
    blocks.push({
      selector,
      body: withoutComments.slice(openBraceIndex + 1, cursor - 1),
    });
    locationHeaderRe.lastIndex = cursor;
  }

  return blocks;
}

function parseDockerfileStages(dockerfile: string): Map<string, string> {
  const stages = new Map<string, string>();
  const lines = dockerfile.split(/\r?\n/);
  let currentStage: string | null = null;
  let buffer: string[] = [];

  for (const line of lines) {
    const fromMatch = line.match(/^\s*FROM\s+\S+(?:\s+AS\s+([A-Za-z0-9_-]+))?/i);
    if (fromMatch) {
      if (currentStage !== null) {
        stages.set(currentStage, buffer.join('\n'));
      }
      currentStage = fromMatch[1] ?? 'default';
      buffer = [line];
    } else if (currentStage !== null) {
      buffer.push(line);
    }
  }

  if (currentStage !== null) {
    stages.set(currentStage, buffer.join('\n'));
  }

  return stages;
}

function parseComposeServices(composeYaml: string): Map<string, string> {
  const services = new Map<string, string>();
  const lines = composeYaml.split(/\r?\n/);
  let inServices = false;
  let currentService: string | null = null;
  let buffer: string[] = [];

  for (const line of lines) {
    if (/^services:\s*$/.test(line)) {
      inServices = true;
      continue;
    }
    if (inServices && /^[A-Za-z0-9_-]+:/.test(line)) {
      break;
    }
    if (!inServices) {
      continue;
    }
    const serviceMatch = line.match(/^ {2}([A-Za-z0-9_-]+):\s*$/);
    if (serviceMatch) {
      if (currentService !== null) {
        services.set(currentService, buffer.join('\n'));
      }
      currentService = serviceMatch[1]!;
      buffer = [];
    } else if (currentService !== null) {
      buffer.push(line);
    }
  }

  if (currentService !== null) {
    services.set(currentService, buffer.join('\n'));
  }

  return services;
}

describe('Tier 3 real-runtime verification: Docker & Docker Compose contracts', () => {
  it('excludes VCS, build outputs, caches, and node_modules in .dockerignore without excluding runtime assets', () => {
    const raw = fs.readFileSync(path.join(REPO_ROOT, '.dockerignore'), 'utf8');
    const entries = raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'));

    const requiredExclusions = [
      '.git',
      'node_modules',
      'dist',
      'coverage',
      '.vite',
      '__pycache__',
      '*.pyc',
      '.pytest_cache',
      'scripts/pipeline/.cache',
      '.DS_Store',
    ];

    for (const item of requiredExclusions) {
      expect(entries).toContain(item);
    }

    const forbiddenExclusions = [
      'Dockerfile',
      'compose.yaml',
      'docker',
      'src',
      'public',
      'tests',
      'scripts',
      'package.json',
      'package-lock.json',
    ];
    for (const keep of forbiddenExclusions) {
      expect(entries).not.toContain(keep);
    }
  });

  it('enforces port 8080, gzip, security headers across every location, cache parity, /healthz, and strict 404s in docker/nginx.conf', () => {
    const nginxConf = fs.readFileSync(path.join(REPO_ROOT, 'docker', 'nginx.conf'), 'utf8');
    const publicHeaders = fs.readFileSync(path.join(REPO_ROOT, 'public', '_headers'), 'utf8');

    expect(nginxConf).toMatch(/\blisten\s+8080;/);
    expect(nginxConf).toContain('server_tokens off;');
    expect(nginxConf).toContain('absolute_redirect off;');
    expect(nginxConf).toContain('gzip on;');
    for (const mime of [
      'text/html',
      'text/css',
      'application/javascript',
      'application/json',
      'image/svg+xml',
      'application/manifest+json',
    ]) {
      expect(nginxConf).toContain(mime);
    }

    const requiredSecurityHeaders = [
      { header: 'X-Content-Type-Options', value: 'nosniff' },
      { header: 'X-Frame-Options', value: 'DENY' },
      { header: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { header: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
    ];

    for (const sec of requiredSecurityHeaders) {
      expect(publicHeaders).toContain(`${sec.header}: ${sec.value}`);
      expect(nginxConf).toContain(`add_header ${sec.header} "${sec.value}" always;`);
    }

    const locations = parseNginxLocations(nginxConf);
    const bySelector = new Map(locations.map((loc) => [loc.selector, loc.body]));

    for (const expectedSelector of [
      '= /healthz',
      '= /bpmate',
      '= /bpmate/index.html',
      '= /index.html',
      '= /',
      '= /bpmate/sw.js',
      '= /sw.js',
      '= /bpmate/registerSW.js',
      '= /registerSW.js',
      '= /bpmate/manifest.webmanifest',
      '= /manifest.webmanifest',
      '^~ /bpmate/packs/',
      '^~ /packs/',
      '^~ /bpmate/slides/',
      '^~ /slides/',
      '^~ /bpmate/assets/',
      '^~ /assets/',
      '^~ /bpmate/icons/',
      '^~ /icons/',
      '^~ /bpmate/',
      '/',
    ]) {
      expect(bySelector.has(expectedSelector)).toBe(true);
    }

    // Critical nginx rule: any location declaring add_header drops server-level add_header,
    // so every such location MUST redeclare all 4 baseline security headers.
    for (const loc of locations) {
      if (loc.body.includes('add_header ')) {
        for (const sec of requiredSecurityHeaders) {
          expect(
            loc.body,
            `location "${loc.selector}" is missing security header ${sec.header}`,
          ).toContain(`add_header ${sec.header} "${sec.value}" always;`);
        }
      }
    }

    const healthz = bySelector.get('= /healthz')!;
    expect(healthz).toContain('default_type text/plain;');
    expect(healthz).toContain('return 200 "ok\\n";');
    expect(healthz).toContain('add_header Cache-Control "no-store" always;');

    const canonicalRedirect = bySelector.get('= /bpmate')!;
    expect(canonicalRedirect).toContain('return 301 /bpmate/;');

    for (const htmlSelector of ['= /bpmate/index.html', '= /index.html', '=', '^~ /bpmate/', '/'].map(
      (s) => (s === '=' ? '= /' : s),
    )) {
      expect(bySelector.get(htmlSelector)!).toContain(
        'add_header Cache-Control "public, max-age=0, must-revalidate";',
      );
    }
    expect(bySelector.get('= /')!).toContain('root /usr/share/nginx/html/bpmate;');
    expect(bySelector.get('= /')!).toContain('try_files /index.html =404;');
    expect(bySelector.get('^~ /bpmate/')!).toContain('root /usr/share/nginx/html;');
    expect(bySelector.get('^~ /bpmate/')!).toContain('try_files $uri $uri/ /bpmate/index.html;');
    expect(bySelector.get('/')!).toContain('root /usr/share/nginx/html/bpmate;');
    expect(bySelector.get('/')!).toContain('try_files $uri $uri/ /index.html;');

    for (const prefixedExact of [
      '= /bpmate/index.html',
      '= /bpmate/sw.js',
      '= /bpmate/registerSW.js',
      '= /bpmate/manifest.webmanifest',
    ]) {
      expect(bySelector.get(prefixedExact)!).toContain('root /usr/share/nginx/html;');
    }

    for (const strippedExact of ['= /index.html', '= /sw.js', '= /registerSW.js', '= /manifest.webmanifest']) {
      expect(bySelector.get(strippedExact)!).toContain('root /usr/share/nginx/html/bpmate;');
    }

    for (const noStoreSelector of [
      '= /bpmate/sw.js',
      '= /sw.js',
      '= /bpmate/registerSW.js',
      '= /registerSW.js',
      '= /bpmate/manifest.webmanifest',
      '= /manifest.webmanifest',
    ]) {
      expect(bySelector.get(noStoreSelector)!).toContain(
        'add_header Cache-Control "no-cache, no-store, must-revalidate";',
      );
    }
    expect(bySelector.get('= /bpmate/manifest.webmanifest')!).toContain('application/manifest+json');
    expect(bySelector.get('= /manifest.webmanifest')!).toContain('application/manifest+json');

    for (const [prefixedSelector, strippedSelector, expectedCache] of [
      ['^~ /bpmate/packs/', '^~ /packs/', 'public, max-age=300, stale-while-revalidate=86400'],
      ['^~ /bpmate/slides/', '^~ /slides/', 'public, max-age=31536000, immutable'],
      ['^~ /bpmate/assets/', '^~ /assets/', 'public, max-age=31536000, immutable'],
      ['^~ /bpmate/icons/', '^~ /icons/', 'public, max-age=86400'],
    ] as const) {
      const prefixedBlock = bySelector.get(prefixedSelector)!;
      expect(prefixedBlock).toContain('root /usr/share/nginx/html;');
      expect(prefixedBlock).toContain(`add_header Cache-Control "${expectedCache}";`);
      expect(prefixedBlock).toContain('try_files $uri =404;');
      expect(prefixedBlock).not.toContain('index.html');

      const strippedBlock = bySelector.get(strippedSelector)!;
      expect(strippedBlock).toContain('root /usr/share/nginx/html/bpmate;');
      expect(strippedBlock).toContain(`add_header Cache-Control "${expectedCache}";`);
      expect(strippedBlock).toContain('try_files $uri =404;');
      expect(strippedBlock).not.toContain('index.html');
    }
  });

  it('configures multi-stage Dockerfile with toolchain, dev, test, builder, and unprivileged non-root nginx app stages', () => {
    const dockerfile = fs.readFileSync(path.join(REPO_ROOT, 'Dockerfile'), 'utf8');
    const stages = parseDockerfileStages(dockerfile);

    expect([...stages.keys()]).toEqual(['toolchain', 'dev', 'test', 'builder', 'app']);

    const toolchain = stages.get('toolchain')!;
    expect(toolchain).toContain('FROM node:22-bookworm-slim AS toolchain');
    expect(toolchain).toContain('--no-install-recommends python3 python3-pil');
    expect(toolchain).toContain('rm -rf /var/lib/apt/lists/*');
    expect(toolchain).toContain('WORKDIR /app');
    expect(toolchain).toContain('COPY package.json package-lock.json ./');
    expect(toolchain).toContain('RUN npm ci');

    const dev = stages.get('dev')!;
    expect(dev).toContain('FROM toolchain AS dev');
    expect(dev).toContain('EXPOSE 5173');
    expect(dev).toContain('--host');
    expect(dev).toContain('0.0.0.0');
    expect(dev).toContain('5173');

    const test = stages.get('test')!;
    expect(test).toContain('FROM toolchain AS test');
    expect(test).toContain('npm run typecheck');
    expect(test).toContain('npm run lint');
    expect(test).toContain('npm test');
    expect(test).toContain('npm run test:pipeline');
    expect(test).toContain('npm run validate:packs -- --require-all');
    expect(test).toContain('npm run build');

    const builder = stages.get('builder')!;
    expect(builder).toContain('FROM toolchain AS builder');
    expect(builder).toContain('ARG VITE_BASE_PATH=/bpmate/');
    expect(builder).toContain('ENV VITE_BASE_PATH=${VITE_BASE_PATH}');
    expect(builder).toContain('Tailscale Funnel');
    expect(builder).toContain('npm run build');
    expect(builder).toContain('dist/sw.js');
    expect(builder).toContain('slides/');
    expect(builder).toContain('packs/');

    const app = stages.get('app')!;
    expect(app).toContain('FROM nginxinc/nginx-unprivileged:1.27-alpine AS app');
    expect(app).toContain('COPY docker/nginx.conf /etc/nginx/conf.d/default.conf');
    expect(app).toContain('COPY --from=builder /app/dist /usr/share/nginx/html/bpmate');
    expect(app).toContain('EXPOSE 8080');
    expect(app).toContain('HEALTHCHECK');
    expect(app).toContain('http://127.0.0.1:8080/healthz');
  });

  it('defines app, dev, and test services in compose.yaml and wires docker-smoke in CI', () => {
    const composeYaml = fs.readFileSync(path.join(REPO_ROOT, 'compose.yaml'), 'utf8');
    const services = parseComposeServices(composeYaml);

    expect([...services.keys()]).toEqual(['app', 'dev', 'test']);

    const appService = services.get('app')!;
    expect(appService).not.toContain('profiles:');
    expect(appService).toContain('target: app');
    expect(appService).not.toContain('VITE_BASE_PATH:');
    expect(appService).toContain('${BPMATE_BIND:-127.0.0.1}:${BPMATE_PORT:-6270}:8080');
    expect(appService).toContain('read_only: true');
    expect(appService).toContain('/tmp');
    expect(appService).toContain('/var/cache/nginx');
    expect(appService).toContain('http://127.0.0.1:8080/healthz');

    const devService = services.get('dev')!;
    expect(devService).toContain('profiles: ["dev"]');
    expect(devService).toContain('target: dev');
    expect(devService).toContain('${BPMATE_DEV_PORT:-5173}:5173');
    expect(devService).toContain('.:/app');
    expect(devService).toContain('/app/node_modules');

    const testService = services.get('test')!;
    expect(testService).toContain('profiles: ["test"]');
    expect(testService).toContain('target: test');

    const ciYaml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
    expect(ciYaml).toContain('docker-smoke:');
    expect(ciYaml).toContain('docker compose config --quiet');
    expect(ciYaml).toContain('docker compose up -d --build --wait app');
    expect(ciYaml).toContain('http://127.0.0.1:6270');
    expect(ciYaml).toContain('/healthz');
    expect(ciYaml).toContain("'/bpmate'");
    expect(ciYaml).toContain("'/bpmate/'");
    expect(ciYaml).toContain('/bpmate/manifest.webmanifest');
    expect(ciYaml).toContain('/bpmate/sw.js');
    expect(ciYaml).toContain('/bpmate/packs/mimics.json');
    expect(ciYaml).toContain('/bpmate/slides/mimics/mimics-001/he-low.webp');
    expect(ciYaml).toContain('/bpmate/icons/icon-192.png');
    expect(ciYaml).toContain('/bpmate/deep/route');
    expect(ciYaml).toContain('/bpmate/packs/nope.json');
    expect(ciYaml).toContain('/bpmate/slides/nope.webp');
    expect(ciYaml).toContain('/bpmate/icons/nope.png');
    expect(ciYaml).toContain('/bpmate/assets/nope.js');
    expect(ciYaml).toContain('/manifest.webmanifest');
    expect(ciYaml).toContain('/sw.js');
    expect(ciYaml).toContain('/packs/mimics.json');
    expect(ciYaml).toContain('/slides/mimics/mimics-001/he-low.webp');
    expect(ciYaml).toContain('/icons/icon-192.png');
    expect(ciYaml).toContain('/packs/nope.json');
    expect(ciYaml).toContain('/slides/nope.webp');
    expect(ciYaml).toContain('/icons/nope.png');
    expect(ciYaml).toContain('/assets/nope.js');
    expect(ciYaml).toContain('nosniff');
    expect(ciYaml).toContain('docker compose down -v');
  });
});

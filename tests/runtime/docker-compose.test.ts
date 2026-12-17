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
      '= /index.html',
      '= /sw.js',
      '= /registerSW.js',
      '= /manifest.webmanifest',
      '^~ /packs/',
      '^~ /slides/',
      '^~ /assets/',
      '^~ /icons/',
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

    for (const htmlSelector of ['= /index.html', '/']) {
      expect(bySelector.get(htmlSelector)!).toContain(
        'add_header Cache-Control "public, max-age=0, must-revalidate";',
      );
    }
    expect(bySelector.get('/')!).toContain('try_files $uri $uri/ /index.html;');

    for (const noStoreSelector of ['= /sw.js', '= /registerSW.js', '= /manifest.webmanifest']) {
      expect(bySelector.get(noStoreSelector)!).toContain(
        'add_header Cache-Control "no-cache, no-store, must-revalidate";',
      );
    }
    expect(bySelector.get('= /manifest.webmanifest')!).toContain('application/manifest+json');

    const packsBlock = bySelector.get('^~ /packs/')!;
    expect(packsBlock).toContain(
      'add_header Cache-Control "public, max-age=300, stale-while-revalidate=86400";',
    );
    expect(packsBlock).toContain('try_files $uri =404;');
    expect(packsBlock).not.toContain('index.html');

    const slidesBlock = bySelector.get('^~ /slides/')!;
    expect(slidesBlock).toContain(
      'add_header Cache-Control "public, max-age=31536000, immutable";',
    );
    expect(slidesBlock).toContain('try_files $uri =404;');
    expect(slidesBlock).not.toContain('index.html');

    const assetsBlock = bySelector.get('^~ /assets/')!;
    expect(assetsBlock).toContain(
      'add_header Cache-Control "public, max-age=31536000, immutable";',
    );
    expect(assetsBlock).toContain('try_files $uri =404;');
    expect(assetsBlock).not.toContain('index.html');

    const iconsBlock = bySelector.get('^~ /icons/')!;
    expect(iconsBlock).toContain('add_header Cache-Control "public, max-age=86400";');
    expect(iconsBlock).toContain('try_files $uri =404;');
    expect(iconsBlock).not.toContain('index.html');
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
    expect(builder).toContain('ARG VITE_BASE_PATH=/');
    expect(builder).toContain('ENV VITE_BASE_PATH=${VITE_BASE_PATH}');
    expect(builder).toContain('serves at root');
    expect(builder).toContain('npm run build');
    expect(builder).toContain('dist/sw.js');
    expect(builder).toContain('slides/');
    expect(builder).toContain('packs/');

    const app = stages.get('app')!;
    expect(app).toContain('FROM nginxinc/nginx-unprivileged:1.27-alpine AS app');
    expect(app).toContain('COPY docker/nginx.conf /etc/nginx/conf.d/default.conf');
    expect(app).toContain('COPY --from=builder /app/dist /usr/share/nginx/html');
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
    expect(appService).toContain('${BPMATE_PORT:-8080}:8080');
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
    expect(ciYaml).toContain('/healthz');
    expect(ciYaml).toContain('/manifest.webmanifest');
    expect(ciYaml).toContain('/sw.js');
    expect(ciYaml).toContain('/packs/mimics.json');
    expect(ciYaml).toContain('/slides/');
    expect(ciYaml).toContain('/icons/icon-192.png');
    expect(ciYaml).toContain('/packs/does-not-exist.json');
    expect(ciYaml).toContain('/slides/does-not-exist.webp');
    expect(ciYaml).toContain('/icons/nope.png');
    expect(ciYaml).toContain('/icons/');
    expect(ciYaml).toContain('nosniff');
    expect(ciYaml).toContain('docker compose down -v');
  });
});

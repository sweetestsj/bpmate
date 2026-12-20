import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const AUTO_DEPLOY_SCRIPT = path.join(REPO_ROOT, 'scripts', 'mac-auto-deploy.sh');
const INSTALL_SCRIPT = path.join(REPO_ROOT, 'scripts', 'install-mac-autodeploy.sh');

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeExecutable(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, { encoding: 'utf8', mode: 0o755 });
  fs.chmodSync(filePath, 0o755);
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'BPMate Test',
      GIT_AUTHOR_EMAIL: 'test@bpmate.local',
      GIT_COMMITTER_NAME: 'BPMate Test',
      GIT_COMMITTER_EMAIL: 'test@bpmate.local',
    },
  }).trim();
}

function setupBareRemoteAndClone(root: string): {
  remoteDir: string;
  cloneDir: string;
  writerDir: string;
  initialSha: string;
} {
  const remoteDir = path.join(root, 'remote.git');
  const writerDir = path.join(root, 'writer');
  const cloneDir = path.join(root, 'clone');

  fs.mkdirSync(remoteDir, { recursive: true });
  git(remoteDir, ['init', '--bare', '--initial-branch=main']);

  git(root, ['clone', remoteDir, writerDir]);
  fs.writeFileSync(path.join(writerDir, 'README.md'), 'initial\n', 'utf8');
  git(writerDir, ['add', 'README.md']);
  git(writerDir, ['commit', '-m', 'initial commit']);
  git(writerDir, ['push', '-u', 'origin', 'main']);
  const initialSha = git(writerDir, ['rev-parse', 'HEAD']);

  git(root, ['clone', remoteDir, cloneDir]);
  return { remoteDir, cloneDir, writerDir, initialSha };
}

function pushNewCommit(writerDir: string, content: string, message: string): string {
  fs.writeFileSync(path.join(writerDir, 'README.md'), `${content}\n`, 'utf8');
  git(writerDir, ['add', 'README.md']);
  git(writerDir, ['commit', '-m', message]);
  git(writerDir, ['push', 'origin', 'main']);
  return git(writerDir, ['rev-parse', 'HEAD']);
}

function createDockerStub(binDir: string, logFile: string, options?: { infoExit?: number }): void {
  const infoExit = options?.infoExit ?? 0;
  writeExecutable(
    path.join(binDir, 'docker'),
    `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "$BPMATE_TEST_DOCKER_LOG"
if [ "\${1:-}" = "info" ]; then
  exit ${infoExit}
fi
exit 0
`,
  );
  if (!fs.existsSync(logFile)) {
    fs.writeFileSync(logFile, '', 'utf8');
  }
}

function createLaunchctlStub(
  binDir: string,
  logFile: string,
  options?: { bootstrapExit?: number },
): void {
  const bootstrapExit = options?.bootstrapExit ?? 0;
  writeExecutable(
    path.join(binDir, 'launchctl'),
    `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "$BPMATE_TEST_LAUNCHCTL_LOG"
if [ "\${1:-}" = "bootstrap" ]; then
  exit ${bootstrapExit}
fi
exit 0
`,
  );
  if (!fs.existsSync(logFile)) {
    fs.writeFileSync(logFile, '', 'utf8');
  }
}

function readLogLines(logFile: string): string[] {
  const raw = fs.readFileSync(logFile, 'utf8');
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function runDeployAsync(env: NodeJS.ProcessEnv): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn('bash', [AUTO_DEPLOY_SCRIPT], { env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Tier 3 real-runtime verification: macOS launchd auto-deploy scripts', () => {
  it('ships executable Bash scripts with strict headers that pass bash -n', () => {
    for (const scriptPath of [AUTO_DEPLOY_SCRIPT, INSTALL_SCRIPT]) {
      expect(fs.existsSync(scriptPath)).toBe(true);
      const stat = fs.statSync(scriptPath);
      expect(stat.mode & 0o111).toBe(0o111);

      const content = fs.readFileSync(scriptPath, 'utf8');
      expect(content.startsWith('#!/usr/bin/env bash\n')).toBe(true);
      expect(content).toContain('set -euo pipefail');

      const syntax = spawnSync('bash', ['-n', scriptPath], { encoding: 'utf8' });
      expect(syntax.status).toBe(0);
      expect(syntax.stderr).toBe('');
    }
  });

  it('mac-auto-deploy.sh prepends Homebrew paths ahead of /usr/bin and defaults to shared /tmp lock path', () => {
    const root = makeTempDir('bpmate-autodeploy-path-');
    const { cloneDir } = setupBareRemoteAndClone(root);
    const binDir = path.join(root, 'bin');
    const pathDump = path.join(root, 'path.txt');

    writeExecutable(
      path.join(binDir, 'docker'),
      `#!/usr/bin/env bash
set -euo pipefail
printf '%s' "$PATH" > "$BPMATE_TEST_PATH_DUMP"
exit 1
`,
    );

    const res = spawnSync('bash', [AUTO_DEPLOY_SCRIPT], {
      encoding: 'utf8',
      env: {
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        HOME: root,
        TMPDIR: path.join(root, 'custom-tmpdir'),
        BPMATE_PREPEND_PATH: binDir,
        BPMATE_REPO_DIR: cloneDir,
        BPMATE_TEST_PATH_DUMP: pathDump,
      },
    });

    expect(res.status).toBe(0);
    const effectivePath = fs.readFileSync(pathDump, 'utf8').split(':');
    expect(effectivePath[0]).toBe(binDir);
    expect(effectivePath.indexOf('/opt/homebrew/bin')).toBeGreaterThan(-1);
    expect(effectivePath.indexOf('/opt/homebrew/bin')).toBeLessThan(effectivePath.indexOf('/usr/bin'));
    expect(effectivePath.indexOf('/usr/local/bin')).toBeLessThan(effectivePath.indexOf('/usr/bin'));

    const scriptText = fs.readFileSync(AUTO_DEPLOY_SCRIPT, 'utf8');
    expect(scriptText).toContain('LOCK_DIR="${BPMATE_LOCK_DIR:-/tmp/bpmate-autodeploy.lock}"');
    expect(scriptText).not.toMatch(/\$\{?TMPDIR\b/);

    // Reject root '/' as BPMATE_LOCK_DIR fail-closed.
    const rootLock = spawnSync('bash', [AUTO_DEPLOY_SCRIPT], {
      encoding: 'utf8',
      env: {
        ...process.env,
        BPMATE_REPO_DIR: cloneDir,
        BPMATE_LOCK_DIR: '/',
      },
    });
    expect(rootLock.status).not.toBe(0);
    expect(rootLock.stdout).toContain("cannot be '/'");
  });

  it('mac-auto-deploy.sh exits 0 gracefully when repo is missing, non-git, or HOME is unset', () => {
    const root = makeTempDir('bpmate-autodeploy-missing-');
    const binDir = path.join(root, 'bin');
    const dockerLog = path.join(root, 'docker.log');
    const lockDir = path.join(root, 'deploy.lock');
    createDockerStub(binDir, dockerLog);

    for (const candidate of [path.join(root, 'does-not-exist'), path.join(root, 'plain-dir')]) {
      if (candidate.endsWith('plain-dir')) {
        fs.mkdirSync(candidate, { recursive: true });
      }
      const res = spawnSync('bash', [AUTO_DEPLOY_SCRIPT], {
        encoding: 'utf8',
        env: {
          ...process.env,
          BPMATE_PREPEND_PATH: binDir,
          BPMATE_REPO_DIR: candidate,
          BPMATE_LOCK_DIR: lockDir,
          BPMATE_TEST_DOCKER_LOG: dockerLog,
        },
      });
      expect(res.status).toBe(0);
      expect(res.stdout).toMatch(/^\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\]/);
      expect(readLogLines(dockerLog)).toEqual([]);
      expect(fs.existsSync(lockDir)).toBe(false);
    }

    const noHome = spawnSync('bash', [AUTO_DEPLOY_SCRIPT], {
      encoding: 'utf8',
      env: {
        PATH: '/usr/bin:/bin',
        BPMATE_PREPEND_PATH: binDir,
        BPMATE_LOCK_DIR: lockDir,
        BPMATE_TEST_DOCKER_LOG: dockerLog,
      },
    });
    expect(noHome.status).toBe(0);
    expect(noHome.stderr).toBe('');
    expect(noHome.stdout).toContain('Neither BPMATE_REPO_DIR nor HOME is set');
  });

  it('mac-auto-deploy.sh exits 0 without touching git when docker info fails (e.g., Colima starting)', () => {
    const root = makeTempDir('bpmate-autodeploy-docker-down-');
    const { cloneDir, writerDir, initialSha } = setupBareRemoteAndClone(root);
    pushNewCommit(writerDir, 'second', 'new upstream commit');

    const binDir = path.join(root, 'bin');
    const dockerLog = path.join(root, 'docker.log');
    const lockDir = path.join(root, 'deploy.lock');
    createDockerStub(binDir, dockerLog, { infoExit: 1 });

    const res = spawnSync('bash', [AUTO_DEPLOY_SCRIPT], {
      encoding: 'utf8',
      env: {
        ...process.env,
        BPMATE_PREPEND_PATH: binDir,
        BPMATE_REPO_DIR: cloneDir,
        BPMATE_LOCK_DIR: lockDir,
        BPMATE_TEST_DOCKER_LOG: dockerLog,
      },
    });

    expect(res.status).toBe(0);
    expect(res.stdout).toContain('Docker daemon is not ready');
    expect(readLogLines(dockerLog)).toEqual(['info']);
    expect(git(cloneDir, ['rev-parse', 'HEAD'])).toBe(initialSha);
    expect(git(cloneDir, ['rev-parse', 'origin/main'])).toBe(initialSha);
    expect(fs.existsSync(lockDir)).toBe(false);
  });

  it('mac-auto-deploy.sh exits 0 quietly without invoking docker compose when already up to date or ahead', () => {
    const root = makeTempDir('bpmate-autodeploy-noop-');
    const { cloneDir } = setupBareRemoteAndClone(root);
    const binDir = path.join(root, 'bin');
    const dockerLog = path.join(root, 'docker.log');
    const lockDir = path.join(root, 'deploy.lock');
    createDockerStub(binDir, dockerLog);

    const upToDate = spawnSync('bash', [AUTO_DEPLOY_SCRIPT], {
      encoding: 'utf8',
      env: {
        ...process.env,
        BPMATE_PREPEND_PATH: binDir,
        BPMATE_REPO_DIR: cloneDir,
        BPMATE_LOCK_DIR: lockDir,
        BPMATE_TEST_DOCKER_LOG: dockerLog,
      },
    });
    expect(upToDate.status).toBe(0);
    expect(upToDate.stdout).toBe('');
    expect(readLogLines(dockerLog)).toEqual(['info']);
    expect(fs.existsSync(lockDir)).toBe(false);

    // Local commit ahead of origin/main should not trigger a rebuild loop.
    fs.writeFileSync(path.join(cloneDir, 'LOCAL.txt'), 'ahead\n', 'utf8');
    git(cloneDir, ['add', 'LOCAL.txt']);
    git(cloneDir, ['commit', '-m', 'local ahead']);

    const ahead = spawnSync('bash', [AUTO_DEPLOY_SCRIPT], {
      encoding: 'utf8',
      env: {
        ...process.env,
        BPMATE_PREPEND_PATH: binDir,
        BPMATE_REPO_DIR: cloneDir,
        BPMATE_LOCK_DIR: lockDir,
        BPMATE_TEST_DOCKER_LOG: dockerLog,
      },
    });
    expect(ahead.status).toBe(0);
    expect(ahead.stdout).toBe('');
    expect(readLogLines(dockerLog)).toEqual(['info', 'info']);
    expect(fs.existsSync(lockDir)).toBe(false);
  });

  it('mac-auto-deploy.sh fast-forwards HEAD (preferring FETCH_HEAD over stale tracking ref) and invokes docker compose', () => {
    const root = makeTempDir('bpmate-autodeploy-update-');
    const { cloneDir, writerDir, initialSha } = setupBareRemoteAndClone(root);
    // Clear remote.origin.fetch so refs/remotes/origin/main stays stale at initialSha.
    git(cloneDir, ['config', '--unset-all', 'remote.origin.fetch']);
    const nextSha = pushNewCommit(writerDir, 'deployed-v2', 'release v2');

    const binDir = path.join(root, 'bin');
    const dockerLog = path.join(root, 'docker.log');
    const lockDir = path.join(root, 'deploy.lock');
    createDockerStub(binDir, dockerLog);

    const res = spawnSync('bash', [AUTO_DEPLOY_SCRIPT], {
      encoding: 'utf8',
      env: {
        ...process.env,
        BPMATE_PREPEND_PATH: binDir,
        BPMATE_REPO_DIR: cloneDir,
        BPMATE_LOCK_DIR: lockDir,
        BPMATE_TEST_DOCKER_LOG: dockerLog,
      },
    });

    expect(res.status).toBe(0);
    const initialShort = git(cloneDir, ['rev-parse', '--short', initialSha]);
    const nextShort = git(cloneDir, ['rev-parse', '--short', nextSha]);
    expect(git(cloneDir, ['rev-parse', 'HEAD'])).toBe(nextSha);
    expect(git(cloneDir, ['rev-parse', 'refs/remotes/origin/main'])).toBe(initialSha);
    expect(fs.readFileSync(path.join(cloneDir, 'README.md'), 'utf8')).toBe('deployed-v2\n');
    expect(res.stdout).toContain(`${initialShort} -> ${nextShort}`);
    expect(res.stdout).toContain(`Deploy complete: now running ${nextShort}`);
    expect(res.stdout).toMatch(/^\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\]/m);
    expect(readLogLines(dockerLog)).toEqual([
      'info',
      'compose up -d --build --force-recreate --wait app',
    ]);
    expect(fs.existsSync(path.join(cloneDir, '.git', 'bpmate-deploy-pending'))).toBe(false);
    expect(fs.existsSync(lockDir)).toBe(false);
    expect(fs.existsSync(`${lockDir}.recover`)).toBe(false);
  });

  it('mac-auto-deploy.sh retries automatically on next tick after transient docker compose failure', () => {
    const root = makeTempDir('bpmate-autodeploy-retry-');
    const { cloneDir, writerDir } = setupBareRemoteAndClone(root);
    const nextSha = pushNewCommit(writerDir, 'v2-retry', 'release v2');

    const binDir = path.join(root, 'bin');
    const dockerLog = path.join(root, 'docker.log');
    const failOnceFlag = path.join(root, 'fail-once');
    const lockDir = path.join(root, 'deploy.lock');
    const pendingMarker = path.join(cloneDir, '.git', 'bpmate-deploy-pending');

    fs.writeFileSync(dockerLog, '', 'utf8');
    fs.writeFileSync(failOnceFlag, '1', 'utf8');
    writeExecutable(
      path.join(binDir, 'docker'),
      `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "$BPMATE_TEST_DOCKER_LOG"
if [ "\${1:-}" = "info" ]; then
  exit 0
fi
if [ -f "$BPMATE_TEST_FAIL_ONCE" ]; then
  rm -f "$BPMATE_TEST_FAIL_ONCE"
  exit 1
fi
exit 0
`,
    );

    const env = {
      ...process.env,
      BPMATE_PREPEND_PATH: binDir,
      BPMATE_REPO_DIR: cloneDir,
      BPMATE_LOCK_DIR: lockDir,
      BPMATE_TEST_DOCKER_LOG: dockerLog,
      BPMATE_TEST_FAIL_ONCE: failOnceFlag,
    };

    // Run 1: git pull advances HEAD, docker compose fails transiently, pending marker remains.
    const run1 = spawnSync('bash', [AUTO_DEPLOY_SCRIPT], { encoding: 'utf8', env });
    expect(run1.status).not.toBe(0);
    expect(git(cloneDir, ['rev-parse', 'HEAD'])).toBe(nextSha);
    expect(fs.existsSync(pendingMarker)).toBe(true);
    expect(fs.existsSync(lockDir)).toBe(false);

    // Run 2: same HEAD == origin/main, pending marker triggers automatic retry and clears marker on success.
    const run2 = spawnSync('bash', [AUTO_DEPLOY_SCRIPT], { encoding: 'utf8', env });
    const nextShort = git(cloneDir, ['rev-parse', '--short', nextSha]);
    expect(run2.status).toBe(0);
    expect(run2.stdout).toContain(`Retrying pending deploy for ${nextShort}`);
    expect(run2.stdout).toContain(`Deploy complete: now running ${nextShort}`);
    expect(fs.existsSync(pendingMarker)).toBe(false);
    expect(fs.existsSync(lockDir)).toBe(false);

    // Run 3: completely quiet no-op once pending marker is cleared.
    const run3 = spawnSync('bash', [AUTO_DEPLOY_SCRIPT], { encoding: 'utf8', env });
    expect(run3.status).toBe(0);
    expect(run3.stdout).toBe('');
    expect(readLogLines(dockerLog)).toEqual([
      'info',
      'compose up -d --build --force-recreate --wait app',
      'info',
      'compose up -d --build --force-recreate --wait app',
      'info',
    ]);
  });

  it('mac-auto-deploy.sh exits 0 on transient git fetch failure and releases lock', () => {
    const root = makeTempDir('bpmate-autodeploy-fetch-fail-');
    const { cloneDir, initialSha } = setupBareRemoteAndClone(root);
    git(cloneDir, ['remote', 'set-url', 'origin', path.join(root, 'unreachable.git')]);

    const binDir = path.join(root, 'bin');
    const dockerLog = path.join(root, 'docker.log');
    const lockDir = path.join(root, 'deploy.lock');
    createDockerStub(binDir, dockerLog);

    const res = spawnSync('bash', [AUTO_DEPLOY_SCRIPT], {
      encoding: 'utf8',
      env: {
        ...process.env,
        BPMATE_PREPEND_PATH: binDir,
        BPMATE_REPO_DIR: cloneDir,
        BPMATE_LOCK_DIR: lockDir,
        BPMATE_TEST_DOCKER_LOG: dockerLog,
      },
    });

    expect(res.status).toBe(0);
    expect(res.stdout).toContain('git fetch origin main failed');
    expect(git(cloneDir, ['rev-parse', 'HEAD'])).toBe(initialSha);
    expect(readLogLines(dockerLog)).toEqual(['info']);
    expect(fs.existsSync(lockDir)).toBe(false);
  });

  it('mac-auto-deploy.sh respects active PID & fresh initializing locks, and recovers dead/missing/corrupt/overflow locks past stale threshold', () => {
    const root = makeTempDir('bpmate-autodeploy-lock-');
    const { cloneDir, writerDir, initialSha } = setupBareRemoteAndClone(root);
    let expectedSha = pushNewCommit(writerDir, 'v2-after-lock', 'after lock');

    const binDir = path.join(root, 'bin');
    const dockerLog = path.join(root, 'docker.log');
    const lockDir = path.join(root, 'deploy.lock');
    createDockerStub(binDir, dockerLog);

    const env = {
      ...process.env,
      BPMATE_PREPEND_PATH: binDir,
      BPMATE_REPO_DIR: cloneDir,
      BPMATE_LOCK_DIR: lockDir,
      BPMATE_STALE_LOCK_SECONDS: '120',
      BPMATE_TEST_DOCKER_LOG: dockerLog,
    };

    // Active lock held by current live test process PID.
    fs.mkdirSync(lockDir, { recursive: true });
    fs.writeFileSync(path.join(lockDir, 'pid'), `${process.pid}\n`, 'utf8');

    const blocked = spawnSync('bash', [AUTO_DEPLOY_SCRIPT], { encoding: 'utf8', env });
    expect(blocked.status).toBe(0);
    expect(blocked.stdout).toContain('Deploy already in progress');
    expect(git(cloneDir, ['rev-parse', 'HEAD'])).toBe(initialSha);
    expect(fs.existsSync(lockDir)).toBe(true);

    // Fresh lock directory with no pid file yet (within grace window) must NOT be stolen.
    fs.unlinkSync(path.join(lockDir, 'pid'));
    const freshInit = spawnSync('bash', [AUTO_DEPLOY_SCRIPT], { encoding: 'utf8', env });
    expect(freshInit.status).toBe(0);
    expect(freshInit.stdout).toContain('Deploy already in progress');
    expect(git(cloneDir, ['rev-parse', 'HEAD'])).toBe(initialSha);
    expect(fs.existsSync(lockDir)).toBe(true);

    // Backdated missing, empty, corrupt, zero, negative, overflow, and non-UTF8 PID locks recover cleanly.
    const oldTime = new Date(Date.now() - 300_000);
    const staleVariants: Array<{ name: string; content: Buffer | null }> = [
      { name: 'dead-pid', content: Buffer.from('99999999\n', 'utf8') },
      { name: 'missing-pid', content: null },
      { name: 'empty-pid', content: Buffer.from('', 'utf8') },
      { name: 'corrupt-pid', content: Buffer.from('not-a-pid\n', 'utf8') },
      { name: 'zero-pid', content: Buffer.from('0\n', 'utf8') },
      { name: 'negative-pid', content: Buffer.from('-1\n', 'utf8') },
      { name: 'overflow-pid', content: Buffer.from('99999999999999999999999999\n', 'utf8') },
      { name: 'non-utf8-pid', content: Buffer.from([0xff, 0xfe]) },
    ];

    for (let i = 0; i < staleVariants.length; i += 1) {
      const variant = staleVariants[i]!;
      if (i > 0) {
        expectedSha = pushNewCommit(writerDir, `v-${variant.name}`, `commit ${variant.name}`);
      }
      fs.rmSync(lockDir, { recursive: true, force: true });
      fs.mkdirSync(lockDir, { recursive: true });
      if (variant.content !== null) {
        fs.writeFileSync(path.join(lockDir, 'pid'), variant.content);
      }
      fs.utimesSync(lockDir, oldTime, oldTime);

      const recovered = spawnSync('bash', [AUTO_DEPLOY_SCRIPT], { encoding: 'utf8', env });
      expect(recovered.status).toBe(0);
      expect(recovered.stderr).not.toContain('integer expression expected');
      expect(recovered.stderr).not.toContain('Illegal byte sequence');
      expect(recovered.stderr).not.toMatch(/\[: .*:/);
      expect(recovered.stdout).toContain('Recovering stale deploy lock');
      expect(git(cloneDir, ['rev-parse', 'HEAD'])).toBe(expectedSha);
      expect(fs.existsSync(lockDir)).toBe(false);
      expect(fs.existsSync(`${lockDir}.recover`)).toBe(false);
    }
  });

  it('mac-auto-deploy.sh serializes concurrent stale-lock recovery via .recover lock and atomic mv', async () => {
    const root = makeTempDir('bpmate-autodeploy-race-');
    const { cloneDir, writerDir } = setupBareRemoteAndClone(root);
    const nextSha = pushNewCommit(writerDir, 'v2-race', 'race test');

    const binDir = path.join(root, 'bin');
    const lockDir = path.join(root, 'deploy.lock');
    const activeDir = path.join(root, 'compose.active');
    const raceLog = path.join(root, 'race.log');
    const overlapFlag = path.join(root, 'overlap.detected');

    fs.writeFileSync(raceLog, '', 'utf8');
    writeExecutable(
      path.join(binDir, 'docker'),
      `#!/usr/bin/env bash
set -euo pipefail
if [ "\${1:-}" = "info" ]; then
  exit 0
fi
if ! mkdir "$BPMATE_TEST_ACTIVE_DIR" 2>/dev/null; then
  printf 'OVERLAP\\n' > "$BPMATE_TEST_OVERLAP_FLAG"
  exit 99
fi
printf 'ENTER %s\\n' "$$" >> "$BPMATE_TEST_RACE_LOG"
sleep 0.15
printf 'EXIT %s\\n' "$$" >> "$BPMATE_TEST_RACE_LOG"
rmdir "$BPMATE_TEST_ACTIVE_DIR"
exit 0
`,
    );

    fs.mkdirSync(lockDir, { recursive: true });
    fs.writeFileSync(path.join(lockDir, 'pid'), '99999999\n', 'utf8');

    const env = {
      ...process.env,
      BPMATE_PREPEND_PATH: binDir,
      BPMATE_REPO_DIR: cloneDir,
      BPMATE_LOCK_DIR: lockDir,
      BPMATE_TEST_ACTIVE_DIR: activeDir,
      BPMATE_TEST_OVERLAP_FLAG: overlapFlag,
      BPMATE_TEST_RACE_LOG: raceLog,
    };

    const results = await Promise.all([
      runDeployAsync(env),
      runDeployAsync(env),
      runDeployAsync(env),
    ]);

    expect(fs.existsSync(overlapFlag)).toBe(false);
    for (const res of results) {
      expect(res.code).toBe(0);
    }
    const events = readLogLines(raceLog);
    expect(events.filter((e) => e.startsWith('ENTER '))).toHaveLength(1);
    expect(events.filter((e) => e.startsWith('EXIT '))).toHaveLength(1);
    expect(git(cloneDir, ['rev-parse', 'HEAD'])).toBe(nextSha);
    expect(fs.existsSync(lockDir)).toBe(false);
    expect(fs.existsSync(`${lockDir}.recover`)).toBe(false);
  });

  it('install-mac-autodeploy.sh installs valid plist idempotently, escapes XML chars, handles CDPATH, and uninstalls cleanly', () => {
    const root = makeTempDir('bpmate-install-');
    const specialRepo = path.join(root, "bp&mate's repo");
    const launchAgentsDir = path.join(root, 'Launch & Agents');
    const logsDir = path.join(root, 'Logs & Out');
    const fakeHome = path.join(root, "home&user'1");
    const binDir = path.join(root, 'bin');
    const launchctlLog = path.join(root, 'launchctl.log');
    const cdpathDecoy = path.join(root, 'cdpath-decoy');

    fs.mkdirSync(path.join(specialRepo, 'scripts'), { recursive: true });
    fs.copyFileSync(AUTO_DEPLOY_SCRIPT, path.join(specialRepo, 'scripts', 'mac-auto-deploy.sh'));
    fs.chmodSync(path.join(specialRepo, 'scripts', 'mac-auto-deploy.sh'), 0o644);
    fs.mkdirSync(fakeHome, { recursive: true });
    fs.mkdirSync(cdpathDecoy, { recursive: true });
    createLaunchctlStub(binDir, launchctlLog);

    const launchctlStub = path.join(binDir, 'launchctl');
    const plistPath = path.join(launchAgentsDir, 'com.bpmate.autodeploy.plist');
    const expectedLogPath = path.join(logsDir, 'bpmate-autodeploy.log');
    const expectedScriptPath = path.join(specialRepo, 'scripts', 'mac-auto-deploy.sh');
    const uid = process.getuid
      ? String(process.getuid())
      : execFileSync('id', ['-u'], { encoding: 'utf8' }).trim();

    const env = {
      ...process.env,
      HOME: fakeHome,
      BPMATE_REPO_DIR: specialRepo,
      BPMATE_LAUNCHAGENTS_DIR: launchAgentsDir,
      BPMATE_LOGS_DIR: logsDir,
      BPMATE_LAUNCHCTL_BIN: launchctlStub,
      BPMATE_TEST_LAUNCHCTL_LOG: launchctlLog,
    };

    // First install.
    const first = spawnSync('bash', [INSTALL_SCRIPT], { encoding: 'utf8', env });
    expect(first.status).toBe(0);
    expect(first.stdout).toContain('com.bpmate.autodeploy');
    expect(first.stdout).toContain(expectedLogPath);
    expect(first.stdout).toContain('--uninstall');
    expect(fs.statSync(expectedScriptPath).mode & 0o111).toBe(0o111);
    expect(fs.existsSync(plistPath)).toBe(true);

    const rawPlist = fs.readFileSync(plistPath, 'utf8');
    expect(rawPlist).toContain('bp&amp;mate&apos;s repo');
    expect(rawPlist).toContain('Logs &amp; Out');
    expect(rawPlist).toContain('home&amp;user&apos;1');

    // Parse with Python plistlib to verify strict Apple XML plist validity.
    const parsedJson = execFileSync(
      'python3',
      [
        '-c',
        'import json, plistlib, sys; print(json.dumps(plistlib.load(open(sys.argv[1], "rb"))))',
        plistPath,
      ],
      { encoding: 'utf8' },
    );
    const parsed = JSON.parse(parsedJson) as {
      Label: string;
      ProgramArguments: string[];
      WorkingDirectory: string;
      RunAtLoad: boolean;
      StartInterval: number;
      StandardOutPath: string;
      StandardErrorPath: string;
      EnvironmentVariables: {
        PATH: string;
        HOME: string;
        BPMATE_REPO_DIR: string;
      };
    };

    expect(parsed).toEqual({
      Label: 'com.bpmate.autodeploy',
      ProgramArguments: ['/bin/bash', expectedScriptPath],
      WorkingDirectory: specialRepo,
      RunAtLoad: true,
      StartInterval: 60,
      StandardOutPath: expectedLogPath,
      StandardErrorPath: expectedLogPath,
      EnvironmentVariables: {
        PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
        HOME: fakeHome,
        BPMATE_REPO_DIR: specialRepo,
      },
    });

    // Second install via relative BPMATE_REPO_DIR with CDPATH set must remain idempotent.
    const second = spawnSync('bash', [INSTALL_SCRIPT], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...env,
        CDPATH: `${root}:${cdpathDecoy}`,
        BPMATE_REPO_DIR: "bp&mate's repo",
      },
    });
    expect(second.status).toBe(0);
    expect(readLogLines(launchctlLog)).toEqual([
      `bootout gui/${uid} ${plistPath}`,
      `bootstrap gui/${uid} ${plistPath}`,
      `bootout gui/${uid} ${plistPath}`,
      `bootstrap gui/${uid} ${plistPath}`,
    ]);

    // Uninstall boots out and removes plist cleanly (and repeats cleanly).
    const uninstall1 = spawnSync('bash', [INSTALL_SCRIPT, '--uninstall'], { encoding: 'utf8', env });
    expect(uninstall1.status).toBe(0);
    expect(uninstall1.stdout).toContain('Uninstalled com.bpmate.autodeploy');
    expect(fs.existsSync(plistPath)).toBe(false);

    const uninstall2 = spawnSync('bash', [INSTALL_SCRIPT, '--uninstall'], { encoding: 'utf8', env });
    expect(uninstall2.status).toBe(0);
    expect(readLogLines(launchctlLog).slice(-2)).toEqual([
      `bootout gui/${uid} ${plistPath}`,
      `bootout gui/${uid} ${plistPath}`,
    ]);
  });

  it('install-mac-autodeploy.sh removes fresh plist or restores backup plist when launchctl bootstrap fails', () => {
    const root = makeTempDir('bpmate-install-rollback-');
    const repo = path.join(root, 'repo');
    const launchAgentsDir = path.join(root, 'LaunchAgents');
    const logsDir = path.join(root, 'Logs');
    const binDir = path.join(root, 'bin');
    const launchctlLog = path.join(root, 'launchctl.log');

    fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true });
    fs.copyFileSync(AUTO_DEPLOY_SCRIPT, path.join(repo, 'scripts', 'mac-auto-deploy.sh'));
    createLaunchctlStub(binDir, launchctlLog, { bootstrapExit: 5 });

    const plistPath = path.join(launchAgentsDir, 'com.bpmate.autodeploy.plist');
    const env = {
      ...process.env,
      HOME: root,
      BPMATE_REPO_DIR: repo,
      BPMATE_LAUNCHAGENTS_DIR: launchAgentsDir,
      BPMATE_LOGS_DIR: logsDir,
      BPMATE_LAUNCHCTL_BIN: path.join(binDir, 'launchctl'),
      BPMATE_TEST_LAUNCHCTL_LOG: launchctlLog,
    };

    // Fresh install failure removes the broken plist.
    const freshFail = spawnSync('bash', [INSTALL_SCRIPT], { encoding: 'utf8', env });
    expect(freshFail.status).not.toBe(0);
    expect(freshFail.stderr).toContain('launchctl bootstrap failed');
    expect(fs.existsSync(plistPath)).toBe(false);

    // Upgrade failure restores previous plist contents intact.
    fs.mkdirSync(launchAgentsDir, { recursive: true });
    const previousPlist = '<plist><dict><key>Label</key><string>previous</string></dict></plist>\n';
    fs.writeFileSync(plistPath, previousPlist, 'utf8');

    const upgradeFail = spawnSync('bash', [INSTALL_SCRIPT], { encoding: 'utf8', env });
    expect(upgradeFail.status).not.toBe(0);
    expect(upgradeFail.stderr).toContain('launchctl bootstrap failed');
    expect(fs.readFileSync(plistPath, 'utf8')).toBe(previousPlist);
    expect(fs.readdirSync(launchAgentsDir)).toEqual(['com.bpmate.autodeploy.plist']);
  });

  it('install-mac-autodeploy.sh handles --help and fails closed on unknown flags or missing deploy script', () => {
    const help = spawnSync('bash', [INSTALL_SCRIPT, '--help'], { encoding: 'utf8' });
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('--uninstall');

    const badFlag = spawnSync('bash', [INSTALL_SCRIPT, '--bogus'], { encoding: 'utf8' });
    expect(badFlag.status).not.toBe(0);
    expect(badFlag.stderr).toContain('unknown argument');

    const root = makeTempDir('bpmate-install-missing-');
    const launchctlLog = path.join(root, 'launchctl.log');
    const binDir = path.join(root, 'bin');
    createLaunchctlStub(binDir, launchctlLog);
    const emptyRepo = path.join(root, 'empty-repo');
    const launchAgentsDir = path.join(root, 'LaunchAgents');
    fs.mkdirSync(emptyRepo, { recursive: true });

    const missing = spawnSync('bash', [INSTALL_SCRIPT], {
      encoding: 'utf8',
      env: {
        ...process.env,
        BPMATE_REPO_DIR: emptyRepo,
        BPMATE_LAUNCHAGENTS_DIR: launchAgentsDir,
        BPMATE_LOGS_DIR: path.join(root, 'Logs'),
        BPMATE_LAUNCHCTL_BIN: path.join(binDir, 'launchctl'),
        BPMATE_TEST_LAUNCHCTL_LOG: launchctlLog,
      },
    });
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toContain('deploy script not found');
    expect(fs.existsSync(path.join(launchAgentsDir, 'com.bpmate.autodeploy.plist'))).toBe(false);
    expect(readLogLines(launchctlLog)).toEqual([]);
  });
});

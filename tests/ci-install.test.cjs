'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
const script = path.join(root, 'scripts', 'ci-install.sh');
const read = (name) => fs.readFileSync(path.join(root, '.github', 'workflows', name), 'utf8');

// Stub every system command so the script runs anywhere and installs nothing.
function run(target, failures) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-install-'));
  const stub = (name, body) => fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  stub('sudo', 'exec "$@"');
  stub('timeout', 'shift 2; exec "$@"');
  stub('tee', 'cat >/dev/null');
  stub('sleep', 'exit 0');
  stub('dpkg', 'exit 0');
  stub('apt-get', `echo "$*" >> "${dir}/calls"
[ "$(wc -l < "${dir}/calls")" -gt ${failures} ] || exit 7`);
  const result = spawnSync('bash', [script, target], {
    env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}` },
    encoding: 'utf8',
  });
  const calls = fs.existsSync(path.join(dir, 'calls')) ? fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n') : [];
  fs.rmSync(dir, { recursive: true, force: true });
  return { status: result.status, calls };
}

test('the script parses', () => {
  execFileSync('bash', ['-n', script]);
});

test('a failed attempt is retried and the install then succeeds', () => {
  const { status, calls } = run('ffmpeg', 1);
  assert.equal(status, 0);
  assert.equal(calls.length, 3); // update, update again, install
  assert.match(calls[2], /install .*ffmpeg/);
});

test('a failing index refresh is retried, asks apt to report errors, and does not block the install', () => {
  const { status, calls } = run('ffmpeg', 3);
  assert.equal(status, 0);
  assert.equal(calls.length, 4);
  assert.ok(calls.slice(0, 3).every((c) => c.startsWith('update') && c.includes('APT::Update::Error-Mode=any')));
  assert.match(calls[3], /^install /);
});

test('three failed installs end the job with the command exit status', () => {
  const { status, calls } = run('ffmpeg', 99);
  assert.equal(status, 7);
  assert.equal(calls.length, 6); // three refreshes, three installs
});

test('every retry budget fits inside its workflow step', () => {
  const source = fs.readFileSync(script, 'utf8');
  // Worst case per command: three attempts with the 30s kill grace, then two recoveries (60s + 10s grace + 10s pause).
  const budget = (target) => {
    const block = source.split(`  ${target})\n`)[1].split(';;')[0];
    return [...block.matchAll(/retry (\d+)s /g)].reduce((sum, m) => sum + 3 * (Number(m[1]) + 30) + 2 * 80, 0);
  };
  for (const name of ['verify.yml', 'experimental-six-encounters.yml']) {
    const found = [...read(name).matchAll(/timeout-minutes: (\d+)\n\s+run: bash \S*scripts\/ci-install\.sh"? (\w+)/g)];
    assert.ok(found.length > 0, name);
    for (const [, minutes, target] of found) assert.ok(budget(target) < Number(minutes) * 60, `${name} ${target}`);
  }
});

test('an unknown target is refused', () => {
  assert.equal(run('nothing', 0).status, 2);
});

test('workflows install only through the bounded script', () => {
  for (const name of ['verify.yml', 'experimental-six-encounters.yml']) {
    const text = read(name);
    assert.doesNotMatch(text, /--with-deps|apt-get/, name);
    assert.match(text, /scripts\/ci-install\.sh"? chromium/, name);
  }
});

test('the experimental suite runs on pushes to main', () => {
  assert.match(read('experimental-six-encounters.yml'), /push:\n\s+branches: \['main'\]/);
});

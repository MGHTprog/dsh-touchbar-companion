import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createRelay, listenLocal } from '../plugin/index.js';

const run = promisify(execFile);
const executable = process.env.DSH_TOUCHBAR_TEST_EXECUTABLE
  ?? fileURLToPath(new URL('../build/DSH Touch Bar.app/Contents/MacOS/DSHTouchBar', import.meta.url));

test('the actual AppKit buttons enter the Model and Permissions pages and Back does not submit', async () => {
  const { stdout } = await run(executable, ['--check-pickers'], { timeout: 3000 });
  assert.match(stdout, /Model and permission buttons enter independent pages/);
});

test('the bundled native binary reads only the private bridge and validates its state', async t => {
  const tmp = await mkdtemp('/tmp/dsh-tb-test-');
  const path = join(tmp, `dsh-touchbar-bridge-${process.getuid()}`, 'bridge.sock');
  const relay = createRelay();
  const close = await listenLocal(path, relay);
  t.after(async () => {
    await close();
    await rm(tmp, { recursive: true, force: true });
  });
  const check = () => run(executable, ['--check-bridge'], { env: { ...process.env, TMPDIR: tmp }, timeout: 3000 });
  assert.match((await check()).stdout, /no focused DSH view/);
  const controls = [
    { kind: 'model', label: '模型', enabled: true, choices: [
      { id: 'm0', label: 'DeepSeek', selected: true, confirm: false },
      { id: 'm1', label: 'Demo', selected: false, confirm: false },
    ] },
    { kind: 'stop', label: '停止', enabled: true },
    { kind: 'permission', label: '权限', enabled: false },
  ];
  relay.update({ page: randomUUID(), state: {
    revision: randomUUID(), locale: 'zh', controls, tasks: [{ id: 'a', label: '测试任务', selected: true,
      stats: { startedAt: Date.now(), turns: 3, tokens: 8642 } }],
  } });
  assert.match((await check()).stdout, /valid Touch Bar state/);
  await chmod(path, 0o666);
  await assert.rejects(check(), error => error.code === 1 && /Bridge unavailable/.test(error.stdout));
});

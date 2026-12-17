import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createRelay, createTimingReader, listenLocal, permissionNeedsScreen } from '../index.js';

const render = () => ({
  revision: randomUUID(), locale: 'en',
  tasks: [{ id: 'active', label: 'Active', selected: true }, { id: 'other', label: 'Other', selected: false }],
  controls: [{ kind: 'model', label: 'Model', enabled: true }, { kind: 'send', label: 'Send', enabled: true }, { kind: 'permission', label: 'Permissions', enabled: true }],
});

test('drains eligible gestures once and invalidates expired, modified and evicted views', () => {
  let time = 0;
  const relay = createRelay(() => time);
  const page = randomUUID();
  const other = randomUUID();
  const state = render();
  const tap = (kind, id, revision = state.revision) => relay.request({ op: 'tap', revision, kind, id });
  assert.deepEqual(relay.request({ op: 'state' }), { state: null });
  assert.deepEqual(relay.update({ page, state }), { tap: null, active: true });
  assert.deepEqual(relay.update({ page: other, state: render() }), { tap: null, active: false });
  assert.deepEqual(tap('task', 'active'), { ok: false });
  assert.deepEqual(tap('permissions-confirm'), { ok: false });
  assert.deepEqual(tap('send', 'active'), { ok: false });
  assert.deepEqual(tap('send', undefined, randomUUID()), { ok: false });
  assert.deepEqual(tap('task', 'other'), { ok: true });
  assert.deepEqual(tap('task', 'other'), { ok: false });
  assert.deepEqual(relay.update({ page, state }).tap, { revision: state.revision, kind: 'task', id: 'other' });
  assert.deepEqual(relay.update({ page, state }).tap, null);
  assert.deepEqual(tap('permission'), { ok: false });
  assert.equal(relay.update({ page, state: { ...state, locale: 'zh' } }), null);
  assert.deepEqual(relay.request({ op: 'state' }), { state: null });

  relay.update({ page, state });
  assert.deepEqual(relay.update({ page: other, state: null }), { tap: null });
  assert.deepEqual(tap('permission'), { ok: true });
  time += 1500;
  assert.deepEqual(relay.request({ op: 'state' }), { state: null });
  assert.deepEqual(relay.update({ page: other, state }), { tap: null, active: true });
});

test('superseding a revision drops pending taps', () => {
  const relay = createRelay();
  const page = randomUUID();
  const a = render();
  const b = render();
  relay.update({ page, state: a });
  assert.deepEqual(relay.request({ op: 'tap', revision: a.revision, kind: 'send' }), { ok: true });
  assert.deepEqual(relay.update({ page, state: b }), { tap: null, active: true });
  assert.deepEqual(relay.request({ op: 'tap', revision: a.revision, kind: 'send' }), { ok: false });
});

test('rejects a state with missing or out-of-order controls', () => {
  const relay = createRelay();
  const page = randomUUID();
  const state = render();
  assert.equal(relay.update({ page, state: { ...state, controls: state.controls.slice(1) } }), null);
  assert.equal(relay.update({ page, state: { ...state, controls: [...state.controls].reverse() } }), null);
  assert.deepEqual(relay.request({ op: 'state' }), { state: null });
});

function request(path, payload) {
  return new Promise((resolve, reject) => {
    const connection = createConnection(path);
    let response = '';
    connection.setEncoding('utf8');
    connection.once('connect', () => connection.write(`${JSON.stringify(payload)}\n`));
    connection.on('data', chunk => { response += chunk; });
    connection.once('error', reject);
    connection.once('end', () => {
      try { resolve(JSON.parse(response)); } catch (err) { reject(err); }
    });
  });
}

test('socket protocol is one response and owner-only', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-touchbar-test-'));
  t.after(() => rm(home, { force: true, recursive: true }));
  const path = join(home, 'owner', 'bridge.sock');
  const relay = createRelay();
  const close = await listenLocal(path, relay);
  try {
    assert.equal((await stat(join(home, 'owner'))).mode & 0o777, 0o700);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.deepEqual(await request(path, { op: 'state' }), { state: null });
    const state = render();
    relay.update({ page: randomUUID(), state });
    assert.deepEqual(await request(path, { op: 'state' }), { state });
    assert.deepEqual(await request(path, { op: 'tap', revision: state.revision, kind: 'send' }), { ok: true });
    assert.deepEqual(await request(path, { op: 'tap', revision: state.revision, kind: 'send' }), { ok: false });
  } finally { await close(); }
});

test('accepts live metrics with the same revision and fences choice ids and permission confirmation', () => {
  let needScreen = false;
  const relay = createRelay(() => 0, () => 1700000000000, () => needScreen);
  const page = randomUUID();
  const state = render();
  state.tasks[0].stats = { startedAt: null, turns: 1, tokens: 10 };
  state.controls[2].choices = [{ id: 'workspace-write', label: 'Workspace', selected: false, confirm: true }];
  const update = () => relay.update({ page, session: 'active', state });
  assert.equal(update().active, true);
  assert.deepEqual(relay.request({ op: 'state' }).state.tasks[0].stats, { startedAt: 1700000000000, turns: 1, tokens: 10 });
  state.tasks[0].stats.tokens = 20;
  assert.equal(update().active, true);
  assert.equal(relay.request({ op: 'state' }).state.controls[2].choices[0].confirm, false);
  const tap = id => relay.request({ op: 'tap', revision: state.revision, kind: 'permission', id });
  assert.deepEqual(tap('not-published'), { ok: false });
  needScreen = true;
  assert.deepEqual(tap('workspace-write'), { ok: true });
  assert.deepEqual(update().tap, { revision: state.revision, kind: 'permission', id: 'workspace-write', screen: true });
});

test('checks actual sandbox and approval before allowing a direct permission switch', () => {
  let current = 'wide';
  const session = {};
  const table = {
    wide: { sandbox: 'danger-full-access', approval: 'never' },
    'read-only': { sandbox: 'read-only', approval: 'ask' },
    'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
  };
  const presets = { current: () => current, resolve: key => table[key] };
  const sessions = { get: key => key === 'task' ? session : undefined };
  const check = name => permissionNeedsScreen(presets, sessions, 'task', name);
  assert.equal(check('read-only'), false);
  assert.equal(check('workspace-write'), false);
  assert.equal(check('custom'), true);
  current = 'read-only';
  assert.equal(check('workspace-write'), true);
  current = 'wide';
  table['workspace-write'].sandbox = 'danger-full-access';
  assert.equal(check('workspace-write'), true);
});

test('reads the live open turn timestamp once per sequence and clears it when the turn stops', async () => {
  let reads = 0;
  let seq = 4;
  const session = { async readEvents(from, to) {
    reads++;
    assert.equal(to, from + 1);
    return [{ type: 'turn/start', seq: from, time: 1000 + from }];
  } };
  const agent = { status: 'running', session };
  const timing = createTimingReader({ get: () => agent, turnBoundaryOf: () => ({ openTurnStartSeq: seq }) });
  assert.equal(timing('task'), null);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(timing('task'), 1004);
  assert.equal(timing('task'), 1004);
  assert.equal(reads, 1);
  seq = 6;
  assert.equal(timing('task'), null);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(timing('task'), 1006);
  agent.status = 'idle';
  assert.equal(timing('task'), null);
});

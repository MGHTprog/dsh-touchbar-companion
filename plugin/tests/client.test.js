import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8');

function fixture({ protocol = 'dsh-app:', stopVisible = true, root, withChoices = false, wrongMenu = false } = {}) {
  let found;
  let cleanup;
  let next;
  let blurred = false;
  let showModal = false;
  let showMenu = false;
  let selected = 'a';
  const captured = [];
  const presses = [];
  const button = (role, label, popup) => ({
    getAttribute: name => ({ 'aria-label': label, 'aria-haspopup': popup })[name] ?? null,
    matches: () => false, closest: () => null, getClientRects: () => [1], click: () => presses.push(role),
  });
  const permission = button('permission', 'Access mode, current: Read only');
  const presets = [{ value: 'read-only', name: 'Read Only' }, { value: 'workspace-write', name: 'Workspace Write' },
    { value: 'danger-full-access', name: 'Full access' }, { value: 'custom', name: 'Custom' }];
  permission.parentElement = { style: { getPropertyValue: () => '--current-permission' } };
  permission.click = () => { showMenu = !showMenu; presses.push('permission'); };
  const menu = {
    ...button('unused', ''), style: { getPropertyValue: () => wrongMenu ? '--other' : '--current-permission' },
    querySelectorAll: () => presets.map(({ value, name }) => ({
      ...button(value, name), textContent: name, querySelector: () => null,
      click() { presses.push(value); if (value === 'danger-full-access') showModal = true; },
    })),
  };
  const model = button('model', 'Select model, current Test Model, reasoning effort Medium', 'menu');
  const stop = button('stop', 'Stop generating');
  const send = button('send', 'Send message');
  const confirm = button('confirm', 'Enable full access');
  const rows = {
    phase: 'ready', ids: ['a', 'b'],
    byId: { a: { id: 'a', displayTitle: 'A', retainedBy: { mainView: 1 } }, b: { id: 'b', displayTitle: 'B', retainedBy: {} } },
  };
  const view = {
    get dataset() { return { conversationSession: selected }; },
    querySelectorAll(selector) { assert.match(selector, /\[data-composer-seat\]/u); return [card]; },
    closest: () => null, getClientRects: () => [1],
  };
  const card = {
    querySelectorAll: () => [permission, model, send, ...(stopVisible ? [stop] : []), confirm], closest: selector => selector === '[data-conversation-content]' ? view : null,
    getClientRects: () => [1],
  };
  const document = {
    visibilityState: 'visible', documentElement: { lang: 'en', dataset: { platform: 'darwin' } }, hasFocus: () => !blurred,
    addEventListener() {}, removeEventListener() {},
    querySelectorAll: selector => selector.includes('aria-modal') ? showModal ? [confirm] : []
      : selector.includes('[role="menu"]') ? showMenu ? [menu] : [] : [view],
  };
  const window = { addEventListener() {}, removeEventListener() {}, __ModuleLoader__: { load: plugin => { found = plugin; } }, dshDesktop: { protocolVersion: 1 } };
  window.self = window.top = window;
  const lexicons = {
    conversation: { 'input.send': 'Send message', 'input.send.queue': 'Queue message', 'input.send.steer': 'Steer message', 'input.stop': 'Stop generating' },
    model: { 'trigger.aria': 'Select model, current {model}', 'trigger.selectAria': 'Select model', 'trigger.ariaEffort': 'Select model, current {model}, reasoning effort {effort}' },
    'permission.access': { mode: 'Access mode, current: {name}', 'preset.readOnly': 'Read Only', 'preset.workspaceWrite': 'Workspace Write', 'preset.fullAccess': 'Full access' },
  };
  runInNewContext(source, {
    window, document, location: { protocol, hostname: 'app' }, crypto: { randomUUID }, AbortController, AbortSignal, performance,
    setTimeout(callback, delay) { if (delay === 35) queueMicrotask(callback); else if (delay !== 850) next = callback; return 1; }, clearTimeout() {},
    getComputedStyle() { return { visibility: 'visible' }; },
    async fetch(path, options) {
      assert.equal(path, '/__dsh_touchbar_companion/v1');
      assert.equal(options.headers['X-DSH-Touchbar-Client'], '1');
      const body = JSON.parse(options.body);
      captured.push(body);
      return { ok: true, json: () => new Promise(resolve => { fixtureApi.result = resolve; }) };
    },
  });
  const fixtureApi = {
    captured, presses, result: null,
    stats: values => { rows.projectionsBySession = { a: { values } }; },
    step: () => next(), blur: () => { blurred = true; }, modal: () => { showModal = true; },
    move: id => { selected = id; rows.byId.a.retainedBy.mainView = id === 'a' ? 1 : 0; rows.byId.b.retainedBy.mainView = id === 'b' ? 1 : 0; },
    async reply(tap) {
      await new Promise(resolve => setImmediate(resolve));
      fixtureApi.result({ active: true, tap });
      await new Promise(resolve => setImmediate(resolve));
    },
    dispose: () => cleanup?.(),
  };
  const sessionStatus = { getSnapshot: () => new Map([['a', { running: true }], ['b', { running: true }]]) };
  const directory = {
    store: { getSnapshot: () => ({ status: 'ready', pending: null, current: { provider: 'p', model: 'one' },
      groups: [{ id: 'p', name: 'Provider', models: [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }] }] }) },
    async select(selection) { presses.push(`${selection.provider}/${selection.model}`); return { ok: true }; },
  };
  const permissionPresets = { async catalog() { return { ok: true, value: { options: withChoices ? presets : [] } }; } };
  const services = {
    sessions: { list: { getSnapshot: () => rows }, binding: () => withChoices ? {
      session: { projections: { faceOf: () => ({ getSnapshot: () => ({ currentValue: 'read-only' }) }) } },
    } : undefined },
    uiSession: { sessionStatus }, 'uiSession.sessionStatus': sessionStatus,
    locale: { bind: namespace => (key, params = {}) => (lexicons[namespace]?.[key] ?? key).replace(/\{(\w+)\}/gu, (_, field) => params[field]) },
    uiWorkspace: { openSession: id => presses.push(id) },
    modelDirectories: { directoryFor: () => directory }, remote: { $on: () => () => {}, permissionPresets }, 'remote.permissionPresets': permissionPresets,
  };
  const plugin = found.factory();
  if (root) {
    fixtureApi.ready = (async () => {
      await root.plugin(ctx => {
        for (const [name, service] of Object.entries(services)) ctx.provide(name, service);
      }).await();
      await root.plugin(plugin).await();
    })();
  } else {
    plugin.apply({ ...services, effect: cb => { cleanup = cb(); }, on: () => () => {} });
  }
  return fixtureApi;
}

test('publishes scoped composer controls only and delegates just to the existing permission trigger', async () => {
  const f = fixture();
  const state = f.captured[0].state;
  assert.deepEqual(state.tasks.map(x => x.id), ['a', 'b']);
  assert.deepEqual(state.controls.map(c => [c.kind, c.enabled]), [['model', true], ['stop', true], ['permission', true]]);
  await f.reply({ kind: 'permission', revision: state.revision });
  assert.deepEqual(f.presses, ['permission']);
  f.dispose();
});

test('never binds a browser and rejects the old Desktop target after view change, blur, or modal', async () => {
  assert.deepEqual(fixture({ protocol: 'https:' }).captured, []);
  for (const mutate of [f => f.move('b'), f => f.blur(), f => f.modal()]) {
    const f = fixture();
    const { revision } = f.captured[0].state;
    mutate(f);
    await f.reply({ kind: 'stop', revision });
    assert.deepEqual(f.presses, []);
    f.dispose();
  }
});

test('dispatches only a known non-selected task id', async () => {
  const f = fixture();
  const { revision } = f.captured[0].state;
  await f.reply({ kind: 'task', revision, id: 'b' });
  assert.deepEqual(f.presses, ['b']);
  f.dispose();
});

test('uses the actual Model and Send or Stop controls rather than the status alone', async () => {
  for (const kind of ['model', 'send', 'stop']) {
    const f = fixture({ stopVisible: kind !== 'send' });
    const state = f.captured[0].state;
    assert.equal(state.controls.find(control => control.kind === kind)?.enabled, true);
    await f.reply({ kind, revision: state.revision });
    assert.deepEqual(f.presses, [kind]);
    f.dispose();
  }
});

test('the installed Cordis runtime activates the client and publishes running sessions', {
  skip: !process.versions.electron || !process.env.DSH_INSTALL_DIR ? 'requires the installed Desktop Electron in Node mode' : false,
  timeout: 3000,
}, async t => {
  const requireFromDSH = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'));
  const { Context } = requireFromDSH('@deepseek-ai/cordis');
  const root = new Context();
  t.after(() => root.fiber.dispose());
  const f = fixture({ root });
  await f.ready;
  assert.deepEqual(f.captured[0]?.state.tasks.map(task => task.id), ['a', 'b']);
  await f.reply({ kind: 'task', revision: f.captured[0].state.revision, id: 'b' });
  assert.deepEqual(f.presses, ['b']);
});

async function choices(f) {
  await f.reply(null);
  f.step();
  return f.captured[1].state;
}

test('touch-only model selection uses the available directory, not the composer popup', async () => {
  const f = fixture({ withChoices: true });
  const state = await choices(f);
  assert.deepEqual(state.controls[0].choices.map(({ id, selected }) => [id, selected]), [['m0', true], ['m1', false]]);
  await f.reply({ kind: 'model', id: 'm1', revision: state.revision });
  assert.deepEqual(f.presses, ['p/two']);
  f.dispose();
});

test('permissions use only the anchored menu and preserve screen-only choices', async () => {
  for (const [id, screen, wrongMenu, expected] of [
    ['workspace-write', false, false, ['permission', 'workspace-write']],
    ['workspace-write', true, false, ['permission']],
    ['danger-full-access', true, false, ['permission', 'danger-full-access']],
    ['custom', false, false, ['permission']],
    ['workspace-write', false, true, ['permission']],
  ]) {
    const f = fixture({ withChoices: true, wrongMenu });
    const state = await choices(f);
    await f.reply({ kind: 'permission', id, screen, revision: state.revision });
    assert.deepEqual(f.presses, expected);
    f.dispose();
  }
});

test('task stats use the session total including cached tokens without changing gesture identity', async () => {
  const f = fixture();
  const before = f.captured[0].state;
  await f.reply(null);
  f.stats({ turnOutline: [{}, {}, {}], tokenUsage: { uncachedInputTokens: 6, cacheReadTokens: 2, cacheWriteTokens: 1, outputTokens: 7 } });
  f.step();
  const after = f.captured[1].state;
  assert.equal(after.revision, before.revision);
  assert.deepEqual(after.tasks[0].stats, { startedAt: null, turns: 3, tokens: 16 });
  f.dispose();
});

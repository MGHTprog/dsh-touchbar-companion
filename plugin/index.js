import { chmod, lstat, mkdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const name = 'dsh-touchbar-companion-bridge';
export const inject = ['webServer', 'agents', 'sessions', 'permissionPresets'];
export const routePath = '/__dsh_touchbar_companion/v1';
const MAX_FRAME = 64 * 1024;
const LEASE_MS = 1250;
const kinds = new Set(['model', 'send', 'stop', 'permission']);
const uuid = value => typeof value === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/u.test(value);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const short = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value);
const metric = value => value === null || (Number.isSafeInteger(value) && value >= 0);
const choiceKinds = new Set(['model', 'permission']);

function snapshot(value) {
  if (!record(value) || !uuid(value.revision) || !['en', 'zh'].includes(value.locale)
      || !Array.isArray(value.tasks) || value.tasks.length > 100 || !Array.isArray(value.controls) || value.controls.length !== 3
      || value.controls[0]?.kind !== 'model' || !['send', 'stop'].includes(value.controls[1]?.kind)
      || value.controls[2]?.kind !== 'permission') return;
  const seenIds = new Set();
  const seenKinds = new Set();
  const tasks = [];
  const controls = [];
  for (const task of value.tasks) {
    if (!record(task) || !short(task.id, 128) || seenIds.has(task.id) || !short(task.label, 60) || typeof task.selected !== 'boolean') return;
    seenIds.add(task.id);
    const row = { id: task.id, label: task.label, selected: task.selected };
    if (task.stats !== undefined) {
      const { stats } = task;
      if (!record(stats) || !metric(stats.startedAt) || !metric(stats.turns) || !metric(stats.tokens)) return;
      row.stats = { startedAt: stats.startedAt, turns: stats.turns, tokens: stats.tokens };
    }
    tasks.push(row);
  }
  for (const control of value.controls) {
    if (!record(control) || !kinds.has(control.kind) || seenKinds.has(control.kind) || !short(control.label, 30) || typeof control.enabled !== 'boolean') return;
    seenKinds.add(control.kind);
    const row = { kind: control.kind, label: control.label, enabled: control.enabled };
    if (control.choices !== undefined) {
      if (!choiceKinds.has(control.kind) || !Array.isArray(control.choices) || control.choices.length > 64) return;
      const ids = new Set();
      row.choices = [];
      for (const choice of control.choices) {
        if (!record(choice) || !short(choice.id, 128) || ids.has(choice.id) || !short(choice.label, 70)
            || typeof choice.selected !== 'boolean' || typeof choice.confirm !== 'boolean') return;
        ids.add(choice.id);
        row.choices.push({ id: choice.id, label: choice.label, selected: choice.selected, confirm: choice.confirm });
      }
      if (row.choices.filter(choice => choice.selected).length > 1) return;
    }
    controls.push(row);
  }
  if (tasks.filter(task => task.selected).length > 1 || (seenKinds.has('send') && seenKinds.has('stop'))) return;
  return { revision: value.revision, locale: value.locale, tasks, controls };
}

const actionStateKey = ({ locale, tasks, controls }) => JSON.stringify({
  locale, tasks: tasks.map(({ id, label, selected }) => ({ id, label, selected })),
  controls: controls.map(({ choices, ...control }) => choices === undefined ? control : {
    ...control, choices: choices.map(({ confirm, ...choice }) => choice),
  }),
});

/** Only verified, non-expanding switches may finish without using the screen. */
export function permissionNeedsScreen(presets, sessions, id, name) {
  if (name !== 'read-only' && name !== 'workspace-write') return true;
  const session = sessions.get(id);
  if (!session) return true;
  const current = presets.current(session);
  if (current === 'custom' || current === 'auto') return true;
  const from = presets.resolve(current);
  const to = presets.resolve(name);
  const rank = ['read-only', 'workspace-write', 'danger-full-access'];
  const access = rank.indexOf(from.sandbox);
  return access < 0 || to.sandbox !== name || to.approval !== 'ask' || rank.indexOf(to.sandbox) > access;
}

/** Resolve the existing agent boundary to one log timestamp, once per live turn. */
export function createTimingReader(agents) {
  const cache = new WeakMap();
  let pending = 0;
  return id => {
    const agent = agents.get(id);
    if (agent?.status !== 'running') return null;
    const session = agent.session;
    let seq;
    try { seq = agents.turnBoundaryOf(session).openTurnStartSeq; }
    catch { return null; } // The session may have released its projection during teardown.
    if (!Number.isSafeInteger(seq) || seq < 0) return null;
    const previous = cache.get(session);
    if (previous?.seq === seq) return previous.startedAt;
    if (pending >= 8) return null;
    const record = { seq, startedAt: null };
    cache.set(session, record);
    pending++;
    void Promise.resolve().then(() => session.readEvents(seq, seq + 1)).then(([event]) => {
      if (event?.type === 'turn/start' && event.seq === seq && metric(event.time)) record.startedAt = event.time;
    }).catch(() => {
      // Unreadable timestamps remain unavailable until the next turn.
    }).finally(() => { pending--; });
    return null;
  };
}

export function createRelay(clock = () => performance.now(), startedAt, needsScreen) {
  let page = null;
  let state = null;
  let last = 0;
  let tap = null;
  let consumed = null;
  let selectedSession = null;

  const checkScreen = (id, name) => {
    if (!needsScreen || id === null) return true;
    try { return needsScreen(id, name); }
    catch { return true; } // Unresolved policy always stays on the DSH screen.
  };

  function expire() {
    if (page !== null && clock() - last > LEASE_MS) clear();
  }

  function clear() {
    page = state = tap = consumed = null;
    selectedSession = null;
    last = 0;
  }

  return {
    clear,
    update(input) {
      if (!record(input) || !uuid(input.page)) return null;
      const next = input.state === null ? null : snapshot(input.state);
      if (next === undefined) return null;
      expire();
      if (next === null) {
        if (page === input.page) clear();
        return { tap: null };
      }
      if (page !== null && page !== input.page) return { tap: null, active: false };
      const nextSelected = short(input.session, 128) ? input.session : null;
      if (startedAt) for (const task of next.tasks) {
        if (task.stats) task.stats.startedAt = startedAt(task.id);
      }
      page = input.page;
      last = clock();
      if (state?.revision !== next.revision) tap = consumed = null;
      else if (selectedSession !== nextSelected || actionStateKey(state) !== actionStateKey(next)) { clear(); return null; }
      selectedSession = nextSelected;
      if (needsScreen) for (const choice of next.controls[2].choices ?? []) {
        choice.confirm = checkScreen(selectedSession, choice.id);
      }
      state = next;
      const action = tap;
      tap = null;
      if (action?.kind === 'permission' && action.id !== undefined) {
        action.screen = action.screen || checkScreen(selectedSession, action.id);
      }
      return { tap: action, active: true };
    },
    request(input) {
      expire();
      if (input?.op === 'state') return { state };
      if (input?.op !== 'tap' || !state || consumed !== null || input.revision !== state.revision) return { ok: false };
      if (input.kind === 'task' && state.tasks.some(task => task.id === input.id && !task.selected)) {
        tap = { revision: state.revision, kind: 'task', id: input.id };
      } else if (choiceKinds.has(input.kind) && state.controls.some(control => control.kind === input.kind && control.enabled
          && control.choices?.some(choice => choice.id === input.id && !choice.selected))) {
        tap = { revision: state.revision, kind: input.kind, id: input.id };
        if (input.kind === 'permission') tap.screen = checkScreen(selectedSession, input.id);
      } else if (input.id === undefined && state.controls.some(control => control.kind === input.kind && control.enabled)) {
        tap = { revision: state.revision, kind: input.kind };
      } else return { ok: false };
      consumed = state.revision;
      return { ok: true };
    },
  };
}

function reply(res, status, body = null) {
  if (res.destroyed) return;
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(body));
}

function registerRoute(ctx, relay, enabled) {
  return ctx.webServer.register({
    kind: 'exact', path: routePath, auth: 'required',
    handler(req, res, peer) {
      // Desktop main inserts its own credentials and removes Origin before forwarding.
      if (!enabled() || !peer || peer.principal.kind !== 'owner' || req.headers.origin !== undefined
          || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
          || req.method !== 'POST' || req.headers['x-dsh-touchbar-client'] !== '1'
          || req.headers['content-type'] !== 'application/json') {
        reply(res, 403);
        req.resume();
        return;
      }
      let size = 0;
      const chunks = [];
      const timeout = setTimeout(() => req.destroy(), 1700);
      req.once('close', () => clearTimeout(timeout));
      req.on('error', () => {});
      req.on('data', chunk => {
        size += chunk.length;
        if (size > MAX_FRAME) { req.destroy(); return; }
        chunks.push(chunk);
      });
      req.once('end', () => {
        if (!enabled()) { reply(res, 503); return; }
        let input;
        try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { reply(res, 400); return; }
        const output = relay.update(input);
        reply(res, output === null ? 400 : 200, output);
      });
    },
  });
}

export function socketPath() {
  return join(tmpdir(), `dsh-touchbar-bridge-${process.getuid()}`, 'bridge.sock');
}

/** One bounded newline-delimited request/response per authenticated filesystem peer. */
export async function listenLocal(path, relay) {
  const uid = process.getuid();
  const directory = join(path, '..');
  try { await mkdir(directory, { mode: 0o700 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const info = await lstat(directory);
  if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o777) !== 0o700) throw new Error('Unsafe Touch Bar socket directory');
  const connections = new Set();
  let available = false;
  const server = createServer(socket => {
    socket.on('error', () => {});
    if (!available || connections.size >= 16) { socket.destroy(); return; }
    connections.add(socket);
    const timeout = setTimeout(() => socket.destroy(), 1500);
    socket.once('close', () => { clearTimeout(timeout); connections.delete(socket); });
    let bytes = Buffer.alloc(0);
    socket.on('data', chunk => {
      if (bytes.length + chunk.length > 1024) { socket.destroy(); return; }
      bytes = Buffer.concat([bytes, chunk]);
      const end = bytes.indexOf(10);
      if (end < 0) return;
      socket.removeAllListeners('data');
      let input;
      try { if (end === bytes.length - 1) input = JSON.parse(bytes.subarray(0, end).toString('utf8')); }
      catch { /* Invalid JSON is rejected below. */ }
      socket.end(`${JSON.stringify(relay.request(input))}\n`);
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, resolve);
  });
  try { await chmod(path, 0o600); }
  catch (error) { server.close(); throw error; }
  available = true;
  return async () => {
    available = false;
    for (const socket of connections) socket.destroy();
    await new Promise(resolve => server.close(resolve));
  };
}

export function apply(ctx) {
  // Packaged Desktop launches its Host as an Electron Node-mode child with IPC.
  // DSH_PROFILE is a shell-tool variable, not established by Desktop Host boot.
  if (process.platform !== 'darwin' || !process.versions.electron || !process.connected
      || !process.argv[1]?.endsWith('/@deepseek-ai/dsh-desktop-host/lib/index.js')) return;
  ctx.effect(() => {
    const relay = createRelay(undefined, createTimingReader(ctx.agents),
      (id, name) => permissionNeedsScreen(ctx.permissionPresets, ctx.sessions, id, name));
    let enabled = true;
    const unregister = registerRoute(ctx, relay, () => enabled);
    const remove = () => {
      if (!enabled) return;
      enabled = false;
      relay.clear();
      unregister();
    };
    const ready = listenLocal(socketPath(), relay).catch(error => {
      console.warn(`[${name}] Socket unavailable (${error.code ?? 'unsafe path'}); bridge disabled`);
      remove();
    });
    return async () => {
      remove();
      const close = await ready;
      await close?.();
    };
  }, name);
}

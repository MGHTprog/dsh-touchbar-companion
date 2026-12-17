// Test-only local socket; nothing is installed or sent to DSH.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRelay, listenLocal } from '../plugin/index.js';

const tmp = await mkdtemp('/tmp/dsh-tb-fixture-');
const relay = createRelay();
const close = await listenLocal(join(tmp, `dsh-touchbar-bridge-${process.getuid()}`, 'bridge.sock'), relay);
const page = randomUUID();
const choices = options => options.map((label, index) => ({ id: String(index), label, selected: index === 0, confirm: index === 2 }));
const controls = [
  { kind: 'model', label: '模型', enabled: true, choices: choices(['DeepSeek · V4 Pro', 'DeepSeek · V4 Flash']) },
  { kind: 'stop', label: '停止', enabled: true },
  { kind: 'permission', label: '权限', enabled: true, choices: choices(['工作区内修改', '仅可查看', '完全权限']) },
];
const startedAt = Date.now() - 81_000;
let state = {
  revision: randomUUID(), locale: 'zh', controls,
  tasks: ['模拟任务 A', '模拟任务 B', '可横向滑动的模拟任务 C', '模拟任务 D'].map((label, index) => ({
    id: `${index}`, label, selected: index === 0, stats: { startedAt: startedAt + index * 1000, turns: index + 6, tokens: 32000 - index * 5000 },
  })),
};
function push() {
  const { tap } = relay.update({ page, state });
  if (tap?.kind === 'task') {
    console.log(`Native tap received on demo task ${tap.id}`);
    state = { ...state, revision: randomUUID(), tasks: state.tasks.map(task => ({ ...task, selected: task.id === tap.id })) };
    relay.update({ page, state });
  } else if (tap) {
    console.log(`Native tap received on demo ${tap.kind}${tap.id === undefined ? '' : ` ${tap.id}`}`);
    state = { ...state, revision: randomUUID(), controls: state.controls.map(control => control.kind === tap.kind && control.choices
      ? { ...control, choices: control.choices.map(choice => ({ ...choice, selected: choice.id === tap.id })) } : control) };
    relay.update({ page, state });
  }
}
push();
const publish = setInterval(push, 200);
const app = fileURLToPath(new URL('../build/DSH Touch Bar.app/Contents/MacOS/DSHTouchBar', import.meta.url));
const child = spawn(app, [], { env: { ...process.env, TMPDIR: tmp }, stdio: 'inherit' });
const stop = () => child.kill();
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
const timeout = setTimeout(stop, 60_000);
console.log('Fixture active for 60 seconds. All controls are test-only and never contact DSH.');
try {
  await new Promise((resolve, reject) => { child.once('exit', resolve); child.once('error', reject); });
} finally {
  clearInterval(publish);
  clearTimeout(timeout);
  await close();
  await rm(tmp, { recursive: true, force: true });
}

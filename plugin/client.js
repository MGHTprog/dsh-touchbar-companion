(() => {
  const route = '/__dsh_touchbar_companion/v1';
  const copy = {
    en: { untitled: 'Session', model: 'Model', stop: 'Stop', send: 'Send', permission: 'Permissions' },
    zh: { untitled: '会话', model: '模型', stop: '停止', send: '发送', permission: '权限' },
  };
  const main = '[data-conversation-content][data-conversation-variant="main"]';
  const modal = '[aria-modal="true"], dialog:modal';
  const sentinel = { model: '@@DSH_MODEL@@', effort: '1A2B3C4D', name: '%%DSH_PERMISSION%%' };
  const escapeRE = value => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const riskPresets = new Set(['danger-full-access', 'auto']);
  const directPresets = new Set(['read-only', 'workspace-write']);
  const standardPresets = {
    'read-only': ['preset.readOnly', 'Read Only'], 'workspace-write': ['preset.workspaceWrite', 'Workspace Write'],
    'danger-full-access': ['preset.fullAccess', 'Full access'],
  };

  function usable(node) {
    return !node.closest('[hidden], [inert], [aria-hidden="true"]')
      && node.getClientRects().length > 0 && getComputedStyle(node).visibility === 'visible';
  }

  function unique(nodes) { return nodes.length === 1 ? nodes[0] : undefined; }

  function translatedTemplate(translator, key, params) {
    const text = translator(key, params);
    const fields = Object.values(params);
    if (typeof text !== 'string' || !fields.every(field => text.includes(field))) return () => false;
    let source = escapeRE(text);
    for (const field of fields) source = source.replaceAll(escapeRE(field), '.+');
    const pattern = new RegExp(`^${source}$`, 'u');
    return label => pattern.test(label);
  }

  function findControls(sessionId, t) {
    if (sessionId === null) return {};
    const view = unique([...document.querySelectorAll(main)].filter(node => node.dataset.conversationSession === sessionId && usable(node)));
    if (!view) return {};
    const card = unique([...view.querySelectorAll('[data-composer-seat] [data-composer-card]')]
      .filter(node => node.closest('[data-conversation-content]') === view && usable(node)));
    if (!card) return {};
    const buttons = [...card.querySelectorAll('button[aria-label]')].filter(button => usable(button)
      && !button.matches(':disabled, [aria-busy="true"], [aria-disabled="true"]'));
    const label = button => button.getAttribute('aria-label');
    const send = new Set(['input.send', 'input.send.queue', 'input.send.steer'].map(key => t.conversation(key)));
    const model = translatedTemplate(t.model, 'trigger.aria', { model: sentinel.model });
    const effort = translatedTemplate(t.model, 'trigger.ariaEffort', { model: sentinel.model, effort: sentinel.effort });
    const permission = translatedTemplate(t.permission, 'mode', { name: sentinel.name });
    return {
      model: unique(buttons.filter(button => button.getAttribute('aria-haspopup') === 'menu'
        && (label(button) === t.model('trigger.selectAria') || model(label(button)) || effort(label(button))))),
      permission: unique(buttons.filter(button => permission(label(button)))),
      stop: unique(buttons.filter(button => label(button) === t.conversation('input.stop'))),
      send: unique(buttons.filter(button => send.has(label(button)))),
    };
  }

  function title(value, fallback) {
    const text = typeof value === 'string' ? value.replace(/[\s\u0000-\u001f\u007f]+/gu, ' ').trim() : '';
    if (!text) return fallback;
    return text.length > 44 ? `${text.slice(0, 44).replace(/[\ud800-\udbff]$/u, '')}…` : text;
  }

  function permissionRows(options, t) {
    return options.map(({ value, name }) => {
      const builtin = Object.hasOwn(standardPresets, value) ? standardPresets[value] : null;
      const label = value === 'auto' ? t('auto.label') : builtin && (name === value || name === builtin[1]) ? t(builtin[0])
        : /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name) ? name.split('-').map(word => word[0].toUpperCase() + word.slice(1)).join(' ') : name;
      return { value, label, menuLabel: value === 'auto' ? `${label} ${t('auto.badge')}` : label };
    });
  }

  function permissionMenu(button) {
    const anchor = button.parentElement?.style.getPropertyValue('anchor-name');
    if (!anchor) return;
    return unique([...document.querySelectorAll('[role="menu"][data-anchor-side]')]
      .filter(node => usable(node) && node.style.getPropertyValue('position-anchor') === anchor));
  }

  const metric = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

  function taskStats(values) {
    const usage = values?.tokenUsage;
    const buckets = usage && [usage.uncachedInputTokens, usage.cacheReadTokens, usage.cacheWriteTokens, usage.outputTokens];
    return {
      startedAt: null,
      turns: Array.isArray(values?.turnOutline) ? values.turnOutline.length : metric(values?.sessionStats?.turns),
      tokens: buckets?.every(value => metric(value) !== null) ? metric(buckets.reduce((a, b) => a + b, 0)) : null,
    };
  }

  function install(ctx) {
    const catalog = ctx.sessions.list;
    const status = ctx['uiSession.sessionStatus'];
    const t = {
      conversation: ctx.locale.bind('conversation'), model: ctx.locale.bind('model'), permission: ctx.locale.bind('permission.access'),
    };
    const page = crypto.randomUUID();
    let disposed = false;
    let timer = null;
    let request = null;
    let published = null;
    let needsRelease = false;
    let permissions = null;
    let permissionRequest = null;
    let permissionRetryAt = 0;
    let permissionEpoch = 0;
    let choosing = false;

    function loadPermissions() {
      if (permissions !== null || permissionRequest !== null || performance.now() < permissionRetryAt) return;
      const epoch = permissionEpoch;
      const pending = Promise.resolve().then(() => ctx.remote.permissionPresets.catalog()).then(result => {
        if (disposed || epoch !== permissionEpoch) return;
        if (result.ok) permissions = result.value.options;
        else permissionRetryAt = performance.now() + 5000;
      }).catch(() => {
        if (epoch === permissionEpoch) permissionRetryAt = performance.now() + 5000;
      }).finally(() => {
        if (permissionRequest === pending) permissionRequest = null;
      });
      permissionRequest = pending;
    }

    function eligible() {
      return !disposed && document.visibilityState === 'visible' && document.hasFocus()
        && document.documentElement?.dataset.platform === 'darwin'
        && ![...document.querySelectorAll(modal)].some(usable);
    }

    function selectedSession(rows) {
      const selected = Object.values(rows.byId).filter(row => (row.retainedBy.mainView ?? 0) > 0);
      return selected.length > 1 ? undefined : selected[0]?.id ?? null;
    }

    function refresh() {
      if (!eligible()) { published = null; return null; }
      const rows = catalog.getSnapshot();
      if (rows.phase !== 'ready') { published = null; return null; }
      const running = status.getSnapshot();
      const selected = selectedSession(rows);
      if (selected === undefined) { published = null; return null; }
      const locale = /^zh\b/iu.test(document.documentElement.lang) ? 'zh' : 'en';
      const labels = copy[locale];
      const buttons = findControls(selected, t);
      const primary = buttons.stop !== undefined ? 'stop' : buttons.send !== undefined ? 'send'
        : selected !== null && running.get(selected)?.running === true ? 'stop' : 'send';
      const tasks = rows.ids.filter(id => running.get(id)?.running === true).slice(0, 100).map(id => ({
        id, label: title(rows.byId[id]?.displayTitle, labels.untitled), selected: id === selected,
        stats: taskStats(rows.projectionsBySession?.[id]?.values),
      }));
      const modelTargets = [];
      let directory;
      if (buttons.model && selected !== null && ctx.sessions.binding(selected) !== undefined) {
        directory = ctx.modelDirectories.directoryFor(selected);
        const model = directory.store.getSnapshot();
        if (model.status === 'idle') void directory.load().catch(() => {});
        if (model.pending === null) {
          for (const group of model.groups) {
            for (const item of group.models) {
              if (modelTargets.length === 64) break;
              modelTargets.push({ selection: { provider: group.id, model: item.id },
                label: title(`${title(group.name, group.id).slice(0, 12)} · ${item.name}`, labels.model),
                selected: model.current?.provider === group.id && model.current?.model === item.id });
            }
          }
        }
      }
      if (buttons.permission && selected !== null) loadPermissions();
      const permissionTargets = buttons.permission && permissions !== null ? permissionRows(permissions, t.permission) : [];
      const currentPreset = selected === null ? null : ctx.sessions.binding(selected)?.session.projections.faceOf('permissions').getSnapshot()?.currentValue;
      const controls = ['model', primary, 'permission'].map(kind => ({ kind, label: labels[kind], enabled: buttons[kind] !== undefined }));
      controls[0].choices = modelTargets.map((row, index) => ({
        id: `m${index}`, label: row.label, selected: row.selected, confirm: false,
      }));
      controls[2].choices = [];
      if (permissionTargets.length <= 64 && currentPreset !== undefined) {
        controls[2].choices = permissionTargets.map(row => ({
          id: row.value, label: title(row.label, labels.permission), selected: row.value === currentPreset, confirm: true,
        }));
      }
      const key = JSON.stringify({ selected, locale, currentPreset, tasks: tasks.map(({ stats, ...row }) => row), controls,
        models: modelTargets.map(row => row.selection), permissions: permissionTargets });
      if (published?.key !== key || directory !== published.directory || controls.some(({ kind }) => buttons[kind] !== published.buttons[kind])) {
        published = { key, selected, buttons, directory, modelTargets, permissionTargets, currentPreset,
          state: { revision: crypto.randomUUID(), locale, tasks, controls } };
      } else {
        published.state = { ...published.state, tasks };
      }
      return published;
    }

    async function choosePermission(current, index, screen) {
      const row = current.permissionTargets[index];
      const button = current.buttons.permission;
      const epoch = permissionEpoch;
      if (!permissionMenu(button)) button.click();
      // The original menu positions its portal after the click. Never select a
      // similarly named entry from another menu, a changed catalog, or a new view.
      if (!riskPresets.has(row.value) && (screen !== false || !directPresets.has(row.value))) return;
      const labels = current.permissionTargets.map(option => option.menuLabel);
      if (new Set(labels).size !== labels.length) return;
      for (let attempt = 0; attempt < 8; attempt++) {
        if (!eligible() || epoch !== permissionEpoch || selectedSession(catalog.getSnapshot()) !== current.selected
            || findControls(current.selected, t).permission !== button
            || ctx.sessions.binding(current.selected)?.session.projections.faceOf('permissions').getSnapshot()?.currentValue !== current.currentPreset) return;
        const menu = permissionMenu(button);
        if (menu) {
          const rows = [...menu.querySelectorAll('button[role="menuitem"]')];
          const names = rows.map(item => item.querySelector('[aria-label]')?.getAttribute('aria-label') ?? item.textContent.trim());
          if (names.length === labels.length && names.every((name, i) => name === labels[i])
              && usable(rows[index]) && !rows[index].matches(':disabled, [aria-disabled="true"]')) rows[index].click();
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 35));
      }
    }

    function accept(tap) {
      if (!tap || typeof tap !== 'object' || choosing) return;
      const current = refresh();
      if (!current || current.state.revision !== tap.revision) return;
      if (tap.kind === 'task' && current.state.tasks.some(task => task.id === tap.id && !task.selected)) {
        published = null;
        ctx.uiWorkspace.openSession(tap.id);
      } else if (tap.id !== undefined && ['model', 'permission'].includes(tap.kind)) {
        const control = current.state.controls.find(row => row.kind === tap.kind && row.enabled);
        const index = control?.choices?.findIndex(choice => choice.id === tap.id && !choice.selected) ?? -1;
        if (index < 0) return;
        choosing = true;
        published = null;
        const action = Promise.resolve().then(() => {
          const fresh = refresh();
          if (!fresh || fresh.key !== current.key || fresh.directory !== current.directory || fresh.buttons[tap.kind] !== current.buttons[tap.kind]) return;
          return tap.kind === 'model' ? current.directory.select(current.modelTargets[index].selection) : choosePermission(current, index, tap.screen);
        });
        void action.catch(() => {}).finally(() => { choosing = false; published = null; });
      } else if (tap.id === undefined && current.state.controls.some(control => control.kind === tap.kind && control.enabled)) {
        published = null;
        current.buttons[tap.kind].click();
      }
    }

    function post(state, signal, session = null) {
      return fetch(route, {
        method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal,
        headers: { 'Content-Type': 'application/json', 'X-DSH-Touchbar-Client': '1' },
        body: JSON.stringify({ page, state, session }),
      });
    }

    async function poll() {
      timer = null;
      if (disposed) return;
      const current = refresh();
      if (current !== null || needsRelease) {
        request = new AbortController();
        const abort = setTimeout(() => request?.abort(), 850);
        if (current !== null) needsRelease = true;
        try {
          const response = await post(current?.state ?? null, request.signal, current?.selected ?? null);
          if (!response.ok) throw new Error(`Bridge HTTP ${response.status}`);
          const result = await response.json();
          if (current === null) needsRelease = false;
          if (result.active === true) accept(result.tap);
        } catch {
          // Never replay a gesture if disconnection makes its outcome unknown.
          published = null;
        } finally {
          clearTimeout(abort);
          request = null;
        }
      }
      if (!disposed) timer = setTimeout(poll, current === null ? 350 : 200);
    }

    const invalidate = () => { published = null; };
    document.addEventListener('visibilitychange', invalidate);
    window.addEventListener('blur', invalidate);
    const resetPermissions = () => {
      permissionEpoch++;
      permissions = permissionRequest = null;
      permissionRetryAt = 0;
      invalidate();
    };
    const reset = ctx.on('connection/reset', resetPermissions);
    const catalogChanged = ctx.remote.$on('permission-presets/catalog-changed', resetPermissions);
    void poll();
    return () => {
      disposed = true;
      clearTimeout(timer);
      request?.abort();
      document.removeEventListener('visibilitychange', invalidate);
      window.removeEventListener('blur', invalidate);
      reset();
      catalogChanged();
      // Lease expiration also invalidates the state if Desktop is already gone.
      if (needsRelease) void post(null, AbortSignal.timeout(500)).catch(() => {});
    };
  }

  window.__ModuleLoader__.load({
    id: 'dsh-touchbar-companion-bridge',
    factory() {
      return {
        inject: ['sessions', 'locale', 'uiSession.sessionStatus', 'uiWorkspace', 'modelDirectories', 'remote', 'remote.permissionPresets'],
        apply(ctx) {
          if (window.self === window.top && location.protocol === 'dsh-app:' && location.hostname === 'app'
            && window.dshDesktop?.protocolVersion === 1) {
            ctx.effect(() => install(ctx), 'dsh-touchbar-companion: desktop bridge');
          }
        },
      };
    },
  });
})();

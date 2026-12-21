# Touch Bar companion bridge

Install this as an optional bundle in the unmodified macOS DeepSeek Harness Desktop profile, alongside the separate companion app. The manifest retains support for the previous `0.2.3-alpha.4` Intel build and admits `^0.3.0-rc.3`; the new compatibility target is Desktop `0.3.0-rc.3`. The bundle does not need native Touch Bar source modifications, a custom Electron preload, Accessibility privileges for the host page, or access to Desktop credentials. The Unix socket and protocol v1 have not changed, so the existing companion app v0.2.1 does not need rebuilding for this bridge update.

The companion shows short labels for running sessions, current turn elapsed time, cumulative session turns and reported input plus output tokens, including cache reads and writes. It can open a running session, click the current composer Send or Stop button, select an available model, or choose a permission preset. Only verified non-expanding standard permission switches finish directly; other choices use the product's on-screen menu or original risk dialog. A hidden, backgrounded, ambiguous, or modal-blocked page does not accept gestures. A stale, disabled, repeated, or mismatched gesture is rejected; a positive socket response means queued, not that an action executed. The companion cannot approve tool calls.

The Desktop Client publishes a bounded, short-lived snapshot to its own authenticated origin. The native app talks to the plugin over a Unix-domain socket in the system user temporary directory, in `dsh-touchbar-bridge-<uid>/bridge.sock` (owner-only directory and socket). Only processes trusted to run as your macOS user should access that socket. The bridge does not publish messages, credentials, attachment data, or drafts. Keep the bridge and companion disabled when not in use. If a crash leaves a stale socket, quit Desktop first and remove only this bundle's `bridge.sock` from the owner-only directory before relaunching; a second live Host cannot take over the socket.

### Local protocol v1

Each connection sends one UTF-8 JSON record terminated by a newline; it receives one newline-terminated JSON response and is closed.

- `{"op":"state"}` → `{"state":null}` or a state object with `revision`, `locale`, `tasks` (`id`, `label`, `selected`, optional `stats`) and `controls` (`kind`, `label`, `enabled`, optional model/permission `choices`). `stats` holds `startedAt` (epoch milliseconds), `turns` and `tokens`; unknown values are `null`. Metric-only updates do not invalidate a gesture revision.
- `{"op":"tap","revision":"…","kind":"task","id":"…"}` or `{…,"kind":"send"}` (also `stop`, `model`, `permission`) → `{"ok":true}` or `{"ok":false}`. Supply the published choice `id` for a direct model or permission selection.
- Do not retry a tap after an ambiguous response. Use only the newest revision visible to the user.

## License

The original bridge code and assets in this version are licensed under [MIT + NO CLAUDE (MITNC-1.0)](LICENSE). This does not change the terms of previous releases or of DeepSeek Harness.

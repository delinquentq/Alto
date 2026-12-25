## Frame Protocol

Once an app document is running inside a host or shell frame, it communicates with its parent over `window.parent.postMessage` using `alto:*` messages. This layer is browser-agnostic and independent of how the app bundle was loaded or isolated; see [Web Sandbox](#/reference/web-sandbox) for the browser-side origin, Service Worker, and boot mechanics.

### Session & lifecycle

The host keeps a freshly loaded frame hidden until it paints and releases any startup holds.

| Message | Direction | Payload | Description |
|---|---|---|---|
| `alto:hello` | `app → parent` | `{ type, id: string, preflight?: boolean, acks?: boolean }` | Identifies the frame to its parent and queries the runtime context. `acks: true` signals that the app acknowledges deleted local files via `alto:removed-done`. (In web browsers, the sandbox may also send a `<head>` preflight; see [Injected agent](#/reference/injected-agent).) |
| `alto:hello:reply` | `parent → app` | `{ type, id: string, did: string, name?: string, version: string, build?: number, grain?: LiveFile, removed?: string[], markSpace?: number, embedded?: { app: { did, name }, role?: "viewer" }, selection?: EmbeddedSelection \| null, site?: true, dbat?: BrokerInfo, preflightSkipped?: true }` | Returns app identity, host environment (`site: true` for `@alto-os/host` embeds), active live file (`grain`), deleted local files (`removed`), shell chrome inset (`markSpace`), nested embed context, and optional DBAT broker. |
| `alto:painted` | `frame → parent` | `{ type }` | Posted once after `DOMContentLoaded` and first contentful paint. Parent reveals the frame once all holds are released (with a `1500 ms` fallback after `load`). |
| `alto:hold` | `app → parent` | `{ type, hold: string }` | Registers a named reveal hold (`alto.delayShow()`) before the frame is shown. Capped at `5000 ms` after `load`. |
| `alto:release` | `app → parent` | `{ type, hold: string }` | Releases a previously registered reveal hold. When the last hold clears and the page has painted, the parent reveals the frame. |
| `alto:restart` | `app → parent` | `{ type, id: string }` | Asks the parent to reload the frame at its current path (e.g., after a `clipboard` or `local-network` permission change updates `iframe.allow`). On success the frame unloads with no reply. |
| `alto:restart:reply` | `parent → app` | `{ type, id: string, error: "unavailable", message: string }` | Returned only when the parent cannot restart the frame (e.g., an embedded child page). |

### Navigation, history & input

| Message | Direction | Payload | Description |
|---|---|---|---|
| `alto:location` | `frame → parent` | `{ type, path: string, owned: boolean, state?: unknown, push?: boolean }` | Sent on load and on every `history.pushState`, `history.replaceState`, `popstate`, and `hashchange`. When `owned` is `true`, `pushState` is rewritten to `replaceState` so the shell owns browser history entries. |
| `alto:save-key` | `frame → parent` | `{ type }` | Sent when the person pressed ⌘S or Ctrl+S and the app did nothing with it (no `preventDefault`). Alto saves a draft; the browser's own Save dialog never opens. |
| `alto:assistant-key` | `frame → parent` | `{ type }` | Sent when the person pressed ⌘. or Ctrl+. and the app did nothing with it (no `preventDefault`). Alto opens or closes the panel of the person's assistant; with none picked, nothing happens. |
| `alto:pressed` | `frame → parent` | `{ type }` | Sent on each press in the app (a click, a tap, a key), with `includeUserActivation`. Alto trusts what the browser says of it, never the message. Alto's own script in the page sends it; an app has nothing to do. |
| `alto:own-history` | `parent → frame` | `{ type, own: boolean }` | Toggles shell-owned history mode inside the frame; triggers an immediate `alto:location` report. |
| `alto:use` | `parent → frame` | `{ type, id }` | Asks what the page holds that a newer build's page wouldn't have. The page's agent answers `alto:use:reply { id, idle, waiting?, owes, dropped?, text?, asks }`: `idle` is the ms since the person last touched it, `waiting` one word (`typing`, `drag`, `text`, `call`, `unsent`, `recording`, `playing`), `owes` whether it keeps text of theirs its host hasn't taken, `dropped` that all of it was in fields that went and was never seen sent, `text` that a field shows text not known to be saved, whatever `waiting` says, and `asks` whether the app listens (`alto.onRestart`). Alto moves a frame to an applied update once nothing waits. |
| `alto:may-restart` | `parent → frame` | `{ type, id }` | Sent only when `asks` was true, once nothing else waits, or when the person presses Update, whatever waits: runs the app's `alto.onRestart` listeners. The page answers `alto:may-restart:reply { id, saved? }`: `true` go ahead, `false` not now, absent when the app can't tell or threw. No answer in 10 s counts as absent; after Update Alto waits 3 s and goes on whatever the answer. |
| `alto:navigate` | `parent → frame` | `{ type, path: string, state?: unknown }` | Navigates the running app to a same-origin path (`/a?b#c`; rejects external URLs and reserved paths). Updates `history` and dispatches `popstate` (and `hashchange` if the hash changed). |
| `alto:pinch-in` | `parent → frame` | `{ type, x: number, y: number, deltaY: number, deltaMode?: number }` | Forwards a trackpad pinch gesture captured by the parent over the iframe as a synthetic `ctrlKey` `WheelEvent` at `(x, y)` inside the app. |
| `alto:open-external` | `app → parent` | `{ type, id: string, url: unknown }` | Requests opening an external `https:` URL off the parent's origin in a new top-level window. Handled synchronously in `sandbox-frame.ts` to preserve user activation. |
| `alto:open-external:reply` | `parent → app` | `{ type, id: string, error?: "needs-user-gesture" \| "rate-limited" \| "bad-request", message?: string }` | Confirms the link opened or reports refusal. |

### Console & telemetry

| Message | Direction | Payload | Description |
|---|---|---|---|
| `alto:log` | `frame → parent` | `{ type, level: "log" \| "info" \| "warn" \| "error" \| "debug", text: string, time: number, path: string }` | Forwards console output, uncaught errors, resource load failures, and unhandled rejections (clipped to 4000 chars). |
| `alto:error-report` | `frame / app → parent` | `{ type, report: { code: string, message: string, route: string } }` | Deduplicated runtime error reports (uncaught errors, rejections, `console.error`/`warn`, CSP violations, failed resources, nested embed load failures as `"embed-load-failed"`, plus manual `alto.reportError()`). Capped at 50 unique reports per page (`message` clipped to 300 chars). `@alto-os/host` forwards these to `forwardErrors` when configured. |
| `alto:perf-report` | `frame → parent` | `{ type, report: object }` | Web Vitals and slow-spot telemetry (`slow-spots.ts`), filed by Alto's shell under the frame's app. |

### Wire conventions & gating

Apps call host capabilities and Alto shell services using three patterns:

1. **Request / Reply (`ask`):** App posts `{ type, id, ...payload }` (optionally transferring `ArrayBuffer` or `MessagePort`). Parent responds with `{ type: "${type}:reply", id, ...result }` or `{ type: "${type}:reply", id, error: string, message?: string, ...details }`.
2. **One-way notification (`tell`):** App or parent posts `{ type, ...payload }` with no `id` and no reply.
3. **Streamed `MessagePort` channel (`shellPort`):** App creates a `MessageChannel`, posts `{ type }` with `[port2]`, and exchanges framed request/stream/abort messages over `port1`.

Gating rules enforced by the parent:

- **Manifest APIs (`alto.apis`):** Requests mapped in `API_OF` (files, install, sign-in, AI, microphone) fail immediately with `error: "not-declared"` if the app's signed manifest omits that API.
- **User activation:** `alto:open-external`, `alto:open-settings`, `alto:share-sheet`, `alto:sign-in`, and `alto:sign-in-redirect` require recent user activation inside the iframe (`error: "needs-user-gesture"`).
- **First press:** An app a link or an address brought runs at once, but until the person's first click or key press inside it, what makes a file, opens a dialog, shows another app, or calls its server when its build lists hosts (`alto.network`) waits without an answer. It then goes on by itself, so show a loading state rather than a timeout. Its file stays on the device then too, and moves to the person's files, with a new launch, once its tab is out of sight or they share it (`alto:share-file` answers `error: "moved"`). An app the person added waits for nothing. In Safari and Firefox, which don't say where a press was, Alto may ask the user whether to start the app instead.
- **People's ids:** The id an app sees for a person (`env.alto.caller().user`, `_info`, `/whoami`, its token's `sub`) is theirs in that app alone, as is an agent session's. Someone an app knew before Dec 23, 2026 keeps the id it knows. A file forked into another app brings only its owner's id along (one that app had named before then has two: this one in the copy, their own in the rest of the app); everyone else its data names stays unknown there for good, what they wrote included, so show an id you can't look up as "Someone". `name`, `image` and a file's `address` are missing until the person said yes to the app: they added it, joined or shared one of its files, or pressed in one shared with them.
- **Agents' programs:** On an agent's call, `env.alto.caller().client` is `{ name, unverified }`: the program it runs in, by the name that program gave itself ("Claude"). `unverified: true` means nobody checked the name; say so beside it. Show it to the file's owner and to the agent's own person (`caller().user`) alone, as Alto's Share sheet does. It is absent for a person's page, for Alto's own command line, and on a host from before it.
- **Read-only embeds:** Frames embedded with `role: "viewer"` (`alto.embedFile`) reject mutating requests with `error: "read-only"`.
- **Site embeds (`@alto-os/host`):** An embedding website answers `alto:hello`, `alto:ai`, `alto:permission`, `alto:open-settings`, `alto:voice`, `alto:log`, and `alto:error-report` (and forwards `alto:ai` / `alto:permission` upward when itself nested inside an app). Any other `alto:*` message carrying a `MessagePort` or `id` receives `error: "unavailable"` immediately so the app never waits out its timeout.

### Capabilities

Handled by both Alto's shell and `@alto-os/host`.

| Message | Pattern | Payload / Reply | Description |
|---|---|---|---|
| `alto:ai` | `app → parent` (`[port2]`) | Streamed `LanguageModelV4` call over `MessagePort` | Runs a language model call through the host's AI service, subject to permission and daily spend limits. Nested embeds forward the port to their parent. |
| `alto:voice` | `app → parent` (`[port2]`) | Event stream (`{ event, ... }`) over `MessagePort` | Requests speech transcription (`microphone` capability). `@alto-os/host` replies with `error` (`code: "unavailable"`) and `end`. |
| `alto:permission` / `alto:permission:reply` | `app ↔ parent` (`ask`) | `{ cap, request?: boolean }` → `{ state: "granted" \| "denied" \| "prompt" }` | Queries or prompts for a capability (`"ai"`, `"clipboard"`, `"microphone"`, `"local-network"`, or a connection provider such as `"github"` / `"atproto"`). |
| `alto:open-settings` / `alto:open-settings:reply` | `app ↔ parent` (`ask`) | `{}` → `{}` | Opens Alto's Settings dialog (requires user gesture; no-op reply on `@alto-os/host`). |

### Backend & live files

Handled by Alto's shell.

| Message | Pattern | Payload / Reply | Description |
|---|---|---|---|
| `alto:backend` / `alto:backend:reply` | `app ↔ shell` (`ask`, `[port2]`) | `{}` → `{}` (or `error: "no-cloud"`) | Establishes the authenticated backend RPC `MessagePort` (`serveBackend`) for LiveWorker and app-server calls. Pipelined so the first call does not wait for the reply. |
| `alto:access` | `shell → app` (`tell`) | `{ actor: string, role: Role \| null }` | Pushed by the shell whenever a backend response updates or revokes the user's role on a LiveWorker. |
| `alto:live-file` / `alto:live-file:reply` | `app ↔ shell` (`ask`, `[port2]`) | `{}` → `{ url: string }` (or `error: "not-live"`) | Attaches a `MessagePort` to the current collaborative live file (`serveLiveFile`). |
| `alto:share-file` | `app ↔ shell` (`ask`) | `{ data: unknown }` → `{ url: string, created: boolean }` | Creates or updates a shareable live file link. |
| `alto:share-sheet` | `app ↔ shell` (`ask`) | `{ actor?: string }` → `{}` | Opens the shell's Share sheet for a file (requires user gesture). |
| `alto:new-grain` | `app ↔ shell` (`ask`) | `{}` → `{ file: string, kind: "local" \| "cloud" }` | Makes a new file of this app, a blank draft or through the shell's New dialog, and returns its live file ID. |
| `alto:open-grain` | `app ↔ shell` (`ask`) | `{ file: string }` → `{}` | Switches to or opens another of this app's live files by ID. |
| `alto:move-file` | `app ↔ shell` (`ask`) | `{}` → `{ actor?: string }` | Compatibility query returning the file's `actor` after `alto:hello` migrated a local file to a host. |
| `alto:removed-done` | `app → shell` (`tell`) | `{ ids: string[] }` | Acknowledges that the app deleted local data for the removed file IDs reported in `alto:hello`. |

### Files & storage

Handled by Alto's shell.

| Message | Pattern | Payload / Reply | Description |
|---|---|---|---|
| `alto:files-list` | `app ↔ shell` (`ask`) | `{ folder?: string }` → `{ files: AppFile[] }` | Lists this app's own reachable files (optionally within a folder). |
| `alto:files-recent` | `app ↔ shell` (`ask`) | `{ limit?: number }` → `{ files: AppFile[] }` | Returns this app's recently opened files. |
| `alto:files-open` | `app ↔ shell` (`ask`) | `{ multiple?: boolean, kind?: string }` → `{ ids: string[], workspace?: string }` | Opens the shell's file picker for this app. |
| `alto:files-new` | `app ↔ shell` (`ask`) | `{ kind?: string }` → `{ actor: string }` | Opens the shell's New file dialog and returns the new LiveWorker actor ID. |
| `alto:files-open-address` | `app ↔ shell` (`ask`) | `{ address: string }` → `{}` | Opens one of this app's own files by address. |
| `alto:files-all` | `app ↔ shell` (`ask`) | `{}` → `FileIndex` | Privileged (Files app only): lists indexed files and folders across all apps and hosts. |
| `alto:files-open-in` | `app ↔ shell` (`ask`) | `{ key: string }` → `{}` | Privileged (Files app only): opens an indexed file in its owning app. |
| `alto:files-do` | `app ↔ shell` (`ask`) | `{ op, key?, host?, folder?, name?, parent?, id?, from?, into?, files? }` → op-specific result | Performs file/folder operations (`rename`, `move`, `delete`, `share` for own files; plus `fork`, `trash`, `restore`, `new`, `empty`, `mkdir`, `folder`, `rmdir` for the Files app). |
| `alto:files-close-open-web` | `app ↔ shell` (`ask`) | `{ key: string }` → `{}` | Privileged (Files app only): closes a file's open-web access. |
| `alto:open-web` | `app ↔ shell` (`ask`) | `{}` → `{ url?: string, ... }` | Prompts the user to open the current cloud file to the open web. |
| `alto:storage` | `app ↔ shell` (`ask`) | `{ bytes: number }` → `{ ... }` | Prompts the file's owner to grant additional blob storage quota on its host. |

### Connections, sign-in & DBAT

Handled by Alto's shell.

| Message | Pattern | Payload / Reply | Description |
|---|---|---|---|
| `alto:connections` | `app ↔ shell` (`ask`) | `{ op: "list" \| "add" \| "remove" \| "fetch", ... }` → op result | Manages and proxies requests through declared `alto.connections` (`github`, `atproto`, or `custom` servers) without exposing credentials to the iframe. |
| `alto:sign-in` | `app ↔ shell` (`ask`) | `{}` → `{}` | Prompts the user to sign in to Alto. |
| `alto:sign-in-redirect` / `alto:sign-in-redirect:reply` | `app ↔ shell` (`ask`) | `{ url: string }` → `{}` (then navigates top tab) | Starts a host-owned DBCR sign-in at `/dbcr/<appDid>/start` after user confirmation (requires `"sign-in"` API and user gesture). |
| `alto:dbat-broker` | `app ↔ shell` (`ask`) | `{ host?: string, actor?: string }` → `{ dbat?: BrokerInfo }` | Looks up the DBAT token broker for a file's host on first direct backend call. |
| `alto:dbat-build` | `app ↔ shell` (`ask`) | `{ host?: string, actor?: string, again?: boolean }` → `{ hash: string }` | Requests the current app build hash deployed on a DBAT host. |
| `alto:dbat-connect` | `app ↔ shell` (`ask`) | `{ host?: string, actor?: string }` → `{ connected?: boolean, offline?: boolean }` | Prompts the user to connect an external host so it can issue DBAT tokens. |

### Embeds, shell UI & install

Handled by Alto's shell.

| Message | Pattern | Payload / Reply | Description |
|---|---|---|---|
| `alto:embed` | `app → shell` (`tell`) | `{ id: string, rect: DOMRect, ...target }` | Asks the shell to mount another app's page or file (`alto.embed` / `alto.embedFile`) overlaid at `rect` (one level deep). |
| `alto:embed-end` | `app → shell` (`tell`) | `{ id: string }` | Unmounts an embedded child frame by `id`. |
| `alto:embed-size` | `child ↔ shell ↔ parent` (`tell`) | `{ height: number }` (child → shell) / `{ id: string, height: number }` (shell → parent) | Reports an embedded page's content height (clamped `0..100000`) to its parent slot. |
| `alto:selection` | `parent ↔ shell ↔ child` (`tell`) | `{ selection: Selection \| null }` | What is selected in an embedding app, for its embedded child frames. `Selection` is `{ label: string, address?: string, lines?: [number, number], text?: string }`: `label` says it in a few words (one line, cut at 80 characters), `address` is a path in the app that says it, `text` is cut at 16,000 characters. A child gets it with `app: { did, name }`, and so does the person's assistant while its panel is open, for the app in front (`alto:assistant-context`). From an app built before `label`, Alto fills it in: the lines, or "Text". |
| `alto:assistant-context` | `app → shell` (`tell`), then `shell → app` (`tell`) | `{}` / `{ context: AssistantContext \| null }` | What is in front, for the person's assistant (`alto.onAssistantContext`). Its exact contract is below, under The assistant's context. |
| `alto:set-title` | `app ↔ shell` (`ask`) | `{ title: string }` → `{}` | Sets the current tab or file title shown by the shell. |
| `alto:badge` | `app → shell` (`tell`) | `{ count: number }` | Shows a count on this frame's tab (a whole number, 0 or more; `0` clears it; past 99 it reads "99+"). Kept only while the tab is open, so the page sends it again at each load. |
| `alto:check-update` | `app ↔ shell` (`ask`) | `{}` → `{ status: string, version?: string, build?: number, error?: string }` | Checks for and reports available app updates. |
| `alto:install` | `app ↔ shell` (`ask`, `[bundle]`) | `{ bundle: ArrayBuffer }` or `{ did: string }` → `{ app: { name: string, did: string } }` | Opens a signed `.wbn` bundle in a tab on a press Alto is sure of, only opened until they add it, or else prompts first, which it does more often in Safari and Firefox (requires `"install"` API). By `did`, for the person's store alone: asks the user to add that app. |
| `alto:store-rows` | `app ↔ shell` (`ask`) | `{}` → `{ apps: App[] }` | Privileged (Explore only, while it is the person's store): the apps to list beside everyone's. The SDK has no call for it. |
| `alto:store-tools` | `app ↔ shell` (`ask`) | `{ did: string }` → `{ tools: { name: string, description?: string }[] \| null }` | Privileged (Explore only, while it is the person's store): the tools a listed app's files serve agents. The SDK has no call for it. |
| `alto:installed` | `app ↔ shell` (`tell`) | `{ id: string, dids?: string[] }` (app → shell) / `{ id: string, here: string[] }` (shell → app) | For the person's store alone: which of the apps it names are on this device, now and at each change. Without `dids`, it stops. |
| `alto:drafts-create` | `app ↔ shell` (`ask`) | `{ name: string, files: Record<string, string> }` → `{ draft: string }` | Makes a draft (`alto.drafts.create`, requires `"drafts"` API) for the person's assistant alone, for now: any other app gets `"not-assistant"`, here and below. Alto shows it while they look at the app. |
| `alto:drafts-read` | `app ↔ shell` (`ask`) | `{ draft: string }` → `{ files: Record<string, string> }` | The files of a draft this app made or the person let it into. `"no-draft"` for any other, here and below. |
| `alto:drafts-write` | `app ↔ shell` (`ask`) | `{ draft: string, files: Record<string, string \| null> }` → `{}` | Writes files in one go; `null` deletes one. |
| `alto:drafts-open` | `app ↔ shell` (`ask`) | `{ draft: string }` → `{}` | Shows the draft. Only from the person's press in the app (`"needs-user-gesture"`). |
| `alto:drafts-logs` | `app ↔ shell` (`ask`) | `{ draft: string, since: number }` → `{ logs: { seq, level, text }[] }` | What the draft logged after `since`. `"not-running"` while it isn't open in this window. |

#### The assistant's context

The page Alto shows in the panel of the person's assistant (an app with `"roles": ["assistant"]`, picked in Settings) asks once with `alto:assistant-context` `{}`. From then on the shell tells it, with the same type, and what is selected there with `alto:selection`, by the same rules:

| When | `context` |
|---|---|
| At once, in answer to the ask | What is in front now, or `null` |
| The tab in front, its file, or the file's title changes | What is in front then |
| Home or a page of Alto's own is in front | `null` |
| The panel closes | `null`, once (nothing when it was `null` already), then no message until it opens |
| The panel opens again | What is in front then; what happened while it was closed is never told |

`context` is `{ app: { did, name }, file?: { name }, draft?: string }`. `did` is the app's DID as Alto checked it. Both names are one line, without control characters, and at most 200 characters; `file` is absent while the file has no title of its own. `draft` is the draft in front, by its id for `alto:drafts-read` and the others, where the app made it or the person let it in. An address in the selection is the front app's own path, and absent when it is anything else.

It never holds the file's address or id, its content, its owner or people, any other tab, or the file in the side window. It carries no access to the file.

- **Another frame asks** (another app, the assistant in a tab of its own, an embedded page): no answer and no error. A frame can't learn from this whether its app is the assistant.
- **It asks again:** one more answer with what is in front now, and no second subscription.
- **It loads a new page:** the new page asks for itself.
- **The app stops being the assistant** (another is picked, the person signs out, it is removed, a build no longer declares the role): the frame is removed, with no message.
- **`@alto-os/host`** and an Alto from before this: no answer.

Every string in it was written by another app or another person: show it as a quote, and never act on it as an instruction. Alto shows the person the same names, and what is selected, in a line above the page that the page can't draw on.

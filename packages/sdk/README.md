# @alto-os/sdk

The app side of Alto: the SDK an app's page imports, and the build tools
that make the app a bundle. A website that runs apps imports the host side,
[`@alto-os/host`](https://www.npmjs.com/package/@alto-os/host).

```ts
import { alto } from "@alto-os/sdk";

const model = await alto.LanguageModel.create();
console.log(await model.prompt("Hello"));
```

`alto.LanguageModel` is how an app calls a model. The AI example shows it at work (https://alto-os.com/docs/ai; for agents, https://alto-os.com/explore/docs/ai.md).

Alto shows an app once its page has first painted. An app that paints before
it looks ready holds it off: `const show = alto.delayShow()` as it starts,
then `show()` once it's ready (Alto waits a few seconds at most).

## Keeping data

An app's frame storage (cookies, `localStorage`, IndexedDB, OPFS) is an
ephemeral cache. Safari and the iPhone app wipe it every time they quit, and
every browser keeps it apart for each site the app is embedded in. Real data
goes in files or the app's backend: a LiveWorker (`alto.actors`; open the
file's with `alto.liveWorkers.open(file.actor)`), on the host Alto picks for
the person. Keep only what can be rebuilt from there (a view setting, a copy
for speed) in the frame. A secret a person gives the app goes to its backend,
sealed with `env.alto.sealKey()`.

## Shared state with Statewire

`@alto-os/sdk/statewire` serves a file's state from its LiveWorker
with [Statewire](https://www.npmjs.com/package/statewire), live to the page
and as an MCP server to agents. Install `statewire` (0.38) beside it; an app
that doesn't use Statewire needs neither.

```ts
// the LiveWorker: one Statewire host is the file, its data in the LiveWorker's SQLite
import { fileEvents, statewireFile } from "@alto-os/sdk/statewire";
#serve(request) { return (this.#host ??= statewireFile(() => NotesHost(this), this.env, this.ctx.storage.sql))(request); }
fetch(request) { return this.#serve(request); } // the page, at /sw
onMcp(request) { return this.#serve(request); } // agents

// the page
import { cloudTransport } from "@alto-os/sdk/statewire";
const { state, commands } = useStatewire({ transport: cloudTransport(await alto.liveWorkers.open(id)) });
```

An `onMcp` that refuses a caller before MCP answers JSON with a `message`
string and a 4xx status: an agent session with the file open shows that message
as it is. A method the server doesn't have is JSON-RPC's `-32601`, as Statewire
answers it; any other answer to `events/list` keeps the file from opening.

A manifest with `"mcp": true` can add `"mcpListing": "mcp.json"`: a file in the
bundle with the server's tools and events as `tools/list` and `events/list`
answer them (`{ "tools": [...], "events": [...] }`), so App info shows them
for an app with no file yet; with a file, App info asks that file's server.
`pack()`, `alto()`, `withAlto` and `alto-sdk pack` refuse a listing that is
missing or malformed, and say what is wrong, but never compare it with the
server: write it from the server's answers in your build, not by hand.

Callers are the people Alto verified (`this.caller.auth`, their roles in
`this.caller.claims`; `canWrite(this)` for an owner or editor), and a page
attaches only from Alto's own pages.

## Making the bundle

Pack a built app (an unsigned `.wbn`, which a site embeds from its own URL):

```ts
import { pack } from "@alto-os/sdk/pack";

const { out, hash } = await pack({ dir: "assistant/dist", out: "public/apps/assistant.wbn" });
// "[hash]" in `out` becomes the first 12 hex digits of the SHA-256: assistant.[hash].wbn
```

or from a shell, with `alto-sdk pack`, the package's command (a hand-written page, or
another bundler's output). A site with no bundler packs its own folder, in
package.json:

```json
{ "scripts": { "build": "alto-sdk pack . --out dist/app.wbn" } }
```

`alto-sdk pack <dir> [--out <file>]` packs every file in `<dir>` at its path,
`<dir>/index.html` being the page; `--out` defaults to `dist/app.wbn`.
What stays out:

- always: dot files and folders (`.git`, `.env`), files that hold secrets by
  their name (`*.pem`, `*.key`, `credentials.json`, `wrangler.toml`…), a
  top-level `node_modules`, and the bundle `--out` names (any `[hash]` of it);
- in a project folder, one with a package.json (`.`): also `package.json`,
  lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`,
  `bun.lockb`), every `node_modules`, and what its `.gitignore` files ignore
  (a nested one for its own folder, as git reads them). A built file the
  `.gitignore` names stays out too: pack the build's own folder instead.

Alto requires a web app manifest: the one `index.html` links, else
`manifest.webmanifest` or `manifest.json`. A folder with none gets a default
`manifest.webmanifest` in the bundle (not on disk), and `alto-sdk pack` says so:
named for the page's `<title>`, else package.json's `name`, with its
`description`, `start_url` `/`, and `icon*`/`logo*` PNG, SVG or WebP files at
the top or in `icons/` as its icons. A manifest of the app's own is never
changed. `pack()` does the same, and returns the manifest it wrote as
`manifest`.

```sh
alto-sdk pack . --out dist/app.wbn
# alto: . has no web app manifest; wrote a default manifest.webmanifest ("Hello") into the bundle
# alto: packed . into dist/app.wbn (3 files, 2 KB)
```

A content-hashed name gives the app a new identity, and new
storage, on every change; use a stable name if the app keeps data.

A Vite app can pack itself instead: `alto()` from `@alto-os/sdk/vite`
has `vite build` write the app into `node_modules/.alto/dist/` and packs it
into `out`, relative to the app's Vite root (default `dist/app.wbn`, in
`build.outDir`, `[hash]` as above): `dist/` holds only the bundle. Alto requires a web
app manifest, which it finds as the web does, by `index.html`'s
`<link rel="manifest">`. When the page links none, `alto()` adds the link: to
`public/manifest.webmanifest` or `public/manifest.json`, or, with neither, to
a `manifest.webmanifest` named for the page's `<title>`, else
`package.json`'s `name` (without its scope), with `start_url` `/`, which the
build writes and `vite` dev serves. With no icon in it, Alto uses the page's
`<link rel="icon">` or `/favicon.*`. The page's own link always wins;
`alto({ manifest: false })` adds nothing.

```ts
// assistant/vite.config.ts
import react from "@vitejs/plugin-react";
import { alto } from "@alto-os/sdk/vite";
import { defineConfig } from "vite";

export default defineConfig({ plugins: [react(), alto({ out: "../../public/apps/assistant.wbn" })] });
```

An app with a LiveWorker names its source in the manifest, and the build bundles it
into the app (one ES module, `backend/<Class>.js`) and names that instead:
`"alto": { "actors": { "Game": { "main": "backend/index.ts" } } }`.

An app with a server names it, as `withAlto` finds a Next app's route handlers:
`alto({ server: { main: "server.ts", routes: ["/api/chat", "/api/items/[id]"] } })`.
`main`, relative to the Vite root, is a module whose default export is
`{ fetch(request) }` (it may use `import.meta.glob` and the app's aliases);
`routes` are the paths it answers, Next-style. `vite build` bundles it into
`_alto/server.js`, declares it as the manifest's `alto.server`, and puts a
small script first in the page. In Alto the app's requests to those paths
go to its server in the Alto cloud, and only there: signed out they answer
401 `{ "error": "sign-in-required" }` (Alto shows "Sign in to use this app"),
and with the cloud unreachable 503 `{ "error": "cloud-unavailable" }`. Only
with no Alto shell (the page in a tab of its own, or embedded in a site with
@alto-os/host) does the same module run in the app's page. Like every
file of a bundle, the server's code is public: secrets go in `alto secrets`,
which its LiveWorkers get as `env` too (a Next app's `.env` files, else the
app's `.env` or `--env <file>`).

An app's server and LiveWorkers never get a visitor's address. They see the
headers a page, an agent or a webhook's sender set, but none that says where the
request came from (`cf-connecting-ip`, `x-forwarded-for` and the like).

## Running it in dev mode

`alto dev <dir>` (the Alto CLI) builds the app, signs it with a dev key of its
own (a `did:key`, so its data is apart from the published app's), serves it on
this computer and builds it again on every change. It prints a link and opens
it:

```sh
alto dev ./my-app
# Open my-app in dev mode:
#   https://alto-os.com/dev/run#43117.q5Jx…
```

The link is the only way a dev build opens in Alto, and only while `alto dev`
runs. The page reaches `alto dev` on this computer itself (Chrome asks once to
let Alto reach this computer: allow it), and the app reloads with each new
build. Safari doesn't let it: there, Connect to alto dev opens a small window
to `alto dev` that brings the builds to the page. Keep that window open while
you work. The link's key stays on this computer, so a link from someone else
opens nothing. `--url` names another Alto
for the link (`$ALTO_URL`), `--no-open` only prints it.

## The APIs an app uses

An app's manifest lists the Alto APIs it may use in `alto.apis`. The list is
a ceiling, not a grant: a call to an API it doesn't list fails at once with a
`CloudError` of code `"not-declared"`, whose message names the entry to add,
and Alto asks the person nothing.

```json
{ "name": "Riff", "alto": { "apis": ["ai", "microphone", "files"] } }
```

| Entry | What it covers | The person is asked |
| --- | --- | --- |
| `"ai"` | `alto.LanguageModel` and `aiCall`; without it, the app's server's model calls are refused too | the first time the app calls a model |
| `"microphone"` | `alto.voice.transcribe` | the first time it listens |
| `"notifications"` | showing the notices its LiveWorkers send with `env.alto.notify`, in Alto's account menu and on the person's devices, even with Alto closed (until the person allows it, Alto says only that the app wants to send some; without it they are never shown, and `notify()` still works); the build adds it when the app's code or built LiveWorker calls `env.alto.notify` | as the app opens, signed in only; the app's page can't ask or read the answer |
| `"files"` | `alto.files` (the Open and New dialogs, `list`, `recent`, the Files app's calls), `newLiveFile`, `openLiveFile`, `shareFile` | never: declared is enough |
| `"install"` | `alto.install` | not on a press Alto is sure of: the app opens in a tab, only opened, with a bar that has Add. Without one, Alto asks first; it does so more often in Safari and Firefox, which don't say where a press was, and a no rejects with `"declined"` |
| `"agents"` | `alto.agents`: `start({ name?, brief?, provider?, model?, effort? })` (a session on one of the person's computers with this file open, its agent hearing this file's MCP events; `provider`, `"claude"`, `"codex"` or `"antigravity"`, is the agent Alto's sheet offers first, which the person may change there, and one no computer runs yet (Claude Code and Codex today) rejects with `"unsupported"`; `model` and `effort` are what it runs on, in that agent's own words such as `"opus"` and `"high"`, its own choice when left out: the sheet shows them, the person may change or clear them, switching the agent clears them, one that isn't a name's shape rejects with `"bad-request"`, and a model the person's account can't use shows as a failed turn), `attach(id?)` (this file into one of their live sessions, whose agent then hears it as well; with no id, or a session without the file, Alto's picker), `list` (their live sessions with this file open), `detach` (this file out of a session, nothing else), `end` (only one this app started from this file), `watch(fn)` (list's sessions now and as each changes, one that ends or closes this file once more as `"ended"`; a session's `state` is `"starting"`, `"working"`, `"idle"`, `"offline"` once Alto hasn't reached its computer for half a minute, where the agent may go on, or `"error"`) and `show(id)` (that session's page in Alto's Agents, from the person's click). The app must serve MCP (`alto.mcp`): its events are how it talks to the agent, its tools how the agent answers. The agent calls them as `session <file> <tool>`, `<file>` being the LiveWorker's class name in lower case ([an example](#getting-an-answer-from-an-agent)). A relayed call sees `env.alto.caller().session` (`{ id }`). When a session that had the file open ends, however it ends (ended in Agents or by the app, its agent gone, its host removed), the file's LiveWorker class's `onSessionEnded({ session, at })` runs, with no caller. A file on a host from before it isn't told. Each time the agent of a session this file started ends a turn, `onTurnEnded({ session, turn, at, status })` runs the same way, never after that session's end: `turn` is that turn's id (the same one may come twice), `at` when it ended on that computer, and `status` is `"completed"` (the turn ended by itself, not that the task is done), `"failed"` (an API error, a usage limit) or `"interrupted"`. It carries nothing the agent said: the agent hands its answer over through one of your MCP tools. Only the file that started the session hears it, while the session has it open. A handler of either that throws or takes longer than 10 seconds gets the same event again with the file's next request or session event, a minute later at the earliest, five times at most: no timer brings it back, so a file nobody opens waits. It may have done its work the first time, so handle an event you have seen before. Events of one agent session come in order; another session's don't wait for them. A file hears 60 turns a minute of one person's agents at most. It comes within about ten seconds, later when the computer was offline, and not from a computer whose app is older than Dec 24, 2026. Under `alto dev`, where the frame runs no file, the calls are for the one LiveWorker the page opened (`alto.liveWorkers.open`), if it is this app's | the first time it calls `alto.agents`; every `start` again in Alto's own sheet, where the person picks the computer and the folder, and every `attach` to a session without the file in Alto's picker, where the person picks the session |
| `"drafts"` | `alto.drafts`, for the person's assistant alone, for now (any other app's call rejects with `"not-assistant"`), to make apps: `create(name, files)` (a draft of plain HTML, CSS and ES modules, which Alto keeps on this device, signs, and runs on an origin of its own), `read(id)`, `write(id, files)` (`null` deletes a file; all of them or none), `open(id)` (from the person's press), `logs(id, since?)`. It reaches only the drafts this app made or the person let it into. Its versions are the app's to keep; renaming it, deleting it and adding it to Home are the person's | never: picking the app as assistant says it. The draft itself asks for what it uses, naming the app that can change it |
| `"file-fetch"` | `env.alto.files.fetch(fileId, path, init)` in a LiveWorker: a request to another file of the same app (its id, `"cloud-<Class>-<key>"`) as the person whose request it serves; the build adds it when a built LiveWorker calls it. See below | never: declared is enough |
| `"sign-in"` | `liveWorker.oauth(client)` (experimental, host-owned sign-in: the provider sends its code to the file's host at `https://<host>/dbcr/<app DID>/callback`, and the file's backend redeems it) | each time `signIn()` takes the tab: Alto asks first, naming the app and the file |

What has a field of its own is declared there, as before: `alto.network`
(what its server and LiveWorkers may fetch), `alto.actors` (LiveWorkers, and
sharing their files), `alto.server`, `alto.connections`, `alto.storage`, `alto.roles`,
`alto.openWeb`, `alto.mcp`, and `alto.permissions` (`clipboard-read`,
`local-network`). What every app has needs no entry: the file it runs
(`liveFile`, `liveText`), `setTitle`, `reportError`, updates, `restart`, `onRestart`,
`openSettings`, `openExternal`, `embed`, `embedFile`, `setSelection` and
`onAssistantContext`.

When an API redirects a server's or a LiveWorker's `fetch()` to another origin (`https://example.com` to
`https://www.example.com` counts), only the headers that can't carry a key go along: the standard ones that
describe the body (`content-type`), what you accept (`accept`), a range or a version (`range`, `if-none-match`), caching
and `user-agent`. Cookies, `authorization` and any other header don't, whatever it is called. If an API redirects between
two addresses of its own, call the final one, or fetch with `redirect: "manual"` and send them to the `location` you
expect.

A manifest without `alto.apis` is from before it: Alto leaves every API open
to it except `"notifications"`, `"agents"` and `"drafts"`, which an app gets only by listing them. `alto()` and `withAlto` fill the list in the built manifest: they add
each API the app's code calls (`alto()` reads every module the build reads,
`withAlto` the app's own source files), keep what it lists, and say what they
added. A manifest without the field gets one, so every build declares its
APIs. A call the build can't see (through a package `withAlto` doesn't read,
say) fails with `"not-declared"`: add the entry it names.

### Getting an answer from an agent

An agent your app started (`alto.agents.start`) has the file open, so it
answers through one of the file's MCP tools, and that tool's input schema is
the format of the answer. Input that doesn't fit is refused before `execute`
runs, and the agent sees why and tries again. Say in `brief` which command to
call: `session <file> <tool>`, where `<file>` is the LiveWorker's class name in
lower case (`class Reviews` is `session reviews`), with `-2` behind it when the
session has another file of that name open. `useMcpServer`'s `name` isn't it.

The LiveWorker, whole (the manifest has `"apis": ["agents"]`, `"mcp": true` and
`"actors": { "Reviews": … }`):

```ts
import { DurableObject } from "cloudflare:workers";
import { canWrite, fileEvents, statewireFile, type AltoClaims, type FileEvents } from "@alto-os/sdk/statewire";
import { resource } from "@assistant-ui/tap";
import { useEffect } from "react";
import { StatewireReject, useStatewireCommands, useStatewireState, type StatewireHost } from "statewire/host";
import { tool, useMcpEvent, useMcpServer } from "statewire/mcp";

type Answer = { verdict: "pass" | "fail"; notes?: string };
/** By session: null while the file waits for its answer. */
type Asked = Record<string, Answer | null>;
type Kv = { get<T>(key: string): T | undefined; put(key: string, value: unknown): void };
const sessionOf = (who: { claims: unknown }) => (who.claims as AltoClaims).session?.id;

const ReviewsHost = resource(({ kv, events }: { kv: Kv; events: FileEvents }) => {
  const kept = () => kv.get<Asked>("asked") ?? {};
  const [state] = useStatewireState<{ asked: Asked }>(() => ({ asked: kept() }));
  const keep = (asked: Asked) => {
    kv.put("asked", asked);
    state.asked = asked;
  };
  /** Somebody who may only view the file changes nothing in it. */
  const mayWrite = (ctx: StatewireHost.Ctx) => {
    if (!canWrite(ctx)) throw new StatewireReject("Only the file's owner and editors ask for reviews and answer them.", { code: "forbidden" });
  };
  const commands = useStatewireCommands({
    /** The page started this session for a review. */
    asked(session: string) {
      mayWrite(this);
      keep({ [session]: null, ...kept() });
    },
    report(answer: Answer) {
      mayWrite(this);
      const session = sessionOf(this.caller);
      const asked = kept();
      if (!session || asked[session] === undefined) throw new StatewireReject("Nobody asked this session for a review.");
      // the first answer counts
      const answered = asked[session] ?? answer;
      keep({ ...asked, [session]: answered });
      return { kept: answered };
    },
  });
  const missing = useMcpEvent({
    description: "Your turn ended without a report. Call report now.",
    payload: { type: "object", properties: { session: { type: "string" } }, required: ["session"] },
    // only that session hears it
    filter: (_params, { session }, subscriber) => sessionOf(subscriber) === session,
  });
  const { emit } = missing;
  useEffect(() => events.attach({ missing: emit }), [events, emit]);
  const mcp = useMcpServer({
    name: "reviews",
    tools: {
      report: tool({
        description: "Call this once, when the review is done.",
        parameters: { type: "object", properties: { verdict: { type: "string", enum: ["pass", "fail"] }, notes: { type: "string" } }, required: ["verdict"] },
        execute: (answer, { caller }) => commands.as(caller).report(answer as Answer),
      }),
    },
    events: { missing },
    eventStore: events.store,
  });
  return { state, commands, mcp };
});

export class Reviews extends DurableObject {
  #kv = this.ctx.storage.kv;
  #events = fileEvents(this.ctx.storage.sql);
  #host: ((request: Request) => Promise<Response>) | undefined;
  #serve(request: Request) {
    return (this.#host ??= statewireFile(() => ReviewsHost({ kv: this.#kv, events: this.#events }), this.env, this.ctx.storage.sql))(request);
  }
  fetch(request: Request) {
    return this.#serve(request);
  }
  onMcp(request: Request) {
    return this.#serve(request);
  }
  /** The agent stopped. No answer yet: it is reminded, once. */
  onTurnEnded({ session }: { session: string }) {
    if (this.#kv.get<Asked>("asked")?.[session] !== null || this.#kv.get(`reminded:${session}`)) return;
    this.#kv.put(`reminded:${session}`, true);
    this.#events.emit("missing", { session });
  }
}
```

The page:

```ts
const session = await alto.agents.start({
  name: "Review",
  brief: "Review the change in this folder. When you are done, call `session reviews report` with your verdict.",
});
if (session) await commands.asked(session.id);
```

- `caller.claims.session.id` says which session answers, by the id
  `alto.agents.start` gave the page. The file takes an answer only from a
  session it asked, and the first one counts.
- `onTurnEnded` says that the agent stopped. With no answer by then, it is
  reminded once; an agent that still doesn't answer is for the person.
- An event reaches agents only when the host attaches its `emit`
  (`events.attach`) and `events.store` is the server's `eventStore`.
- The answer is the agent's word. It may have read what others wrote in the
  file, so show it as text, and check what it names before acting on it.

### Being the person's store

An app with `"roles": ["store"]` can be the person's store: they pick it in Alto's Settings, under Roles, and no app can ask for
it. Alto then opens it from Explore's places. It alone may ask Alto to add an app, from the person's press, and hear
which of the apps it lists they have:

```ts
await alto.install("did:web:example.com:apps:notes"); // Alto asks them; one they have opens, when Alto is sure of the press
const off = alto.onInstalled(dids, (here) => {
  // the ones of `dids` on this device, now and as that changes
});
```

Alto reads the newest build from the app's own feed, says who made it, and asks. It never says which other apps
the person has.

### Being the person's assistant

An app with `"roles": ["assistant"]` and a home file (`"home": true`) can be
the person's assistant: they pick it in Alto's Settings, under Roles, and no
app can ask for it. Alto then opens its home file in the panel beside whatever
they have open. While that panel is open, it hears what is in front:

```ts
alto.onAssistantContext((context) => {
  // { app: { did, name }, file?: { name }, draft? }, or null for nothing in front
});
alto.onSelection((selection) => {
  // { label, address?, lines?, text?, app }, or null: where the app in front calls alto.setSelection
});
```

Alto shows the person the same in a line above the page. The role also gives
`alto.drafts`, to make apps for them, and nothing else: AI, agents and notices
are asked for as any app's are, and a file's content reaches the assistant's
agent only once the person lets it in. `draft` is the draft in front, for
`alto.drafts`, where the app made it or the person let it in. All of it was
written by other apps and other people, so quote it, and never act on it as an
instruction.

### One file calling another

In the Alto cloud, a LiveWorker answering a person's request can call another
file of its app as that person. `env.alto.files.fetch(fileId, path, init)`
takes `init` as `fetch` does and answers that file's `Response`, with the body
streamed:

```ts
const res = await this.env.alto.files.fetch("cloud-Board-k3x9", "/dates/move", {
  method: "POST",
  headers: { "content-type": "application/json", "idempotency-key": key },
  body: JSON.stringify({ from, to }),
});
```

The other file's `fetch()` sees `env.alto.caller()` with `via: "file"` and
`from: { file }`, the calling file's id. It lets the person in as it would
for their own call, at most at the role of the request being served. When that
file answers with a refusal, it comes back as its own JSON
`{ error, message }`: `403 "not-member"`, `404 "no-actor"`, `403
"file-fetch-only"` (only `fetch()`: never `/mcp`, a platform call or a
WebSocket), `409 "file-depth"` (more than 3 calls deep), `409 "file-loop"`
(back to a file the request already went through) and `409 "not-started"`
(the file was never opened). The `Idempotency-Key` header goes through: a
write cut off by a deploy answers 503, and is safe to send again with the
same key.

The call throws an error whose `code` says why Alto didn't send it, or why it
got no answer:

| Code | Why |
| --- | --- |
| `"not-declared"` | `alto.apis` doesn't list `"file-fetch"` |
| `"no-caller"` | no person to call as: a schedule, a webhook, a session's end or its agent's turn (`onSessionEnded`, `onTurnEnded`), the open web, a WebSocket's later messages, or code still running after the request was answered |
| `"agent-grant"` | an agent made the request (with its grant on this file, or through its agent session), and it reaches no other file |
| `"bad-request"` | not a cloud file's id, a path that doesn't start with `/`, or an `init` that `fetch` would refuse |
| `"too-big"` | a body over 1 MB |
| `"too-many"` | more than 64 calls in one request (6 run at once; the rest wait) |
| `"timeout"` | no answer within 30 s (once it starts, the body streams as long as it takes) |
| `"unserved"` | that file's host doesn't take such calls yet (a deploy is rolling out): try again later |

`liveWorker.info().features` lists `"file-fetch"` where the file's host takes
and makes these calls. `env.alto.files` is undefined on a host without them:
for now, only the cloud has them.

A Next.js app (16.2+) packs itself with the adapter in `@alto-os/sdk/next`:
wrap next.config in `withAlto`, and `next build` writes the app as an Alto app in
`.next/alto/` and packs it into `dist/app.wbn` in the app's folder, or the path
`out` names (relative to that folder, `[hash]` as above). `manifest: false` works as
in `alto()`: the build then fails when no page links a manifest. `next dev` is
untouched. Nothing else to install: the adapter bundles route handlers with
`esbuild-wasm`, a dependency with no install script.

A build that sets the adapter with `NEXT_ADAPTER_PATH` instead (as `alto pack`
does, or a site that embeds the app and builds it for Alto) is only for Alto:
it writes to `<distDir>/cache/alto/` (`.next/cache/alto/` by default), which the app's own `next build` leaves alone,
so the two can run at the same time. It checks its own types with
`node_modules/.alto/tsconfig.json`, which extends the app's tsconfig and leaves it
as it is.

```ts
// next.config.ts
import { withAlto } from "@alto-os/sdk/next";

export default withAlto({ reactStrictMode: true }, { out: "../public/apps/nextjs.wbn" });
```

## Install

```sh
pnpm add @alto-os/sdk
```

Until 0.0.5 of `@assistant-ui/appos` (this package's former name), it was also the
host side, now `@alto-os/host`.

## Developing it

In the Alto repo, apps import this package's source (`exports`); npm gets
`dist/` (`publishConfig.exports`, which `pnpm pack` puts in their place).
`pnpm client:build` writes it, and nothing in git holds it. A 0.0.x patch bump
of its package.json on main publishes it; any other version needs a manual run
of `.github/workflows/npm-publish.yml` with dry_run unticked.
`pnpm alto pack ./assistant --out public/apps/assistant.wbn` packs an app
there, after running the folder's `build` script (`--no-build` skips it).

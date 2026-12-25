// @alto-os/sdk: what an app's frame uses to reach its LiveWorkers
// (apps/examples/gallery/api/frame-protocol.md, "Backend & live files"), and to know its own version.
//
//   import { alto } from "@alto-os/sdk";
//   const { id } = await alto.liveWorkers.create("Board"); // on the user's default host
//   const board = await alto.liveWorkers.open(id);
//   await board.call("addStroke", stroke);              // RPC to a method of the class
//   await board.fetch("/hello");                        // the class's fetch()
//   await alto.share(id);                              // Alto's Share sheet: people and links
//
// The backend has no URL of the app's own: `backend.fetch` and `backend.connect` reach it. The app's data (a file's
// routes, its server's) goes straight from this frame to the host it reaches (callTarget: the file's host, or the
// shell's own for the app's server), with the app's own token from that host's broker (DBAT), so Alto's shell never
// carries it. Alto's controls (controlCall: the app's files, a file's info, people, room and upgrade, and what only
// the shell does) go over a MessagePort to the shell, which answers or sends them on itself. `backend.token()` gives
// the app its token, for a backend outside Alto.
//
// Light or dark comes from the shell too, as plain prefers-color-scheme (the
// frame's CSS color-scheme): style with @media or light-dark(), read it with
// matchMedia. Nothing here for it.
//
// Another app's page can live in this one (alto.embed), and so can a file, in the app that opens it
// (alto.embedFile), and this one tells them what is selected (alto.setSelection):
//   const composer = alto.embed(slot, "did:web:…:board", "/composer");   // the Board's composer, in `slot`
//   const week = alto.embedFile(slot, "https://…/simon/team.cal");       // that calendar, live, read-only, in Calendar
//   alto.setSelection({ label: "Lines 12 to 14", address: "/plan", lines: [12, 14], text });   // it quotes what is selected here
// The shown page reads it with alto.onSelection(fn). So does the person's assistant, the app they picked in Alto's
// Settings, while its panel is open, and it hears the app and file in front: alto.onAssistantContext(fn).
import { upgradeSheet } from "./update-text.ts";
import { cliInstallLine } from "./cli-line.ts";
import { LanguageModel } from "./language-model.ts";
import { NO_CHECKED_PARENT, parentOrigin } from "./parent-origin.ts";
import { askBroker, callTarget, controlCall, DbatError, directFetch, directHost, directSocket, hostOrigin, withConnect, type BrokerInfo, type CallTarget, type DirectBackend } from "./dbat.ts";
import { oauthSnapshot, type OAuthClient, type OAuthState } from "./oauth.ts";

export type { OAuthClient, OAuthState } from "./oauth.ts";

export { LanguageModel } from "./language-model.ts";
export type {
  Availability as LanguageModelAvailability,
  CallUsage as LanguageModelCallUsage,
  CreateOptions as LanguageModelCreateOptions,
  Input as LanguageModelInput,
  Message as LanguageModelMessage,
  Params as LanguageModelParams,
  PromptOptions as LanguageModelPromptOptions,
  Tool as LanguageModelTool,
  Usage as LanguageModelUsage,
} from "./language-model.ts";

const VERSION_KEY = "alto:version";
/** Its name before the Alto rename: read when the new one isn't there yet. */
const OLD_VERSION_KEY = "appos:version";
/** Request bodies through the handle, like the cloud's own cap. */
const MAX_BODY = 1024 * 1024;

export class CloudError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details: Record<string, unknown>;
  constructor(code: string, message: string, status = 0, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "CloudError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

// --- The shell, over postMessage

/** Whether a message is the shell's: from this frame's parent, on the parent's origin as parentOrigin says it. */
function fromShell(e: MessageEvent, origin = parentOrigin()): boolean {
  return e.source === window.parent && (!origin || e.origin === origin);
}

let seq = 0;

/** This app's origin proof (the sandbox's /__alto/proof): its DID and chain. */
async function originProof(): Promise<{ did: string; chain: string }> {
  const proof = (await fetch("/__alto/proof")
    .then((r) => (r.ok ? r.json() : undefined))
    .catch(() => undefined)) as { did?: string; chain?: string } | undefined;
  if (!proof?.did || !proof.chain) throw new CloudError("no-proof", "This copy of the app isn't on an origin Alto can vouch for, so it can't prove which app it is.");
  return { did: proof.did, chain: proof.chain };
}

/**
 * Takes the whole tab to a sign-in's start (liveWorker.oauth's signIn: the host's /dbcr/<DID>/start). Alto adds its
 * way back (its /dbcr/callback and which window to reopen), after asking the person; a no rejects with "declined".
 * From the tap itself, else "needs-user-gesture". Outside Alto it goes there itself.
 */
async function signInRedirect(url: string): Promise<void> {
  if (window.parent === window) {
    location.assign(url);
    return;
  }
  await ask("alto:sign-in-redirect", { url }, PERSON_MS);
}

/**
 * How long a request waits when Alto asks the person first (a sign-in, a permission, a connection, an install): they
 * take their time, and the shell answers once they decide or cancel, so it never times out while the dialog is up.
 */
const PERSON_MS = 24 * 3600_000;

/** Asks the Alto shell; it answers only frames it opened, on their own origin. */
function ask<T>(
  type: string,
  data: Record<string, unknown> = {},
  timeoutMs = 20_000,
  transfer: Transferable[] = [],
): Promise<T> {
  if (window.parent === window) return Promise.reject(new CloudError("no-shell", "Open this app from Alto."));
  const id = `${Date.now()}-${++seq}`;
  const origin = parentOrigin();
  // Alto's agent checked no parent here: the page framing this one is nobody's shell.
  if (origin === NO_CHECKED_PARENT) return Promise.reject(new CloudError("no-shell", "Alto couldn't check the page this app runs in."));
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      removeEventListener("message", onMessage);
      reject(new CloudError("timeout", "Alto didn't answer. Try again.", 0, { type }));
    }, timeoutMs);
    const onMessage = (e: MessageEvent) => {
      if (!fromShell(e, origin)) return;
      const d = e.data as { type?: string; id?: string; error?: string; message?: string } | null;
      if (d?.type !== `${type}:reply` || d.id !== id) return;
      clearTimeout(timer);
      removeEventListener("message", onMessage);
      // The shell may add details (version, build, hash) next to the code.
      if (d.error) reject(new CloudError(d.error, d.message ?? d.error, 0, d as Record<string, unknown>));
      else resolve(d as T);
    };
    addEventListener("message", onMessage);
    // The request carries nothing secret; the answer goes to this origin only.
    window.parent.postMessage({ type, id, ...data }, origin ?? "*", transfer);
  });
}

/** Where Alto's agent on the page finds mayRestart (workers/sandbox/src/inject.ts). */
const ON_RESTART = "alto:on-restart";
const restartListeners = new Set<() => boolean | void | Promise<boolean | void>>();
/** Every listener's word on a restart (alto.onRestart): false when one says so, true when all do, else nothing. */
async function mayRestart(): Promise<boolean | undefined> {
  const said = await Promise.all([...restartListeners].map(async (fn) => fn()));
  return said.includes(false) ? false : said.length > 0 && said.every((s) => s === true) ? true : undefined;
}

/** Tells the shell something it doesn't answer (alto:badge). Outside a shell, nothing. */
function tell(type: string, data: Record<string, unknown>) {
  if (window.parent === window) return;
  try {
    window.parent.postMessage({ type, ...data }, parentOrigin() ?? "*");
  } catch {
    // A parent that went away.
  }
}

interface Hello {
  did: string;
  /** The app's name, as Alto shows it: its manifest's (short_name, name), else its page's <title>. */
  name?: string;
  /** The manifest's display version. */
  version: string;
  /** alto.build, when the app has builds: what orders versions. */
  build?: number;
  /** The live file this frame runs (the wire name is still `grain`). Missing when this frame was opened without a file. */
  grain?: LiveFile;
  /** Local live files of this app deleted since it last ran. */
  removed?: string[];
  /** CSS px of the shell's own chrome over the start of the app's header; absent is 0 (alto.markSpace()). */
  markSpace?: number;
  /**
   * This frame is a page another app shows (alto.embed): which app. `role: "viewer"`: a file it shows
   * (alto.embedFile), read-only, whatever the person's role; this frame's own calls say so too (DirectBackend.cap).
   */
  embedded?: { app: { did: string; name: string }; role?: "viewer" };
  /** What is selected in that app now. */
  selection?: EmbeddedSelection | null;
  /** A site runs this frame (@alto-os/host's embed), not Alto (alto.onSite). */
  site?: true;
  /** Where the host's DBAT broker is (backend.token()): its frame name in the shell and the host's origin. */
  dbat?: BrokerInfo;
}

/** What is selected in an app, as the app says it (alto.setSelection). An app that says nothing shares nothing. */
export interface Selection {
  /** What it is, in a few words: "3 shapes", "B2:D9", "Lines 12 to 14". One line; what is past 80 characters is cut. */
  label: string;
  /** Where it is, as a path in this app: "/b/writing?p=14". Never the file's own address, which has its owner's handle and folders. */
  address?: string;
  /** The first and last line of it there, counting from 1, for text that has lines. */
  lines?: [number, number];
  /** The selected text, where there is any; what is past 16,000 characters is cut. */
  text?: string;
}
/** What is selected in the app that shows this page, with that app as the shell names it (alto.onSelection). */
export interface EmbeddedSelection extends Selection {
  app: { did: string; name: string };
}

/** What is in front while the assistant's panel is open: all that alto.onAssistantContext ever says. What is selected there is alto.onSelection's. */
export interface AssistantContext {
  /** The app in the tab in front: its DID, and the name it gives itself (one line, at most 200 characters). */
  app: { did: string; name: string };
  /** The file open there, by its title (one line, at most 200 characters). Absent while it has no title of its own. */
  file?: { name: string };
  /** The draft in front, by its id for alto.drafts, where this app may change it: it made it, or the person let it in. */
  draft?: string;
}

/** One file in alto.files.all(): where it is and what it is, never its data. */
export interface IndexedFile {
  key: string;
  title: string;
  /** `ext`: the app's alto.extension, shown after the name; never part of it. */
  app: { did: string; name: string; icon?: string; ext?: string };
  /** "device", "cloud" or a host's name. */
  host: string;
  hostLabel: string;
  /** Where it is stored, in words. */
  location: string;
  size?: number;
  /** When it was last opened on this device. */
  at?: number;
  shared?: true;
  /** A workspace: how many files it names. */
  workspace?: number;
  /** Its app isn't on this device yet: opening the file gets it. */
  install?: true;
  /** Open to the web (alto.requestOpenWeb()); the Files app closes it with alto.files.closeOpenWeb(key). */
  openWeb?: true;
  /** The user's role in it, when its host says. The owner renames, moves, shares and deletes it. */
  role?: "owner" | "editor" | "viewer";
  /** The folder it is in on its host, by id; at the top when absent. */
  folder?: string;
  /** Its address, for whoever may open it: <host>/<owner's handle>/<folders>/<name>.<ext>. */
  url?: string;
  /**
   * The forks of its app that the user made on this device, which it can be forked into (alto.files.fork(key, { into: did })). Only on a
   * file its owner can fork. Absent when there is none.
   */
  forks?: { did: string; name: string }[];
}

/**
 * One of this app's own files (alto.files.list(), alto.files.recent()): what it is and where, never its data. Open
 * it with alto.files.open(file.address).
 */
export interface AppFile {
  name: string;
  /** Its folder's path on its host ("Work/Plans"); "" at the top, and for a file someone shared with the person. */
  folder: string;
  /** Where it is, as people read it: "Alto cloud", "This device" or a host's name. */
  host: string;
  /** When it last changed (ms), to the minute, when its host keeps that (the Alto cloud does). */
  updatedAt?: number;
  /** When the person last opened it on this device (ms). */
  openedAt?: number;
  /** Someone besides its owner is in it, it is someone else's, or it is shared by link. */
  shared: boolean;
  /**
   * Its address (https://<host>/<owner's handle>/<folders>/<name>.<ext>), which changes when it is renamed or moved;
   * or, for a file without one yet (on another host, or on this device), a stand-in only alto.files.open() takes.
   */
  address: string;
  /**
   * For a file on a host: its LiveWorker's id, for alto.liveWorkers.open(), so the app's own start page
   * (`"alto": { "startPage": true }`) can show what is in it. Missing for a file on this device.
   */
  actor?: string;
}

/** A folder on a host (alto.files.all()). `parent` is "" at the top. */
export interface IndexedFolder {
  id: string;
  host: string;
  name: string;
  parent: string;
  /** The color and icon the person gave it, by their names in Alto. */
  color?: string;
  icon?: string;
}

/**
 * alto.files.all(): every host (this device first), every file and the hosts' folders. A host with `folders`
 * keeps folders and names; one with `trash` moves a deleted file to Trash.
 */
export interface FileIndex {
  hosts: { id: string; label: string; folders?: true; trash?: true }[];
  files: IndexedFile[];
  folders: IndexedFolder[];
}

/** A file in Trash (alto.files.trash()): deleted for good at `purgeAt`. */
export interface TrashedFile {
  key: string;
  title: string;
  app: { did: string; name: string; icon?: string };
  host: string;
  deleted: number;
  purgeAt: number;
}

/**
 * The file this frame runs: one instance of the app. Local live files of one
 * app share its origin's storage, so keep each one's data under its id.
 * The primary live file (the app's first) owns what the origin held before
 * live files existed. A cloud live file is a LiveWorker someone shared: open it with
 * alto.liveWorkers.open(liveFile.actor).
 */
export interface LiveFile {
  id: string;
  kind: "local" | "cloud";
  primary: boolean;
  /** A cloud live file: its LiveWorker's id (the wire name is still `actor`). */
  actor?: string;
  /** A workspace (alto.multiple): the LiveWorkers it names, on any hosts. Open each and merge them. */
  actors?: string[];
  title?: string;
}

/**
 * alto.files.open(): the shell's file picker. This app's files on every host the user is signed in to, and New (on
 * the host the user picks). Resolves to what the user picked or made, or null when they cancelled. Apps with
 * alto.multiple may ask for several; the shell saves them as a workspace. `kind`: one of the app's LiveWorker
 * classes; the sheet lists and makes only files of it. Each file shows the name its LiveWorker's title() method
 * gives, when it has one.
 *
 * alto.files.open(address): opens one of this app's own files (an `address` from alto.files.list() or recent())
 * in its own tab, as App info does, once the shell finds it among this app's files the person can reach. Rejects
 * with CloudError "no-file" for any other address: another app's file, one they can't reach, or nothing; and with
 * "unreachable" when it may be on a host that doesn't answer now.
 */
function openFiles(address: string): Promise<void>;
function openFiles(options?: { multiple?: boolean; kind?: string }): Promise<{ ids: string[]; workspace?: string } | null>;
async function openFiles(arg: string | { multiple?: boolean; kind?: string } = {}): Promise<{ ids: string[]; workspace?: string } | null | void> {
  if (typeof arg === "string") {
    await ask("alto:files-open-address", { address: arg }, 60_000);
    return;
  }
  const { multiple = false, kind } = arg;
  try {
    // The user takes their time: no timeout to speak of.
    return await ask<{ ids: string[]; workspace?: string }>("alto:files-open", { multiple, ...(kind ? { kind } : {}) }, 24 * 3600_000);
  } catch (e) {
    if (e instanceof CloudError && e.code === "cancelled") return null;
    throw e;
  }
}

let hello: Promise<Hello> | undefined;
/**
 * What this frame keeps per host its own calls reach (by CallTarget.to: a file, "server" or "site"): where that host's
 * broker is, the app's token from it until a minute before it runs out, and the build that host runs for this app.
 */
interface TargetState {
  broker?: Promise<BrokerInfo | undefined>;
  kept?: { token: string; until: number };
  build?: Promise<string>;
  connect?: Promise<boolean>;
}
const targets = new Map<string, TargetState>();
const stateOf = (t: CallTarget) => {
  let st = targets.get(t.to);
  if (!st) targets.set(t.to, (st = {}));
  return st;
};
/** What names a target to the shell: the file, or the app's server; a site's calls ask nothing of a shell. */
const targetAsk = (t: CallTarget) => ({ to: t.to });

/** Where a call to `path` goes (callTarget), or "no-broker" when there is no host to go to. */
async function targetOf(h: Hello, path: string): Promise<CallTarget> {
  const t = callTarget(h, path, parentOrigin());
  if (!t) throw new CloudError("no-broker", "Alto can't reach this app's data. Sign in and try again.");
  return t;
}

/**
 * Where one of this frame's own calls goes (backend.fetch's data, backend.connect): the host of what it reaches
 * (callTarget), never the page's word for it, with the app's token from that host and the build that host runs.
 * Throws "no-broker" (with the Sign in sheet on the shell's own host) or "wrong-host".
 */
async function directBackend(h: Hello, path: string): Promise<DirectBackend> {
  const target = await targetOf(h, path);
  let broker = await brokerOf(h, target);
  // A host this Alto couldn't reach (a home server the browser keeps it from, say): "Connect <host>", then once more.
  if (!broker && (await connectedHost(h, target))) {
    stateOf(target).broker = undefined;
    broker = await brokerOf(h, target);
  }
  const to = directHost(target, broker);
  if (!to) {
    // The shell's own host names no broker while nobody is signed in: the same sheet as the shell's.
    if (target.host === hostOrigin(parentOrigin()) && !h.site) explain(new CloudError("signed-out", "Sign in to Alto first.", 401), liveWorkerPathOf(path));
    throw new CloudError("no-broker", "Alto can't reach this app's data. Sign in and try again.");
  }
  if ("refused" in to) {
    alto.reportError("dbat-wrong-host");
    throw new CloudError("wrong-host", "The shell named a broker on another host than the one this call goes to, so the app doesn't send it there.");
  }
  const st = stateOf(target);
  return {
    host: to.host,
    token: async (fresh) => (await dbatToken(fresh, target)).token,
    build: (again) => {
      if (again || !st.build) {
        const asked = ask<{ hash: string }>("alto:dbat-build", { ...targetAsk(target), ...(again ? { again: true } : {}) }, 120_000).then((r) => r.hash);
        asked.catch(() => st.build === asked && (st.build = undefined));
        st.build = asked;
      }
      return st.build;
    },
    version: h.version,
    ...(h.build !== undefined ? { buildNumber: h.build } : {}),
    ...(h.embedded?.role === "viewer" ? { cap: "viewer" as const } : {}),
  };
}

/**
 * Where the broker of a target's host is: the hello's for the shell's own host (or a site's), else the shell's
 * answer the first time the app needs it (alto:dbat-broker): a host no call needs is never looked up. Undefined
 * when there is none.
 */
async function brokerOf(h: Hello, target: CallTarget): Promise<BrokerInfo | undefined> {
  if (h.site) return h.dbat;
  if (target.host === hostOrigin(parentOrigin()) && h.dbat) return h.dbat;
  const st = stateOf(target);
  const asked = (st.broker ??= ask<{ dbat?: BrokerInfo }>("alto:dbat-broker", targetAsk(target), 15_000).then(
    (r) => r.dbat,
    () => undefined,
  ));
  const info = await asked;
  // None this time: the next call asks again (the shell remembers a host that has none).
  if (!info && st.broker === asked) st.broker = undefined;
  return info;
}

/** The app's token from `target`'s host (the frame's own file's when none is named: backend.token()). */
async function dbatToken(fresh = false, target?: CallTarget): Promise<{ token: string; expires_in: number }> {
  const h = await getHello();
  const t = target ?? (await targetOf(h, h.grain?.actor ? `/actor/${encodeURIComponent(h.grain.actor)}/` : "/server/"));
  const st = stateOf(t);
  const now = Date.now();
  if (!fresh && st.kept && st.kept.until > now) return { token: st.kept.token, expires_in: Math.floor((st.kept.until - now) / 1000) + 60 };
  const ok = (b: BrokerInfo | undefined) => {
    const to = b && directHost(t, b);
    if (!to) throw new DbatError("no_broker");
    if ("refused" in to) throw new DbatError("wrong_host");
    return b!;
  };
  const proof = await originProof();
  try {
    // A host that wants the person first: the shell asks them to connect it, then the ask goes again.
    const got = await withConnect(
      async () => askBroker(ok(await brokerOf(h, t)), proof),
      () => connectedHost(h, t),
      async () => {
        st.broker = undefined;
        return askBroker(ok(await brokerOf(h, t)), proof);
      },
    );
    st.kept = { token: got.token, until: Date.now() + Math.max(0, got.expires_in - 60) * 1000 };
    return got;
  } catch (e) {
    if (e instanceof DbatError) throw new CloudError(e.code === "no_broker" ? "no-broker" : e.code === "wrong_host" ? "wrong-host" : e.code, e.message);
    throw e;
  }
}

/**
 * Whether the shell is the home of what `path` reaches: a personal host's own page framing the app (nomOS's), which
 * serves the app's files itself and carries their calls on its port, as Alto's shell did before DBAT. Such a shell
 * names no broker and doesn't take alto:dbat-broker at all ("unknown", "unsupported"); Alto's shell always takes it,
 * answering none while nobody is signed in (its Sign in sheet then). Only for the shell's own host: a call to a file on
 * another host never goes through the shell.
 */
let shellHome: Promise<boolean> | undefined;
async function shellIsHome(h: Hello, path: string): Promise<boolean> {
  if (h.site || h.dbat) return false;
  const framedBy = hostOrigin(parentOrigin());
  const target = callTarget(h, path, parentOrigin());
  if (!framedBy || target?.host !== framedBy) return false;
  const asked = (shellHome ??= ask("alto:dbat-broker", targetAsk(target), 15_000).then(
    () => false,
    (e: unknown) => {
      const code = e instanceof CloudError ? e.code : undefined;
      // No answer this time (a timeout): the next call asks again.
      if (code === "timeout" && shellHome === asked) shellHome = undefined;
      return code === "unknown" || code === "unsupported";
    },
  ));
  return asked;
}

/** For a target on another host: the shell's "Connect <host>" (alto:dbat-connect); true once that host hands out tokens. */
async function connectedHost(h: Hello, target: CallTarget): Promise<boolean> {
  if (h.site || target.host === hostOrigin(parentOrigin())) return false;
  const st = stateOf(target);
  const asked = (st.connect ??= ask<{ connected?: boolean; offline?: boolean }>("alto:dbat-connect", targetAsk(target), PERSON_MS).then(
    (r) => {
      // The host is out of reach (offline, slow), not kept out: the call fails as offline, with no sheet.
      if (r.offline === true) throw new CloudError("unreachable", `${new URL(target.host).host} can't be reached right now.`);
      return r.connected === true;
    },
    (e: unknown) => {
      if (e instanceof CloudError && e.code === "unreachable") throw e;
      return false;
    },
  ));
  try {
    return await asked;
  } finally {
    if (st.connect === asked) st.connect = undefined;
  }
}

async function readBootHello(): Promise<Hello | undefined> {
  if (typeof window === "undefined") return undefined;
  const w = window as unknown as Record<string, unknown>;
  const boot = w["alto:hello"];
  if (!boot) return undefined;
  try {
    delete w["alto:hello"];
  } catch {
    // Non-configurable.
  }
  const d = (await Promise.resolve(boot).catch(() => undefined)) as
    | (Partial<Hello> & { error?: unknown; preflightSkipped?: unknown })
    | undefined;
  return d && typeof d.did === "string" && !d.error && !d.preflightSkipped ? (d as Hello) : undefined;
}

const getHello = () =>
  (hello ??= (async () => (await readBootHello()) ?? (await ask<Hello>("alto:hello", removedListeners.length ? { acks: true } : {})))().then(
    (h) => {
      if (h.name) appName = h.name;
      if (h.removed?.length) void deliverRemoved(removedListeners, h.removed);
      removedSeen = h.removed ?? [];
      if (h.embedded) shownBy(h.selection ?? null);
      return h;
    },
    (e) => ((hello = undefined), Promise.reject(e)),
  ));

const removedListeners: ((ids: string[]) => void | Promise<void>)[] = [];
let removedSeen: string[] | undefined;

/**
 * Hands removed files to the app's listeners, and once each has finished (its deletes done), tells the shell to forget
 * them (alto:removed-done). Until then the shell keeps them, and hands them over again at the next launch.
 */
async function deliverRemoved(fns: readonly ((ids: string[]) => void | Promise<void>)[], ids: string[]) {
  const done = await Promise.allSettled(fns.map(async (fn) => fn(ids)));
  if (fns.length && done.every((r) => r.status === "fulfilled")) tell("alto:removed-done", { ids });
}

/** "0.0.1 (12)" for apps with builds, else the version. */
const labelOf = (h: Pick<Hello, "version" | "build">) => (h.build === undefined ? h.version : `${h.version} (${h.build})`);

// --- Another app's page in this one (alto.embed), a file in its own app (alto.embedFile), and the selection they
// quote (alto.setSelection, onSelection)

let embedSeq = 0;

/**
 * Shows the page at `path` of the app with DID `app` in `slot`, a box of this page's that is the page's place: as wide
 * as the slot, and as tall as the page's content (the slot's height is set to it). The shell runs the page as a frame of
 * its own app, laid over the slot, so it keeps its own storage, files and grants, and this page never reaches into it.
 * The app has to list `path` in its manifest's alto.embeddable. `remove()` takes it away. Outside a shell, nothing.
 */
function embed(slot: HTMLElement, app: string, path: string): { remove(): void } {
  if (typeof app !== "string" || !app || typeof path !== "string" || !path.startsWith("/")) throw new TypeError("alto.embed takes an element, an app's DID and a path starting with /.");
  return showIn(slot, { app, path });
}

/**
 * Shows the file at `address` (its link, as alto.files.list() and the Files app give it) in `slot`, in the app that
 * opens it, read-only: the shell finds the file, checks they may open it and that its app lets its files be shown in
 * other apps (alto.embeddableFiles: true in that app's manifest), and runs that app's frame on it over the slot, with
 * its own storage and grants, as a viewer whatever the person's role (the owner too): nothing clicked in the slot
 * changes the file. It stays live as the file changes. This page gets none of it: not the file's data, its app or a
 * token. A file that won't show (nothing there, not shared with them, signed out, an app that doesn't allow it) shows
 * "Can't open this file" and why in the slot; nothing is thrown here. Size the slot: unlike embed's, it keeps its size
 * (the file's height would tell this page whether it opened). Outside a shell, nothing.
 */
function embedFile(slot: HTMLElement, address: string): { remove(): void } {
  if (typeof address !== "string" || !address) throw new TypeError("alto.embedFile takes an element and a file's address.");
  return showIn(slot, { address });
}

/** Asks the shell to show `what` over `slot`, and follows the slot as it moves and sizes. */
function showIn(slot: HTMLElement, what: { app: string; path: string } | { address: string }): { remove(): void } {
  if (window.parent === window) return { remove() {} };
  const id = `embed-${++embedSeq}`;
  let sent = "";
  let frame = 0;
  // Where the slot is in this frame's viewport, sent when it changes (its size, a scroll, the layout around it).
  const send = () => {
    frame = 0;
    const r = slot.getBoundingClientRect();
    const rect = { x: r.left, y: r.top, width: r.width, height: r.height };
    const key = JSON.stringify(rect);
    if (key === sent) return;
    sent = key;
    tell("alto:embed", { id, ...what, rect });
  };
  const later = () => void (frame ||= requestAnimationFrame(send));
  const sizes = new ResizeObserver(later);
  sizes.observe(slot);
  sizes.observe(document.documentElement);
  addEventListener("scroll", later, { capture: true, passive: true });
  addEventListener("resize", later);
  const onSize = (e: MessageEvent) => {
    const d = e.data as { type?: unknown; id?: unknown; height?: unknown } | null;
    if (!fromShell(e) || d?.type !== "alto:embed-size" || d.id !== id || typeof d.height !== "number") return;
    slot.style.height = `${d.height}px`;
  };
  addEventListener("message", onSize);
  send();
  return {
    remove() {
      if (frame) cancelAnimationFrame(frame);
      sizes.disconnect();
      removeEventListener("scroll", later, { capture: true });
      removeEventListener("resize", later);
      removeEventListener("message", onSize);
      tell("alto:embed-end", { id });
    },
  };
}

/**
 * Tells the pages this one shows (alto.embed, alto.embedFile) what is selected here, as it changes: in a few words,
 * where it is in this app, and its text where it has any. null: nothing is selected. Nothing comes back.
 * The person's assistant, the app they picked for that in Alto, hears it too while its panel is open beside this page.
 */
function setSelection(selection: Selection | null): void {
  if (selection !== null) {
    const { label, address, text } = selection ?? {};
    if (typeof label !== "string" || !label.trim() || (text !== undefined && typeof text !== "string")) throw new TypeError("alto.setSelection takes { label, address?, lines?, text? } or null.");
    if (address !== undefined && (typeof address !== "string" || !/^\/(?!\/)/.test(address))) throw new TypeError('alto.setSelection: address is a path in this app, like "/notes/12".');
  }
  const { label, address, lines, text } = selection ?? {};
  tell("alto:selection", { selection: selection && { label, ...(address && { address }), ...(lines && { lines: [lines[0], lines[1]] }), ...(text && { text }) } });
}

let shownSelection: EmbeddedSelection | null = null;
let shown = false;
const selectionListeners = new Set<(s: EmbeddedSelection | null) => void>();

/** This frame is a page another app shows: its selection from now on, and the page's height for the slot. */
function shownBy(first: EmbeddedSelection | null) {
  if (shown) return;
  shown = true;
  shownSelection = first;
  for (const fn of [...selectionListeners]) fn(shownSelection);
  addEventListener("message", (e: MessageEvent) => {
    const d = e.data as { type?: unknown; selection?: EmbeddedSelection | null } | null;
    if (!fromShell(e) || d?.type !== "alto:selection") return;
    shownSelection = d.selection ?? null;
    for (const fn of [...selectionListeners]) fn(shownSelection);
  });
  reportHeight();
}

/** The page's height is its body's: sent as it changes, for the slot. A page that is shown keeps its body as tall as what it shows. */
function reportHeight() {
  let last = -1;
  const send = () => {
    const body = document.body;
    if (!body) return;
    const height = Math.ceil(body.getBoundingClientRect().bottom + scrollY + (parseFloat(getComputedStyle(body).marginBottom) || 0));
    if (height === last) return;
    last = height;
    tell("alto:embed-size", { height });
  };
  const watch = () => {
    new ResizeObserver(send).observe(document.body);
    send();
  };
  if (document.body) watch();
  else addEventListener("DOMContentLoaded", watch, { once: true });
}

/**
 * For a page another app shows (alto.embed): `fn` hears what is selected in that app, now and each time it changes
 * (null for nothing), with the app. Never called in a page no app shows, so a first call also says that one does (Alto's
 * Home, with a file as a widget; a file shown with alto.embedFile).
 *
 * And for the person's assistant, in the panel Alto shows it in: what is selected in the app in front, while the panel is
 * open, by the rules of alto.onAssistantContext. An address in it is that app's own path. Returns the unsubscribe.
 */
function onSelection(fn: (selection: EmbeddedSelection | null) => void): () => void {
  selectionListeners.add(fn);
  if (shown || frontSelection !== undefined) queueMicrotask(() => selectionListeners.has(fn) && fn(shown ? shownSelection : frontSelection!));
  else if (window.parent !== window) {
    void getHello().catch(() => {});
    askFront();
  }
  return () => void selectionListeners.delete(fn);
}

/** What the shell said is selected in front, to the assistant's panel alone; undefined before, and everywhere else. */
let frontSelection: EmbeddedSelection | null | undefined;
let frontAsked = false;
/** Asks for what is in front, once: the shell answers now and at each change, and only the assistant's panel. */
function askFront() {
  if (frontAsked) return;
  frontAsked = true;
  addEventListener("message", (e: MessageEvent) => {
    const d = e.data as { type?: unknown; context?: AssistantContext | null; selection?: EmbeddedSelection | null } | null;
    if (!fromShell(e)) return;
    if (d?.type === "alto:assistant-context") {
      assistantContext = d.context ?? null;
      for (const l of contextListeners) tellContext(l);
    } else if (d?.type === "alto:selection" && !shown) {
      frontSelection = d.selection ?? null;
      for (const fn of [...selectionListeners]) fn(frontSelection);
    }
  });
  tell("alto:assistant-context", {});
}

/**
 * Which of these apps, by their DIDs, the person has on this device, for the app that is their store: its manifest's
 * alto.roles has "store", and they picked it in Alto's Settings. `fn` hears the ones that are here soon after this call, and
 * again each time that changes; none once the person picks another store. Alto never names an app this one didn't. At most
 * 500 DIDs. In any other app, on a site, and in an Alto from before this, `fn` is never called and nothing is thrown.
 * Returns the unsubscribe.
 */
function onInstalled(dids: string[], fn: (here: string[]) => void): () => void {
  if (typeof fn !== "function") throw new TypeError("alto.onInstalled takes the apps' DIDs and a function.");
  const id = `installed-${Date.now()}-${++seq}`;
  const hear = (e: MessageEvent) => {
    const d = e.data as { type?: unknown; id?: unknown; here?: unknown } | null;
    if (fromShell(e) && d?.type === "alto:installed" && d.id === id && Array.isArray(d.here)) fn(d.here as string[]);
  };
  addEventListener("message", hear);
  tell("alto:installed", { id, dids: [...dids] });
  return () => {
    removeEventListener("message", hear);
    tell("alto:installed", { id });
  };
}

type ContextListener = { fn: (context: AssistantContext | null) => void };
const contextListeners = new Set<ContextListener>();
/** What the shell said last; undefined before it says anything, and so in every page but the assistant's panel. */
let assistantContext: AssistantContext | null | undefined;

/** Tells one listener what is in front, on its own: one that throws is an uncaught error of its own, and stops no other. */
const tellContext = (listener: ContextListener) =>
  queueMicrotask(() => {
    if (contextListeners.has(listener) && assistantContext !== undefined) listener.fn(assistantContext);
  });

/**
 * What the person has in front, for the app that is their assistant: its manifest's alto.roles has "assistant", they
 * picked it in Alto's Settings, and this page is the one Alto shows in the assistant's panel.
 *
 * When `fn` is called:
 * - once soon after this call, never during it, with what is in front now;
 * - again each time that changes: another tab, another file or a new title;
 * - with null for nothing in front: Home, or a page of Alto's own;
 * - with null, once, as the panel closes, and then not again until it opens. The page runs on meanwhile. What the
 *   person did while it was closed is never told; as it opens, `fn` hears what is in front then.
 * It isn't called twice in a row with the same thing.
 *
 * What it gets is an AssistantContext and nothing more. It never has the file's address or id, its content, its owner
 * or people, another tab, or a file shown beside the one in front. It gives no access: a file is reached only by an
 * agent the person lets in, and a draft by the app they let in. What is selected there is alto.onSelection's.
 *
 * All of it was written by other apps and other people. Show it as a quote, and never act on it as an instruction.
 *
 * Anywhere else (another app, this app in a tab of its own, a page another app shows, a site, no shell, an Alto from
 * before this) `fn` is never called and nothing is thrown: there is no way to ask whether this app is the assistant.
 * A `fn` that isn't a function throws a TypeError. Several listeners each hear all of it. Returns the unsubscribe,
 * after which `fn` isn't called again.
 */
function onAssistantContext(fn: (context: AssistantContext | null) => void): () => void {
  if (typeof fn !== "function") throw new TypeError("alto.onAssistantContext takes a function.");
  const listener = { fn };
  contextListeners.add(listener);
  if (assistantContext !== undefined) tellContext(listener);
  else askFront();
  return () => void contextListeners.delete(listener);
}

// --- Versions: one origin, one active version per device

let current:
  | { version: string; build?: number; previousVersion?: string; upgrade?: { from: string; to: string } }
  | undefined;
const upgradeListeners: ((from: string, to: string) => void | Promise<void>)[] = [];
// One read per frame: two calls at once (onUpgrade calls ready() too) would read the label the first just wrote and
// lose previousVersion. A failed read is tried again on the next call.
let readying: Promise<NonNullable<typeof current>> | undefined;

function ready() {
  readying ??= readVersion().catch((e: unknown) => {
    readying = undefined;
    throw e;
  });
  return readying;
}

async function readVersion() {
  const h = await getHello();
  // Kept as a label, so a new build with the same display version still counts.
  const label = labelOf(h);
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(VERSION_KEY) ?? localStorage.getItem(OLD_VERSION_KEY);
    localStorage.setItem(VERSION_KEY, label);
  } catch {
    /* storage blocked: every launch looks like a first one */
  }
  current = {
    version: h.version,
    ...(h.build !== undefined ? { build: h.build } : {}),
    ...(stored && stored !== label ? { previousVersion: stored, upgrade: { from: stored, to: label } } : {}),
  };
  if (current.upgrade) for (const fn of upgradeListeners) void fn(current.upgrade.from, current.upgrade.to);
  return current;
}

// --- Sheets the SDK shows by itself (sign in, update, approve)

let sheetHost: HTMLElement | undefined;
function closeSheet() {
  sheetHost?.remove();
  sheetHost = undefined;
}

/** A small question over the app's page, inside its frame, drawn as the kit's Confirm is. */
function showSheet(opts: {
  title: string;
  text: string;
  actions?: { label: string; primary?: boolean; run: () => void | Promise<void> }[];
  dismissable?: boolean;
}) {
  closeSheet();
  const host = document.createElement("div");
  host.setAttribute("data-alto-sheet", "");
  const root = host.attachShadow({ mode: "open" });
  // The kit's Confirm (packages/ui/src/kit/kit.css .confirm, its buttons .outline-btn and .solid-btn), by its values:
  // the sheet shows in any app's page, with the kit's styles or without, so it brings its own.
  root.innerHTML = `<style>
    :host { all: initial; }
    .scrim { position: fixed; inset: 0; z-index: 2147483647; display: grid; place-items: center; padding: 16px;
      background: #0000004d; font: 400 13px/18px "Geist", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
      animation: fade 150ms ease-out; }
    .sheet { box-sizing: border-box; width: min(360px, 100%); padding: 20px; border-radius: 20px; background: #ffffff; color: #171717;
      box-shadow: 0 14px 26px -5px #0000002e, 0 3px 6px -1px #00000017, 0 0 0 0.5px #00000012; overflow-wrap: anywhere;
      animation: rise 150ms cubic-bezier(0.22, 1, 0.36, 1); }
    h2 { margin: 0; font-weight: 500; font-size: 15px; line-height: 20px; } p { margin: 8px 0 0; color: #666666; }
    .row { display: flex; gap: 8px; justify-content: flex-end; flex-wrap: wrap; margin-top: 20px; }
    button { height: 32px; padding: 0 14px; border: 0; border-radius: 999px; outline: 0; background: none; color: inherit; font: inherit;
      box-shadow: inset 0 0 0 1px #00000012; white-space: nowrap; cursor: pointer; }
    button:is(:hover, :focus-visible) { background: #f3f3f3; }
    button.primary { background: #171717; color: #ffffff; box-shadow: none; }
    button.primary:is(:hover, :focus-visible) { background: #171717; opacity: 0.88; }
    button:disabled { opacity: 0.5; cursor: default; }
    @keyframes fade { from { opacity: 0; } } @keyframes rise { from { opacity: 0; scale: 0.97; } }
    @media (prefers-color-scheme: dark) { .sheet { background: #262626; color: #f3f3f3;
        box-shadow: 0 14px 30px -5px #00000080, 0 3px 8px -1px #0000004d, 0 0 0 0.5px #ffffff2b; } p { color: #b0b0b0; }
      button { box-shadow: inset 0 0 0 1px #ffffff21; } button:is(:hover, :focus-visible) { background: #ffffff14; }
      button.primary, button.primary:is(:hover, :focus-visible) { background: #f3f3f3; color: #171717; } }
    @media (prefers-reduced-motion: reduce) { .scrim, .sheet { animation: none; } }
  </style><div class="scrim" role="dialog" aria-modal="true"><div class="sheet"><h2></h2><p></p><div class="row"></div></div></div>`;
  root.querySelector("h2")!.textContent = opts.title;
  root.querySelector("p")!.textContent = opts.text;
  const row = root.querySelector(".row")!;
  const actions = [...(opts.actions ?? [])];
  // "Not now" beside something to do; alone, the sheet only informs.
  if (opts.dismissable !== false) actions.unshift({ label: actions.length ? "Not now" : "OK", run: () => {} });
  for (const a of actions) {
    const b = document.createElement("button");
    b.textContent = a.label;
    if (a.primary) b.className = "primary";
    b.onclick = async () => {
      b.disabled = true;
      try {
        await a.run();
      } finally {
        // A sheet the action showed instead (why it failed) stays.
        if (sheetHost === host) closeSheet();
      }
    };
    row.append(b);
  }
  document.body.append(host);
  sheetHost = host;
}

// Read as the module loads, so guarded: a Next.js client component that imports it is evaluated on the server too.
/** The app's name in the SDK's sheets: Alto's (its manifest's) once a hello answered; until then the page's title. */
let appName = (typeof document !== "undefined" && document.title) || "this app";

/** The LiveWorker a backend path belongs to ("/actor/<id>"), if any. */
const liveWorkerPathOf = (path: string) => /^\/actor\/[^/?#]+/.exec(path)?.[0];

/**
 * The owner's Approve or Deny of the newer build waiting on the LiveWorker at `liveWorkerPath`; `done` runs once the host
 * took it. A refusal shows the host's words in a sheet of its own, with Try again when the app's identity couldn't be
 * checked just then.
 */
async function decideUpgrade(liveWorkerPath: string, approve: boolean, done?: () => void) {
  const open = sheetHost;
  try {
    await liveWorkerJson(`${liveWorkerPath}/_upgrade`, { method: "POST", json: { approve } });
  } catch (e) {
    // liveWorkerJson's explain() already put up its own sheet for it (Sign in).
    if (sheetHost && sheetHost !== open) return;
    const again = e instanceof CloudError && e.code === "identity-offline";
    showSheet({
      title: `Couldn't ${approve ? "approve" : "deny"} the update`,
      text: e instanceof Error ? e.message : String(e),
      dismissable: again,
      actions: [
        again
          ? { label: "Try again", primary: true, run: () => decideUpgrade(liveWorkerPath, approve, done) }
          : { label: "OK", primary: true, run: () => {} },
      ],
    });
    return;
  }
  done?.();
}

/** Shows the built-in sheet for a cloud problem the user can act on (`liveWorkerPath`: the LiveWorker the call went to). */
export function explain(error: CloudError, liveWorkerPath?: string) {
  switch (error.code) {
    case "signed-out":
      showSheet({
        title: "Sign in to continue",
        text: `Sign in to Alto to keep using ${appName}.`,
        actions: [{ label: "Sign in", primary: true, run: () => void ask("alto:sign-in").catch(() => {}) }],
      });
      break;
    case "upgrade-pending":
    case "upgrade-denied": {
      const sheet = upgradeSheet(appName, error.code, error.message, error.details);
      const reload = () => location.reload();
      showSheet({
        title: sheet.title,
        text: sheet.text,
        // The owner decides here, on the LiveWorker the call went to; once it's approved the page loads the new build.
        actions: liveWorkerPath
          ? sheet.actions.map((a) =>
              a === "approve"
                ? { label: "Approve", primary: true, run: () => decideUpgrade(liveWorkerPath, true, reload) }
                : { label: "Deny", run: () => decideUpgrade(liveWorkerPath, false) },
            )
          : [],
      });
      break;
    }
  }
}

// --- The shell's port: Alto's controls (controlCall) and what the shell hears of the app's own calls ("seen")

type Wire =
  | { op: "head"; id: number; status: number; statusText: string; headers: [string, string][] }
  | { op: "chunk"; id: number; data: Uint8Array }
  | { op: "end"; id: number }
  | { op: "error"; id: number; code: string; message: string };

interface Pending {
  head?: (res: Response) => void;
  fail?: (e: Error) => void;
  stream?: ReadableStreamDefaultController<Uint8Array>;
}

let port: Promise<MessagePort> | undefined;
let nextId = 0;
const pending = new Map<number, Pending>();

function onWire(e: MessageEvent) {
  const m = e.data as Wire;
  const p = pending.get(m?.id);
  if (!p) return;
  switch (m.op) {
    case "head": {
      const stream = new ReadableStream<Uint8Array>({
        start: (c) => void (p.stream = c),
        cancel: () => {
          pending.delete(m.id);
          void port?.then((pt) => pt.postMessage({ op: "abort", id: m.id }));
        },
      });
      const nullBody = m.status === 204 || m.status === 205 || m.status === 304;
      p.head?.(new Response(nullBody ? null : stream, { status: m.status, statusText: m.statusText, headers: m.headers }));
      p.head = p.fail = undefined;
      break;
    }
    case "chunk":
      p.stream?.enqueue(m.data);
      break;
    case "end":
      pending.delete(m.id);
      try {
        p.stream?.close();
      } catch {
        /* cancelled */
      }
      break;
    case "error": {
      pending.delete(m.id);
      const err = new CloudError(m.code, m.message);
      if (p.fail) p.fail(err);
      else p.stream?.error(err);
      break;
    }
  }
}

/** The port to the shell, set up on first use and pipelined so the first call doesn't wait on alto:backend:reply. */
function bridge(): Promise<MessagePort> {
  if (window.parent === window) return Promise.reject(new CloudError("no-shell", "Open this app from Alto."));
  if (!port) {
    const channel = new MessageChannel();
    channel.port1.onmessage = onWire;
    const ready = Promise.resolve(channel.port1);
    port = ready;
    ask("alto:backend", {}, 20_000, [channel.port2]).catch((e: unknown) => {
      if (port === ready) port = undefined;
      channel.port1.close();
      const err = e instanceof CloudError ? e : new CloudError("unavailable", e instanceof Error ? e.message : String(e));
      for (const [id, p] of [...pending]) {
        pending.delete(id);
        if (p.fail) p.fail(err);
        else p.stream?.error(err);
      }
    });
  }
  return port;
}

/** A backend path: "/actors", "/actor/cloud-Board-x/sw". Never a URL. */
function backendPath(input: string | Request): string {
  let path: string;
  if (typeof input === "string") path = input;
  else {
    // A Request made from a path resolves against this page; only that is accepted.
    const u = new URL(input.url);
    if (u.origin !== location.origin) throw new TypeError("backend.fetch takes a backend path, not another site's URL.");
    path = u.pathname + u.search;
  }
  if (!path.startsWith("/") || path.startsWith("//")) {
    throw new TypeError(`backend.fetch takes a path like "/actor/<id>/x", not ${JSON.stringify(path)}.`);
  }
  return path;
}

/**
 * A body's bytes, with the type its encoding gives it (a FormData's multipart boundary, a URLSearchParams' form type,
 * a Blob's own type): the same encoding, so the type matches the bytes. Ends early when the signal aborts.
 */
async function bodyBytes(
  body: BodyInit | null | undefined,
  signal: AbortSignal | null | undefined,
): Promise<{ bytes?: ArrayBuffer; type?: string | null }> {
  if (body === null || body === undefined) return {};
  const encoded = new Response(body);
  const read = encoded.arrayBuffer();
  const bytes = signal
    ? await Promise.race([
        read,
        new Promise<never>((_, reject) => {
          const stop = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
          if (signal.aborted) stop();
          else signal.addEventListener("abort", stop, { once: true });
        }),
      ])
    : await read;
  if (bytes.byteLength > MAX_BODY) throw new CloudError("too-big", "Request bodies are capped at 1 MB.", 413);
  return { bytes, type: encoded.headers.get("content-type") };
}

/**
 * The app's backend. It has no URL: `fetch()` can't reach it, so a URL that
 * came from anywhere (a link, a message, another site) never becomes a call
 * to it. Paths name a LiveWorker and what to send it:
 *
 *   /whoami
 *   /actors                    GET: the user's LiveWorkers; POST /actors/<Class>: a new one
 *   /actor/<id>/<path>         one LiveWorker
 */
/** The platform's headers on a direct answer, which the shell hears and the app's code doesn't (app-direct.ts exposes them). */
const PLATFORM_HEADERS = ["x-alto-role", "x-alto-ai-refused", "x-alto-ai-since"];

/**
 * One of the app's own calls (backend.fetch's data): straight to the host it reaches (callTarget) with the app's token from it.
 * The shell hears only what it shows the person (the access the answer says, an AI call it refused), and the same
 * sheets show for what the person can act on. Rejects with a CloudError when there is no host to ask ("no-broker"),
 * the host wants the person first, or the page's host isn't the file's ("wrong-host").
 */
async function ownCall(path: string, init: { method: string; headers: Headers; body?: ArrayBuffer; signal?: AbortSignal | null }): Promise<Response> {
  const h = await getHello();
  if (await shellIsHome(h, path)) return portCall(path, init.method, init.headers, init.body, init.signal);
  const res = await directBackend(h, path).then((b) => directFetch(b, path, init)).catch((e: unknown) => signInFirst(h, path, e));
  const err = res.ok ? undefined : await errorOf(res.clone());
  if (!h.site) {
    void bridge()
      .then((pt) =>
        pt.postMessage({
          op: "seen",
          path,
          status: res.status,
          ...(err ? { error: err.code } : {}),
          ...Object.fromEntries(PLATFORM_HEADERS.flatMap((k) => (res.headers.has(k) ? [[k, res.headers.get(k)]] : []))),
        }),
      )
      .catch(() => {});
  }
  if (err) explain(err, liveWorkerPathOf(path));
  if (!PLATFORM_HEADERS.some((k) => res.headers.has(k))) return res;
  const headers = new Headers(res.headers);
  for (const k of PLATFORM_HEADERS) headers.delete(k);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

/** An own call that got no token, thrown on; signed out of the shell's own host, with the shell's sheet and its Sign in. */
function signInFirst(h: Hello, path: string, e: unknown): never {
  if (e instanceof CloudError && e.code === "login_required" && !h.site && callTarget(h, path, parentOrigin())?.host === hostOrigin(parentOrigin())) explain(new CloudError("signed-out", e.message, 401), liveWorkerPathOf(path));
  throw e;
}

export const backend = {
  /**
   * Sends a request to the backend; resolves to its streamed response, whatever its status. The app's data (a file's
   * own routes, /server/…, /whoami) goes straight from this app's origin to the host the file is on, with this app's
   * own token (backend.token()), so Alto's shell never carries it; Alto's controls (/actors, /trash, a file's _info,
   * people, room and upgrade, and what only the shell does) go through the shell. Rejects with a CloudError when there
   * is no host to ask ("no-broker": nobody is signed in, with Alto's Sign in sheet), the host wants the person first
   * ("login_required", "consent_required"), or the page's host isn't the file's ("wrong-host").
   */
  async fetch(input: string | Request, init: RequestInit = {}): Promise<Response> {
    const path = backendPath(input);
    const req = typeof input === "string" ? undefined : input;
    const method = (init.method ?? req?.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers ?? req?.headers);
    const signal = init.signal ?? req?.signal;
    signal?.throwIfAborted();
    const encoded = await bodyBytes(
      init.body !== undefined ? init.body : req && !["GET", "HEAD"].includes(method) ? req.body : undefined,
      signal,
    );
    const body = encoded.bytes;
    if (encoded.type && !headers.has("content-type")) headers.set("content-type", encoded.type);
    // The app's data goes straight to its file's host with its own token: the shell never carries it. Only Alto's
    // controls (its files, who is on one, its room and build) go through the shell.
    if (!controlCall(path, method)) return ownCall(path, { method, headers, ...(body && method !== "GET" && method !== "HEAD" ? { body } : {}), signal });
    return portCall(path, method, headers, body, signal);
  },

  /**
   * A WebSocket to the backend, straight from the app's origin with its own token (backend.connect): the shell never
   * carries it. Live connections reach files in the Alto cloud; another host answers whether it takes them. A host
   * whose own page is the shell (shellIsHome) carries no sockets: "unsupported", and the app uses its HTTP transport.
   */
  async connect(path: string, protocols: string | string[] = []): Promise<WebSocket> {
    const p = backendPath(path);
    const h = await getHello();
    if (await shellIsHome(h, p)) throw new CloudError("unsupported", "This app's host carries no live connections.");
    return directBackend(h, p).then((b) => directSocket(b, p, typeof protocols === "string" ? [protocols] : protocols)).catch((e: unknown) => signInFirst(h, p, e));
  },

  /** This app's own token from its file's host (backend.token): `{ token, expires_in }`. */
  token: (): Promise<{ token: string; expires_in: number }> => dbatToken(),

};

/** One call over the shell's port: Alto's controls, and the app's data on a host whose own page is the shell (shellIsHome). */
async function portCall(path: string, method: string, headers: Headers, body: ArrayBuffer | undefined, signal: AbortSignal | null | undefined): Promise<Response> {
  const pt = await bridge();
  // Cancelled while the body was read or the bridge opened: nothing is sent. From here to the post, no await.
  signal?.throwIfAborted();
  const id = ++nextId;
  return new Promise<Response>((resolve, reject) => {
    pending.set(id, { head: resolve, fail: reject });
    signal?.addEventListener(
      "abort",
      () => {
        const p = pending.get(id);
        pending.delete(id);
        pt.postMessage({ op: "abort", id });
        const reason = signal.reason ?? new DOMException("Aborted", "AbortError");
        if (p?.fail) p.fail(reason);
        else {
          try {
            p?.stream?.error(reason);
          } catch {
            /* already closed */
          }
        }
      },
      { once: true },
    );
    pt.postMessage({ op: "fetch", id, method, path, headers: [...headers], body }, body ? [body] : []);
  });
}

type Init = RequestInit & { json?: unknown };

async function errorOf(res: Response): Promise<CloudError | undefined> {
  try {
    const b = (await res.json()) as { error?: string; message?: string } & Record<string, unknown>;
    if (typeof b.error === "string") return new CloudError(b.error, b.message ?? b.error, res.status, b);
  } catch {
    /* not JSON */
  }
  return undefined;
}

/** The LiveWorker a share link opened this app on, and the link's key, as the shell passes them. */
function launchLinkOnce(): { actor: string; key: string } | undefined {
  if (typeof location === "undefined") return undefined;
  const m = /^#alto-actor=([^&]+)&k=([A-Za-z0-9_-]+)$/.exec(location.hash);
  if (!m) return undefined;
  history.replaceState(history.state, "", location.pathname + location.search);
  return { actor: decodeURIComponent(m[1]), key: m[2] };
}

// --- LiveWorkers (apps/examples/gallery/api/frame-protocol.md, "Backend & live files")
//
// An actor is one instance of a class the manifest lists in alto.actors,
// with its own state, addressed by an id. The app asks for one; Alto puts
// it on the user's default host (the Alto cloud, or a backend they signed
// in to). The id names that host, so the app keeps it and never needs to know.

export type LiveWorkerRole = "owner" | "editor" | "viewer";

export interface LiveWorkerEntry {
  id: string;
  /** The LiveWorker's class, as alto.actors names it. */
  name: string;
  /** The signed-in user's role in it. */
  role: LiveWorkerRole;
  /** Opens the app on this LiveWorker, for people who hold a role in it. */
  url?: string;
}

export interface LiveWorkerInfo {
  id: string;
  className: string;
  owner: string;
  isOwner: boolean;
  /** The signed-in user's roles here. */
  roles: LiveWorkerRole[];
  /** The owner sees every grant: user → role. */
  grants?: Record<string, "editor" | "viewer">;
  running?: { version: string; build?: number; hash: string };
  /** A newer build a member asked for, waiting for the owner, and the hosts it may reach that the running one may not. */
  pending?: { version: string; build?: number; hash: string; by: string; denied: boolean; reaches?: string[] };
  /**
   * Open to the web (alto.requestOpenWeb()): since when, and `url`, the file's address plus ".git", where git's smart
   * HTTP reaches it from anywhere (no url while the file has no address yet); else null.
   */
  openWeb?: { url?: string; since: number } | null;
  /**
   * Its address (https://<host>/<owner's handle>/<folders>/<name>), for whoever may open it: what a CLI or an agent
   * names the file by (alto.cliLine). It changes when the file is renamed or moved. None while it has none.
   */
  address?: string;
  /**
   * The room its blobs have (LiveWorker.blobs): `bytes` and `blobs` (how many) now, and `most`, the most bytes its
   * host gives one file (alto.requestStorage asks for more, up to it). Null on a host that keeps no blobs.
   */
  storage?: { bytes: number; blobs: number; most: number } | null;
  /**
   * What its host does that one from before didn't: "file-fetch", it takes and makes calls between files of an app
   * (env.alto.files.fetch). Absent on a host from before any.
   */
  features?: string[];
}

/** A person in a LiveWorker, to show: never an email. */
export interface LiveWorkerProfile {
  id: string;
  role: LiveWorkerRole;
  name?: string;
  image?: string;
}

async function liveWorkerJson<T>(path: string, init: Init = {}): Promise<T> {
  const headers = new Headers(init.headers);
  let body = init.body;
  if (init.json !== undefined) {
    body = JSON.stringify(init.json);
    headers.set("content-type", "application/json");
  }
  const { json: _, ...rest } = init;
  const res = await backend.fetch(path, { ...rest, headers, body });
  if (!res.ok) {
    const err = (await errorOf(res)) ?? new CloudError("error", `Something went wrong (${res.status}). Try again.`, res.status, { path });
    explain(err, liveWorkerPathOf(path));
    throw err;
  }
  return (await res.json()) as T;
}

/** A connection to one LiveWorker: RPC and fetch, each with the user's claims. A socket is backend.connect(`${path}/…`). */
export class LiveWorker {
  readonly path: string;
  /** The signed-in user's roles, as of open(). */
  roles: LiveWorkerRole[] = [];
  readonly id: string;
  constructor(id: string) {
    this.id = id;
    this.path = `/actor/${encodeURIComponent(id)}`;
  }

  /** backend.fetch() to the LiveWorker's own fetch handler, at `sub` under it. Problems the user can act on get the SDK's sheets. */
  async fetch(sub = "/", init: RequestInit = {}): Promise<Response> {
    const res = await backend.fetch(this.path + (sub.startsWith("/") ? sub : `/${sub}`).replace(/^\/$/, ""), init);
    if (!res.ok) {
      const err = await errorOf(res.clone());
      if (err) explain(err, this.path);
    }
    return res;
  }

  /**
   * Experimental. Where this file's sign-in to the provider `client` describes stands, as a snapshot whose shape is the
   * next step (OAuthState): needs-client, signed-out (signIn()) or signed-in. Its actions answer the next snapshot. The
   * calls go to the file's host from this app's origin with its own token, never through Alto's shell; the provider's
   * code goes to the host and on to the file's backend, never to this page. Reading it is for anyone who may call the
   * file; the actions are its owner's. Rejects with a CloudError, "unsupported" on a host without it.
   */
  async oauth<C extends OAuthClient>(client: C): Promise<OAuthState<C>> {
    const def = { ...client, scopes: [...client.scopes] };
    const call = async (op: string, input?: unknown) => {
      const res = await backend.fetch(`${this.path}/_oauth`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op, client: def, ...(input !== undefined ? { input } : {}) }) });
      if (res.ok) return res.json();
      const err = (await errorOf(res)) ?? new CloudError("error", `The sign-in call failed (${res.status}).`, res.status);
      throw err.code === "not-found" ? new CloudError("unsupported", "This file's host has no sign-in for apps.", res.status) : err;
    };
    return oauthSnapshot<C>({ call, redirect: signInRedirect }, await call("state"));
  }

  /** Calls a method of the LiveWorker's class. Throws CloudError on failure. */
  async call<T = unknown>(method: string, ...args: unknown[]): Promise<T> {
    return (await liveWorkerJson<{ result: T }>(`${this.path}/_rpc`, { method: "POST", json: { method, args } })).result;
  }

  /**
   * The owner and members to show: [{ id, role, name?, image? }]. `name` and
   * `image` (an https avatar URL) come from each person's assistant-ui
   * account; someone who never signed in to Alto, or hasn't said yes to this app knowing them, has only id and role.
   * An id is the person's in this app alone.
   * The backend reads the same list with env.alto.profiles(). Cloud LiveWorkers only.
   */
  async profiles(): Promise<LiveWorkerProfile[]> {
    return (await liveWorkerJson<{ profiles: LiveWorkerProfile[] }>(`${this.path}/_profiles`)).profiles;
  }

  /** Owner, roles, the build it runs. Shows the owner a newer build a member asked for (Approve / Deny). */
  async info(): Promise<LiveWorkerInfo> {
    const info = await liveWorkerJson<LiveWorkerInfo>(`${this.path}/_info`);
    this.roles = info.roles;
    const p = info.pending;
    if (info.isOwner && p && !p.denied) {
      const decide = (approve: boolean) => decideUpgrade(this.path, approve);
      // The same words as explain()'s sheet for this decision.
      const { title, text } = upgradeSheet(appName, "upgrade-pending", "", {
        canApprove: true,
        running: info.running?.version,
        runningBuild: info.running?.build,
        requested: p.version,
        requestedBuild: p.build,
        reaches: p.reaches,
      });
      showSheet({
        title,
        text,
        dismissable: false,
        actions: [
          { label: "Deny", run: () => decide(false) },
          { label: "Approve", primary: true, run: () => decide(true) },
        ],
      });
    }
    return info;
  }
}

const liveWorkers = {
  /**
   * A new LiveWorker of class `name`, owned by the user, on their default host.
   * `host` says where it went: "cloud" or the host's name.
   */
  create(name: string) {
    return liveWorkerJson<LiveWorkerEntry & { url: string; host: string }>(`/actors/${encodeURIComponent(name)}`, { method: "POST" });
  },
  /**
   * A connection to a LiveWorker the user holds a role in. Rejects with "not-member" otherwise. A share link that
   * launched this app on `id` is joined first, so opening the file's actor works for someone new to it.
   */
  async open(id: string): Promise<LiveWorker> {
    if (launchLink && launchLink.actor === id) return (await liveWorkers.launched())!;
    const a = new LiveWorker(id);
    await a.info();
    opened.add(id);
    return a;
  },
  /** The LiveWorkers the user owns or holds a role in, on every host. */
  async list(): Promise<LiveWorkerEntry[]> {
    return (await liveWorkerJson<{ actors: LiveWorkerEntry[] }>("/actors")).actors;
  },
  /**
   * Owner only: takes `user`'s role in LiveWorker `id` away (a pending invite of theirs is withdrawn). A share link
   * doesn't let them back in. Works from the app's page and its server alike: taking access away is the app's to do;
   * adding someone is the person's, in Alto's Share sheet (`alto.share(id)`).
   */
  async revoke(id: string, user: string): Promise<void> {
    await liveWorkerJson(`${new LiveWorker(id).path}/_members`, { method: "DELETE", json: { user } });
  },
  /**
   * The LiveWorker a share link opened this app on, once joined (the person said yes to the link in Alto, which
   * joined it; this asks once per launch). Undefined when the app was not opened from one.
   */
  async launched(): Promise<LiveWorker | undefined> {
    const l = launchLink;
    if (!l) return undefined;
    // One join for the link, however many open() it: the link is spent once the join succeeds, or once the file
    // refuses it for good (a 4xx: revoked, expired, removed). A join that failed otherwise is tried again next time.
    joining ??= (async () => {
      const a = new LiveWorker(l.actor);
      try {
        await liveWorkerJson(`${a.path}/_join`, { method: "POST", json: { key: l.key } });
      } catch (e) {
        const status = (e as { status?: unknown }).status;
        if (typeof status === "number" && status >= 400 && status < 500 && status !== 429) launchLink = undefined;
        joining = undefined;
        throw e;
      }
      launchLink = undefined;
      await a.info();
      return a;
    })();
    return joining;
  },
};

/**
 * Shares LiveWorker `id`: opens Alto's Share sheet for it, the people on it with their role and the link each joined
 * by, and, for its owner, inviting people and the share links (new, copy, revoke). The same sheet for every app;
 * resolves once it is shown. `id` is one of this app's files; with none, it is the file this frame runs, and for one
 * still on this device (nobody signed in, or no host yet) the sheet says it can't be shared yet and offers to sign in.
 * Call it from the person's click or key press in the app, within a few seconds of it: without one it rejects with code
 * "needs-user-gesture" and nothing opens.
 */
async function share(id?: string): Promise<void> {
  await ask("alto:share-sheet", id ? { actor: id } : {});
}

/**
 * What Alto tells the page when the person's role in a LiveWorker changed: their new role (granted, or changed by
 * its owner), or null once they lost access (revoked, or they left on another device).
 */
export interface AccessChange {
  actor: string;
  role: LiveWorkerRole | null;
}

/**
 * Calls `fn` when Alto finds the signed-in person's role in a LiveWorker
 * changed: an answer from it, to this page's calls, says a role other than
 * the last one did. A role change ends their connections to it: a page
 * holding an event stream hears the new role when it redials, and a page
 * holding only a WebSocket on its next fetch or RPC call. Returns an
 * unsubscribe.
 */
function onAccess(fn: (change: AccessChange) => void): () => void {
  const origin = parentOrigin();
  const listener = (e: MessageEvent) => {
    if (!fromShell(e, origin)) return;
    const d = e.data as { type?: unknown; actor?: unknown; role?: unknown } | null;
    if (d?.type !== "alto:access" || typeof d.actor !== "string") return;
    fn({ actor: d.actor, role: d.role === "owner" || d.role === "editor" || d.role === "viewer" ? d.role : null });
  };
  addEventListener("message", listener);
  return () => removeEventListener("message", listener);
}

// --- Shared by link: a live file whose data lives in the Alto cloud
//
// No owner and no sign-in: the file's link (/f/<id>#k=<key>) is the
// capability, and anyone who has it can open and edit the file. The data is
// one text value in the app's own format; a write replaces it and the last
// one wins. The shell holds the connection and the key. The cloud says when it
// stored each text (LiveText.at), on its own clock.

export type LiveTextStatus =
  | { state: "connecting" }
  | { state: "live"; peers: number }
  | { state: "offline"; message: string }
  | { state: "error"; code: string; message: string };

/** The text of the live file this frame runs, when it is shared by link (alto.liveText()). */
export class LiveText {
  /** The link that opens this file, to copy and send. */
  readonly url: string;
  #port: MessagePort;
  #data: string | undefined;
  #at: number | undefined;
  /** The newest local write the cloud hasn't confirmed. */
  #pending: string | undefined;
  #sent = 0;
  #acked = 0;
  #first: Promise<string>;
  #resolveFirst!: (data: string) => void;
  #changeFns = new Set<(data: string) => void>();
  #statusFns = new Set<(s: LiveTextStatus) => void>();
  #status: LiveTextStatus = { state: "connecting" };

  /** @internal */
  constructor(port: MessagePort, url: string) {
    this.url = url;
    this.#port = port;
    this.#first = new Promise((r) => (this.#resolveFirst = r));
    port.onmessage = (e) => this.#onMessage(e.data as Record<string, unknown>);
    port.start();
  }

  /** The file's text as this frame last saw it; undefined until loaded(). */
  get data(): string | undefined {
    return this.#data;
  }
  get status(): LiveTextStatus {
    return this.#status;
  }

  /**
   * When the cloud stored the text loaded() or onChange last gave (ms, the cloud's clock): later for each write, and
   * the same for everyone. Whoever has the link writes the text, so a time kept in it can say anything; a time in it
   * past this one is false, and an app holds its times to it. Undefined until loaded(), or from a cloud that doesn't
   * say.
   */
  get at(): number | undefined {
    return this.#at;
  }

  /** Resolves with the file's text once the cloud has sent it. */
  loaded(): Promise<string> {
    return this.#first;
  }

  /** Runs `fn` with the text whenever someone else changed the file. */
  onChange(fn: (data: string) => void): () => void {
    this.#changeFns.add(fn);
    return () => void this.#changeFns.delete(fn);
  }

  /** Runs `fn` when the connection changes (connecting, live with N people, offline). */
  onStatus(fn: (s: LiveTextStatus) => void): () => void {
    this.#statusFns.add(fn);
    return () => void this.#statusFns.delete(fn);
  }

  /** Replaces the file's text for everyone. Resent after a reconnect until the cloud confirms it. */
  save(data: string) {
    this.#data = data;
    this.#pending = data;
    this.#put(data);
  }

  /** True while a local write is not yet in the cloud. */
  get saving(): boolean {
    return this.#pending !== undefined;
  }

  close() {
    this.#port.postMessage({ t: "close" });
    this.#port.close();
  }

  #put(data: string) {
    this.#sent++;
    this.#port.postMessage({ t: "put", data });
  }

  #setStatus(s: LiveTextStatus) {
    this.#status = s;
    for (const fn of this.#statusFns) fn(s);
  }

  #changed(data: string, at: unknown) {
    if (data === this.#data) return;
    this.#at = typeof at === "number" ? at : undefined;
    this.#data = data;
    for (const fn of this.#changeFns) fn(data);
  }

  #onMessage(m: Record<string, unknown>) {
    switch (m.t) {
      case "welcome": {
        // A new connection: what was sent before may be lost.
        this.#sent = this.#acked = 0;
        const data = m.data as string;
        const first = this.#data === undefined;
        if (this.#pending !== undefined && this.#pending !== data) this.#put(this.#pending);
        else {
          this.#pending = undefined;
          if (first) (this.#data = data), (this.#at = typeof m.at === "number" ? m.at : undefined);
          else this.#changed(data, m.at);
        }
        this.#setStatus({ state: "live", peers: m.peers as number });
        if (first) this.#resolveFirst(this.#data ?? data);
        break;
      }
      case "ack":
        if (++this.#acked >= this.#sent) this.#pending = undefined;
        break;
      case "data":
        // A write that reached the cloud before ours: ours replaces it.
        if (this.#pending === undefined) this.#changed(m.data as string, m.at);
        break;
      case "peers":
        if (this.#status.state === "live") this.#setStatus({ state: "live", peers: m.peers as number });
        break;
      case "error":
        // A save refused (too big, not understood) is answered too: it won't come back as an ack.
        if ((m.code === "too-big" || m.code === "bad-message") && ++this.#acked >= this.#sent) this.#pending = undefined;
        if (m.code === "offline") this.#setStatus({ state: "offline", message: String(m.message) });
        else this.#setStatus({ state: "error", code: String(m.code), message: String(m.message) });
        break;
    }
  }
}

async function liveText(): Promise<LiveText | undefined> {
  const channel = new MessageChannel();
  try {
    const r = await ask<{ url: string }>("alto:live-file", {}, 20_000, [channel.port2]);
    return new LiveText(channel.port1, r.url);
  } catch (e) {
    channel.port1.close();
    if (e instanceof CloudError && e.code === "not-live") return undefined;
    throw e;
  }
}

/**
 * Moves the file this frame runs to the Alto cloud as a live file holding
 * `data` (text, at most 512 KB), and returns its link. Anyone with the link
 * opens the file and edits it live; no sign-in. Already live: its link.
 * Afterwards alto.liveText() connects to it.
 */
async function shareFile(data: string): Promise<{ url: string; created: boolean }> {
  return ask<{ url: string; created: boolean }>("alto:share-file", { data }, 30_000);
}

// --- Shell capabilities: permissions, AI, voice (workers/dashboard/src/lib/capabilities)
//
// The app asks for a capability type; the shell picks the provider the user
// set up (their own key, a device model, later a gateway), holds the keys
// and the microphone, and asks the user once per app.

/**
 * "clipboard" is reading the clipboard, for an app whose manifest declares "clipboard-read" (alto.permissions): once
 * granted, the app's frame may read it from its next launch, which alto.restart() brings on.
 */
export type Capability = "ai" | "microphone" | "github" | "atproto" | "clipboard" | "local-network";
export type PermissionState = "granted" | "denied" | "prompt";

/** A port to the shell for one AI call or voice session. */
function shellPort(type: string): MessagePort {
  if (window.parent === window) throw new CloudError("no-shell", "Open this app from Alto.");
  const ch = new MessageChannel();
  window.parent.postMessage({ type }, parentOrigin() ?? "*", [ch.port2]);
  ch.port1.start();
  return ch.port1;
}

function postPlain(port: MessagePort, msg: unknown) {
  try {
    port.postMessage(msg);
  } catch {
    // Functions or class instances in the options: send their JSON form.
    port.postMessage(JSON.parse(JSON.stringify(msg)));
  }
}

const capError = (e: { code?: string; message?: string }) => new CloudError(e.code ?? "error", e.message ?? "The call failed.");

export type StreamPart = { type: string; [k: string]: unknown };

/**
 * One AI call to the shell (the "alto:ai" port): AI SDK LanguageModelV4
 * call options in (prompt, tools, maxOutputTokens…; no headers or signal),
 * its stream parts out. `model` is a hint: the provider the user set up
 * decides. Errors with code "not-configured" mean no AI is set up; offer
 * alto.openSettings().
 */
export function aiCall(options: Record<string, unknown>, model?: string, signal?: AbortSignal): ReadableStream<StreamPart> {
  const port = shellPort("alto:ai");
  let ended = false;
  const stop = () => {
    if (ended) return;
    ended = true;
    signal?.removeEventListener("abort", onAbort);
    postPlain(port, { op: "abort" });
    port.close();
  };
  let onAbort = () => {};
  return new ReadableStream<StreamPart>({
    start(controller) {
      // An abort ends the stream with the signal's reason, so a reader that doesn't cancel itself isn't left waiting.
      onAbort = () => {
        if (ended) return;
        stop();
        controller.error(signal?.reason);
      };
      if (signal?.aborted) {
        ended = true;
        port.close();
        controller.error(signal.reason);
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      const finish = () => {
        ended = true;
        signal?.removeEventListener("abort", onAbort);
        port.close();
      };
      port.onmessage = (e: MessageEvent) => {
        if (ended) return;
        const d = e.data as { part?: StreamPart; done?: boolean; error?: { code?: string; message?: string } };
        if (d.part) {
          const p = d.part;
          controller.enqueue(p.type === "error" ? { type: "error", error: capError(p.error as { code?: string; message?: string }) } : p);
        } else if (d.done) {
          finish();
          controller.close();
        } else if (d.error) {
          finish();
          controller.error(capError(d.error));
        }
      };
      postPlain(port, { op: "stream", model, options });
    },
    cancel: stop,
  });
}


export type VoiceEvent =
  | { event: "listening"; provider: string; onDevice: boolean; downloading?: boolean }
  | { event: "level"; level: number }
  | { event: "partial"; text: string; start: number }
  | { event: "final"; text: string; start: number; end: number; speaker?: number }
  | { event: "error"; code: string; message: string }
  | { event: "end" };

/**
 * Live transcription. The shell holds the mic and the provider; the app gets
 * text. Times are seconds since listening started. Ends with an "end" event
 * (after an "error" one when it failed).
 */
function transcribe(
  options: { language?: string; keyterms?: string[] },
  onEvent: (e: VoiceEvent) => void,
): { stop(): void; ended: Promise<void> } {
  let port: MessagePort;
  try {
    port = shellPort("alto:voice");
  } catch (e) {
    const err = e as CloudError;
    queueMicrotask(() => {
      onEvent({ event: "error", code: err.code, message: err.message });
      onEvent({ event: "end" });
    });
    return { stop() {}, ended: Promise.resolve() };
  }
  const ended = new Promise<void>((resolve) => {
    port.onmessage = (e: MessageEvent) => {
      const ev = e.data as VoiceEvent;
      onEvent(ev);
      if (ev.event === "end") {
        port.close();
        resolve();
      }
    };
  });
  postPlain(port, { op: "start", options });
  return { stop: () => postPlain(port, { op: "stop" }), ended };
}

const permissions = {
  /** The grant now: "prompt" until the user has answered. */
  async query(cap: Capability): Promise<PermissionState> {
    return (await ask<{ state: PermissionState }>("alto:permission", { cap })).state;
  },
  /** Asks the user (the shell's prompt) if they never have; the answer is remembered per app. */
  async request(cap: Capability): Promise<PermissionState> {
    return (await ask<{ state: PermissionState }>("alto:permission", { cap, request: true }, PERSON_MS)).state;
  },
};

// --- Connections (apps/examples/gallery/api/frame-protocol.md, "Connections, sign-in & DBAT")
//
// The person's accounts at other services, held by Alto: GitHub and their Atmosphere account ("atproto", to publish
// records), each connected once in Alto Settings, and servers they choose (an MCP server, an
// API), connected in Alto's own dialog when the app asks. The app sends requests without
// credentials and Alto adds the token or key on the way out, only to the connection's own server. The app never
// sees one. Declared in the manifest: alto.connections { github: { scopes }, atproto: { scopes }, custom: true }.

export interface ConnectionInit {
  method?: string;
  /** Alto sets authorization itself; an app's own, and its cookies, are dropped. */
  headers?: Record<string, string> | Headers;
  /** A string, or an object sent as JSON. */
  body?: string | Record<string, unknown> | null;
}

/** A connection the app may use: never a credential. */
export interface Connection {
  /** What fetch takes: "github", "atproto", or a custom connection's id. */
  id: string;
  /** "github", "atproto" or "custom". */
  provider: string;
  /** Who it is connected as (a GitHub login, an Atmosphere handle), or the name it was added with. */
  label: string;
  /** The scopes the app may use (GitHub's "read", "write"; atproto's "repo:<collection>"); none for a custom connection. */
  scopes: string[];
  /** A custom connection's address, or the server the person's Atmosphere account is on: where its fetches go. */
  url?: string;
}

/**
 * One request through a connection, to a full https URL on its own server: connections.fetch("github",
 * "https://api.github.com/user") answers a Response. Bodies are text, up to 8 MB; redirects come back as they are.
 * Throws a CloudError when Alto won't make the call: "not-found" (no such connection for this app: never added, or
 * the person removed it), "host" (a URL that isn't the connection's server), "not-declared", "not-connected",
 * "reconnect", "bad-request", and for GitHub and atproto "denied" and "scope".
 */
async function connectionFetch(id: string, url: string, init: ConnectionInit = {}): Promise<Response> {
  const headers: Record<string, string> = {};
  if (init.headers) new Headers(init.headers).forEach((v, k) => (headers[k] = v));
  const body = init.body === undefined || init.body === null ? null : typeof init.body === "string" ? init.body : JSON.stringify(init.body);
  const { answer } = await ask<{ answer: { status: number; headers: Record<string, string>; body: string } }>(
    "alto:connections",
    { op: "fetch", connection: id, request: { method: init.method ?? "GET", url, headers, body } },
    10 * 60_000,
  );
  const empty = answer.status === 204 || answer.status === 205 || answer.status === 304 || (init.method ?? "GET").toUpperCase() === "HEAD";
  return new Response(empty ? null : answer.body, { status: answer.status, headers: answer.headers });
}

const connections = {
  /**
   * Asks the person to connect this app to the server at `url`, in Alto's own dialog: they sign in at the server
   * (MCP's OAuth) or type a key there, never into the app's page. Answers the new connection's { id }; throws
   * "denied" when they don't, and "rate-limited", with no dialog, past 5 of what the app asks Alto to show in 10
   * seconds. `liveWorker`: the file whose LiveWorker is to use it (env.alto.connections), for the file's owner and
   * editors; by default the file this page runs.
   */
  async add(input: { url: string; label?: string; liveWorker?: string }): Promise<{ id: string }> {
    return (await ask<{ connection: { id: string } }>("alto:connections", { op: "add", url: input.url, label: input.label, liveWorker: input.liveWorker }, PERSON_MS)).connection;
  },
  /** The connections this app may use now: GitHub and atproto once the person connected each and allowed the app, and the ones they added for it. */
  async list(): Promise<Connection[]> {
    return (await ask<{ connections: Connection[] }>("alto:connections", { op: "list" })).connections;
  },
  fetch: connectionFetch,
  /** Removes a connection the person added for this app: Alto forgets its key or sign-in. False when there was none. */
  async remove(id: string): Promise<boolean> {
    return (await ask<{ removed: boolean }>("alto:connections", { op: "remove", connection: id })).removed;
  },
};

// --- GitHub: the "github" connection (apps/examples/gallery/api/frame-protocol.md, "Connections, sign-in & DBAT")

const GITHUB_API = "https://api.github.com";

/**
 * GitHub's REST or GraphQL API as the person: github.fetch("/repos/o/r/pulls/1") is connections.fetch("github",
 * "https://api.github.com/repos/o/r/pulls/1"). The first call asks the person (Alto's prompt); "not-connected" makes
 * Alto offer Connect GitHub itself.
 */
const githubFetch = (path: string, init: ConnectionInit = {}): Promise<Response> => connectionFetch("github", path.startsWith("/") ? `${GITHUB_API}${path}` : path, init);

const GITHUB_PERMISSIONS = ["admin", "maintain", "push", "triage", "pull"] as const;
export type GithubPermission = "admin" | "maintain" | "write" | "triage" | "read";

/**
 * The person's access to owner/repo on GitHub: "admin", "maintain", "write", "triage", "read", or null when GitHub
 * shows them none (a private repository they can't see, one that doesn't exist or moved).
 */
async function githubPermission(owner: string, repo: string): Promise<GithubPermission | null> {
  const res = await githubFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`);
  if (res.status !== 200) {
    if ([301, 302, 307, 403, 404].includes(res.status)) return null;
    throw new CloudError("github", `GitHub answered ${res.status} for ${owner}/${repo}.`, res.status);
  }
  const r = (await res.json()) as { full_name?: string; permissions?: Record<string, boolean> };
  if ((r.full_name ?? "").toLowerCase() !== `${owner}/${repo}`.toLowerCase()) return null;
  const top = GITHUB_PERMISSIONS.find((k) => r.permissions?.[k] === true);
  return top === "push" ? "write" : top === "pull" ? "read" : (top ?? null);
}

const github = { fetch: githubFetch, permission: githubPermission };

// Agent sessions for the file this frame runs (alto.agents, the "agents" entry of alto.apis): the person's sessions on
// their computers, as the shell answers for them. The app sees only sessions with its file open, never a computer's
// id, a folder, a token or what the agent did; Alto's own sheet picks the computer, the agent and the folder.

/** One of the person's agent sessions that has this frame's file open. */
export interface AgentSession {
  id: string;
  /** Its name, as Agents shows it. */
  name: string;
  /** The computer its agent runs on and the agent, as people call them ("Mac mini", "Claude Code", "Codex"); "" for neither. */
  host: string;
  provider: string;
  /** "offline": Alto hasn't reached its computer for half a minute or more, where the agent may go on. What it does comes back with the computer. */
  state: "starting" | "working" | "idle" | "offline" | "ended" | "error";
  /** This app started it, from this file: the only kind it may end. */
  startedHere: boolean;
}

/** The LiveWorkers this page opened (liveWorkers.open): alto.agents names the one, in a frame that runs no file. */
const opened = new Set<string>();
/**
 * The file an alto.agents call is for, as the page names it: the one LiveWorker it opened. The shell takes it only in
 * a frame that runs no file (alto dev's), and only when it is this app's; a frame on a file always means that file.
 */
const pageFile = (): { file?: string } => (opened.size === 1 ? { file: [...opened][0]! } : {});

/** alto.agents.watch's listeners, and the sessions they heard last, by id. */
const agentWatchers = new Set<(s: AgentSession) => void>();
let watchedAgents = new Map<string, AgentSession>();

/** The sessions as they are now: each listener hears each one that differs from the last heard, and each gone as ended. */
function heardAgents(sessions: AgentSession[]) {
  const now = new Map(sessions.map((s) => [s.id, s]));
  const changed = [
    ...sessions.filter((s) => JSON.stringify(watchedAgents.get(s.id)) !== JSON.stringify(s)),
    ...[...watchedAgents.values()].filter((s) => !now.has(s.id)).map((s) => ({ ...s, state: "ended" as const })),
  ];
  watchedAgents = now;
  for (const s of changed) for (const fn of [...agentWatchers]) fn(s);
}

function onAgentsMessage(e: MessageEvent) {
  const d = e.data as { type?: unknown; sessions?: unknown } | null;
  if (fromShell(e) && d?.type === "alto:agents" && Array.isArray(d.sessions)) heardAgents(d.sessions as AgentSession[]);
}

/**
 * The shell's watch, for the first listener: its answer is the sessions now (it may wait on the person's Allow), then it
 * posts them as they change.
 */
function startWatchingAgents() {
  addEventListener("message", onAgentsMessage);
  ask<{ sessions: AgentSession[] }>("alto:agents-watch", pageFile(), PERSON_MS).then(
    ({ sessions }) => agentWatchers.size && heardAgents(sessions),
    (e: unknown) => console.warn("alto.agents.watch:", e),
  );
}

function stopWatchingAgents() {
  removeEventListener("message", onAgentsMessage);
  watchedAgents = new Map();
  void ask("alto:agents-unwatch", pageFile()).catch(() => {});
}

/** A line a draft logged (alto.drafts.logs): `level` "system" is Alto's own word, such as that it started again. */
type DraftLog = { seq: number; level: "log" | "info" | "warn" | "error" | "debug" | "system"; text: string };

// Drafts: apps the person's assistant makes for them (alto.drafts, the "drafts" entry of alto.apis). For now it is for the
// app that holds the assistant role alone (alto.roles): any other's call rejects with CloudError "not-assistant", whose
// message says what the person can do. Alto keeps them on this device beside the person's own, runs each on an origin of
// its own, and asks the person for what it uses, naming this app.
// Versions, and what a draft is about, are this app's to keep.
const drafts = {
  /**
   * Makes a draft named `name` of `files`: text by path, "/index.html" its page. Plain HTML, CSS and ES modules, which run
   * with no build step. It shows at once while the person is looking at this page.
   * Resolves to its id: keep it, as nothing lists them. Rejects with CloudError "not-assistant", "too-big" (5 MB a
   * file, 32 MB together), "too-many" (50 drafts of this app's here).
   */
  async create(name: string, files: Record<string, string>): Promise<string> {
    return (await ask<{ draft: string }>("alto:drafts-create", { name, files }, PERSON_MS)).draft;
  },
  /**
   * Its files now, which the person may have changed. Like every call on a draft, it rejects with CloudError "no-draft"
   * for one this app neither made nor was let into, one the person deleted, and one made in another browser.
   */
  async read(id: string): Promise<Record<string, string>> {
    return (await ask<{ files: Record<string, string> }>("alto:drafts-read", { draft: id }, PERSON_MS)).files;
  },
  /** Writes these files, null deleting one: all of them or, when it rejects, none. A draft that runs starts again, once. What is on Home stays as it is. */
  async write(id: string, files: Record<string, string | null>): Promise<void> {
    await ask("alto:drafts-write", { draft: id, files }, PERSON_MS);
  },
  /** Shows it. Only from the person's click or key press in this app: else CloudError "needs-user-gesture". */
  async open(id: string): Promise<void> {
    await ask("alto:drafts-open", { draft: id }, PERSON_MS);
  },
  /** What it logged after the line `since` (its seq), oldest first, uncaught errors too. CloudError "not-running" while it isn't open in this window. */
  async logs(id: string, since = 0): Promise<DraftLog[]> {
    return (await ask<{ logs: DraftLog[] }>("alto:drafts-logs", { draft: id, since }, PERSON_MS)).logs;
  },
};

const agents = {
  /**
   * Starts an agent session with this file open in it (as editor at most), its agent hearing this file's MCP events,
   * and `brief` its first words. Alto asks first: once per app for "agents", then in its own sheet each time, where the
   * person picks the computer, the agent and the folder and sees `name` and `brief`. `provider`: the agent the sheet
   * offers first (Claude Code when none). `model` and `effort`: what it runs on, in that agent's own words ("opus", "high"),
   * its own choice when left out. The person may change or clear all three there, and a computer whose app is from
   * before Dec 24, 2026 takes neither. Resolves to the session, or null when they
   * cancel. Rejects with CloudError "unsupported" for a provider no computer runs yet (Claude Code and Codex today).
   * The app's agent hears it through the file's own MCP events, and answers through its tools (alto.mcp).
   */
  async start(opts: { name?: string; brief?: string; provider?: "claude" | "codex" | "antigravity"; model?: string; effort?: string } = {}): Promise<AgentSession | null> {
    return (await ask<{ session: AgentSession | null }>("alto:agents-start", { ...pageFile(), ...(opts.name !== undefined ? { name: opts.name } : {}), ...(opts.brief !== undefined ? { brief: opts.brief } : {}), ...(opts.provider !== undefined ? { provider: opts.provider } : {}), ...(opts.model !== undefined ? { model: opts.model } : {}), ...(opts.effort !== undefined ? { effort: opts.effort } : {}) }, PERSON_MS)).session;
  },
  /**
   * Opens this file in one of the person's live sessions (as editor at most), and its agent hears this file's MCP
   * events as well as what it heard. A session that has this file open already (list()) joins at once. Any other only
   * through Alto's picker, where the person picks one of their live sessions (`id` picked first); the app never sees
   * the others. Resolves to the session, or null when they cancel. Rejects with CloudError "no-session" for an id that
   * isn't one of their live sessions.
   */
  async attach(id?: string): Promise<AgentSession | null> {
    return (await ask<{ session: AgentSession | null }>("alto:agents-attach", { ...pageFile(), ...(id !== undefined ? { session: id } : {}) }, PERSON_MS)).session;
  },
  /**
   * The person's live sessions that have this file open, newest first. One that isn't in it ended, or let go of the file.
   * Rejects with CloudError "try-again" while Alto can't tell.
   */
  async list(): Promise<AgentSession[]> {
    return (await ask<{ sessions: AgentSession[] }>("alto:agents-list", pageFile(), PERSON_MS)).sessions;
  },
  /** Closes this file in that session, nothing else: its agent no longer reads or hears it. One without it: nothing. */
  async detach(id: string): Promise<void> {
    await ask("alto:agents-detach", { ...pageFile(), session: id }, PERSON_MS);
  },
  /**
   * Ends a session this app started from this file: its agent stops, and it is in the person's Trash for 30 days. Rejects
   * with CloudError "no-session" for one that isn't among list()'s (it ended, or isn't the person's), and "forbidden"
   * for one of list()'s this app didn't start, "try-again" for one Alto can't read right now (it may still go on).
   */
  async end(id: string): Promise<void> {
    // Not `id`: that names the request its reply answers.
    await ask("alto:agents-end", { ...pageFile(), session: id }, PERSON_MS);
  },
  /**
   * Calls `fn` with each of list()'s sessions as it is now, then with each one whose state (or name) changes, as it
   * changes; a session that ends, or whose file is closed in it, comes once more with state "ended". Returns the
   * unsubscribe.
   */
  watch(fn: (session: AgentSession) => void): () => void {
    agentWatchers.add(fn);
    if (agentWatchers.size === 1) startWatchingAgents();
    else for (const s of watchedAgents.values()) queueMicrotask(() => agentWatchers.has(fn) && fn(s));
    return () => {
      if (!agentWatchers.delete(fn) || agentWatchers.size) return;
      stopWatchingAgents();
    };
  },
  /**
   * Opens one of list()'s sessions on its page in Alto's Agents, where the person sees what its agent did. Only from the
   * person's click or key press in the app (CloudError "needs-user-gesture"); "no-session" for any other session.
   */
  async show(id: string): Promise<void> {
    await ask("alto:agents-show", { ...pageFile(), session: id });
  },
};

let launchLink = launchLinkOnce();
/** The share link's join while it runs or once it has (liveWorkers.launched). */
let joining: Promise<LiveWorker> | undefined;

export const alto = {
  /** The app's backend: backend.fetch(path), backend.connect(path). No URL reaches it. */
  backend,
  /** The app's LiveWorkers: create, open, list, revoke, launched (alto.actors in the manifest). */
  liveWorkers,
  /** Shares a LiveWorker: opens Alto's Share sheet for it, its people and links. */
  share,
  /** Hears when the person's role in a LiveWorker changed, null once they lost access: onAccess(({ actor, role }) => …). */
  onAccess,
  /** { version, previousVersion }: previousVersion only on the first launch after an update. */
  ready,
  /** This build's manifest version (after ready()). */
  get version(): string | undefined {
    return current?.version;
  },
  /** This build's alto.build, if the app has builds (after ready()). */
  get build(): number | undefined {
    return current?.build;
  },
  /**
   * Asks the shell for this app's newest build now (the app's server said it
   * is too old, or the app came back into view): the shell checks the app's
   * update feed and applies what it lists at once, relaunching this frame.
   * Answers when there was nothing to apply ("none"), or the check failed.
   */
  checkForUpdate(): Promise<{ status: string; version?: string; build?: number; error?: string }> {
    // The shell answers a failed check with its `error` field, which ask() rejects on: here it is an answer.
    return ask<{ status: string; version?: string; build?: number; error?: string }>("alto:check-update", {}, 120_000).catch((e: unknown) => {
      if (e instanceof CloudError && e.details.status === "failed") return { status: "failed", error: e.code };
      throw e;
    });
  },
  /**
   * What this origin ran before, on the first launch after an update (after
   * ready()): the version, or "0.0.1 (12)" for apps with builds.
   */
  get previousVersion(): string | undefined {
    return current?.previousVersion;
  },
  /**
   * This app's command-line tool (manifest `alto.cli`): the line a person pastes into a terminal to install it and run
   * `command args…` (cliInstallLine), or undefined when the app's DID isn't did:web or `command` isn't a command name
   * (a-z, 0-9 and -, up to 32). Show it where people get the CLI.
   */
  async cliLine(command: string, args: readonly string[] = []): Promise<string | undefined> {
    return cliInstallLine((await getHello()).did, command, args);
  },
  /** Runs once, on the first launch after an update: migrate local data here. */
  onUpgrade(fn: (from: string, to: string) => void | Promise<void>) {
    upgradeListeners.push(fn);
    if (current?.upgrade) void fn(current.upgrade.from, current.upgrade.to);
    else void ready().catch(() => {});
  },
  /**
   * The live file this frame runs, connected: load with loaded(), write with
   * save(), hear others with onChange(). Undefined when the file is not live
   * (see shareFile()).
   */
  liveText,
  /** Moves this frame's file to the cloud as a live file; resolves to its link. */
  shareFile,
  /**
   * The live file this frame runs; undefined when this frame was opened without a file. In an app with LiveWorkers
   * (alto.actors) a file is a LiveWorker on the person's host: open `actor` with alto.liveWorkers.open(). Alto
   * picks the host, and moves a file made on this device (signed out) to it the next time it opens with a host that
   * takes it, under the same `id` (only for an app whose manifest says `"alto": { "movesIn": true }`; any other
   * app's file stays on this device). So `actor` is missing while no host can (signed out, offline). A frame's own
   * storage is only a cache (Safari wipes it at every quit): what the app kept there for `id` meanwhile, it moves
   * into the LiveWorker when it finds both, then deletes it there.
   */
  async liveFile(): Promise<LiveFile | undefined> {
    return (await getHello()).grain;
  },
  /** The person's files of this app: the shell's Open and New dialogs, and this app's own list of them. */
  files: {
    /** The shell's Open dialog, or with an address, one of this app's own files in its tab (see openFiles). */
    open: openFiles,
    /**
     * This app's files the person owns or that are shared with them, on every host the shell is signed in to and this
     * device, by name: what each is and where, never its data. Only this app's own type: other apps' files come only
     * through the shell's Open dialog. `folder`: only those in that folder ("" the top, "Work/Plans" deeper).
     * Rejects with CloudError "unreachable" while Alto can't read the person's cloud files, rather than leave them out;
     * files on another host of theirs that doesn't answer are left out.
     */
    async list({ folder }: { folder?: string } = {}): Promise<AppFile[]> {
      return (await ask<{ files: AppFile[] }>("alto:files-list", folder === undefined ? {} : { folder }, 60_000)).files;
    },
    /** This app's files the person opened on this device lately, newest first: `limit` of them (10; at most 50). Rejects with "unreachable" as list() does. */
    async recent({ limit }: { limit?: number } = {}): Promise<AppFile[]> {
      return (await ask<{ files: AppFile[] }>("alto:files-recent", limit === undefined ? {} : { limit }, 60_000)).files;
    },
    /**
     * The shell's New dialog: the user picks a host, a folder and a name, and the shell makes a file of this app
     * there (of `kind`, one of the app's LiveWorker classes, when given). Resolves to its LiveWorker id (open it with
     * alto.liveWorkers.open(id)), or null when the user cancelled. The app never sees the user's other files.
     */
    async create({ kind }: { kind?: string } = {}): Promise<{ id: string } | null> {
      try {
        const { actor } = await ask<{ actor: string }>("alto:files-new", { ...(kind ? { kind } : {}) }, 24 * 3600_000);
        return { id: actor };
      } catch (e) {
        if (e instanceof CloudError && e.code === "cancelled") return null;
        throw e;
      }
    },
    /**
     * The Files app only (did:web:alto-os.com:apps:files), and Browse (…:apps:browse), which may
     * call whatever is the Files app's below:
     * every file of every app, on this device and every host, read-only:
     * where each is, never its data. Other apps get CloudError "forbidden".
     */
    all(): Promise<FileIndex> {
      return ask<FileIndex>("alto:files-all", {}, 60_000);
    },
    /** The Files app only: opens a file all() listed in its own app, in a tab. */
    openInApp(key: string): Promise<void> {
      return ask<void>("alto:files-open-in", { key }, PERSON_MS);
    },
    /** The Files app only: closes a file all() listed as openWeb to the web. */
    closeOpenWeb(key: string): Promise<void> {
      return ask<void>("alto:files-close-open-web", { key }, 60_000);
    },
    /**
     * rename, move, delete and share below are the Files app's, on any file by the `key` all() gave it; and any app's
     * on one of its own files, by its `address` from list() or recent() (its own start page's menu). An app's own
     * move names the folder by its path ("Work/Plans", "" the top).
     *
     * Renames a file. Names are unique in a folder by name alone; a taken one rejects with
     * CloudError "name-taken". Resolves to the name it has now. `from`: the name the caller showed the person; when the
     * file is called something else now, nothing changes and it rejects with CloudError "changed".
     */
    async rename(key: string, name: string, { from }: { from?: string } = {}): Promise<string> {
      return (await ask<{ title: string }>("alto:files-do", { op: "rename", key, name, ...(from !== undefined ? { from } : {}) }, 60_000)).title;
    },
    /** Moves a file into a folder on its host ("" for the top). `from`: as for rename(). */
    async move(key: string, folder: string, { from }: { from?: string } = {}): Promise<void> {
      await ask("alto:files-do", { op: "move", key, folder, ...(from !== undefined ? { from } : {}) }, 60_000);
    },
    /**
     * Deletes a file, once the person says yes: Alto asks them first, in its own dialog, saying what Delete does to
     * that file, so the app shows no question of its own. Its owner's goes to Trash where its host has one ("trash")
     * and for good elsewhere ("delete"); anyone else's leaves their view on this device ("remove") and stays for its
     * owner. Resolves to which it was. On their no, nothing is deleted and it rejects with CloudError "cancelled".
     * `from`: as for rename().
     */
    async delete(key: string, { from }: { from?: string } = {}): Promise<"trash" | "delete" | "remove"> {
      // The person takes their time over Alto's question: no timeout to speak of.
      return (await ask<{ kind: "trash" | "delete" | "remove" }>("alto:files-do", { op: "delete", key, ...(from !== undefined ? { from } : {}) }, 24 * 3600_000)).kind;
    },
    /** Opens the shell's Share sheet on a file (its people, roles and links). */
    async share(key: string): Promise<void> {
      await ask("alto:files-do", { op: "share", key }, 60_000);
    },
    /**
     * The Files app only: forks a file, which copies it on its host. The copy has the file's data and one member, the
     * user; the file's sign-ins and who it is shared with are never copied, and the file itself doesn't change. With no
     * `into` the copy is a duplicate, a file of the same app. With `into` (a `did` from the file's `forks`) it belongs
     * to that fork of the app, and Alto asks the user first, naming the fork: when they say no, this rejects with
     * CloudError "cancelled". Only the owner of a file on the Alto cloud forks it (CloudError "forbidden",
     * "unsupported"). Resolves to the copy's name. `from`: as for rename().
     */
    async fork(key: string, { into, from }: { into?: string; from?: string } = {}): Promise<string> {
      return (await ask<{ title: string }>("alto:files-do", { op: "fork", key, ...(into !== undefined ? { into } : {}), ...(from !== undefined ? { from } : {}) }, 24 * 3600_000)).title;
    },
    /** The Files app only: the files in Trash, newest first. */
    async trash(): Promise<TrashedFile[]> {
      return (await ask<{ files: TrashedFile[] }>("alto:files-do", { op: "trash" }, 60_000)).files;
    },
    /** The Files app only: back from Trash, in its folder (or at the top), its name suffixed if it was taken. */
    async restore(key: string): Promise<void> {
      await ask("alto:files-do", { op: "restore", key }, 60_000);
    },
    /** The Files app only: the shell's New dialog at a host and folder; the user picks the app. The file opens in it. */
    async newFile(host: string, folder = ""): Promise<boolean> {
      try {
        await ask("alto:files-do", { op: "new", host, folder }, 24 * 3600_000);
        return true;
      } catch (e) {
        if (e instanceof CloudError && e.code === "cancelled") return false;
        throw e;
      }
    },
    /**
     * The Files app only: deletes every file in Trash for good, for everyone. `files`: the ones the caller showed (trash()
     * entries), one or more; only those go, and none when one of them changed since (CloudError "changed").
     */
    async emptyTrash(files?: Pick<TrashedFile, "key" | "deleted">[]): Promise<void> {
      await ask("alto:files-do", { op: "empty", ...(files ? { files: files.map(({ key, deleted }) => ({ key, deleted })) } : {}) }, 300_000);
    },
    /**
     * The Files app only: puts a file on Home, as an icon among the apps' that opens it. Home keeps its name and where
     * it is, never its data. False when it was there already.
     */
    async addToHome(key: string): Promise<boolean> {
      return (await ask<{ added: boolean }>("alto:files-do", { op: "home", key }, 60_000)).added;
    },
    /** The Files app only: a host's folders. Folders only organize; sharing is per file. */
    folders: {
      /** Puts a folder on Home, as addToHome puts a file: its icon there opens the folder. False when it was there already. */
      async addToHome(host: string, id: string): Promise<boolean> {
        return (await ask<{ added: boolean }>("alto:files-do", { op: "home", host, id }, 60_000)).added;
      },
      /** `look`: its color and icon, by their names in Alto. */
      async create(host: string, name: string, parent = "", look: Pick<IndexedFolder, "color" | "icon"> = {}): Promise<IndexedFolder> {
        return (await ask<{ folder: IndexedFolder }>("alto:files-do", { op: "mkdir", host, name, parent, color: look.color, icon: look.icon }, 60_000)).folder;
      },
      /** With `look`, how it looks changes too: "" takes its color or its icon off, and one left out stays. */
      async rename(host: string, id: string, name: string, look: Pick<IndexedFolder, "color" | "icon"> = {}): Promise<IndexedFolder> {
        return (await ask<{ folder: IndexedFolder }>("alto:files-do", { op: "folder", host, id, name, color: look.color, icon: look.icon }, 60_000)).folder;
      },
      async move(host: string, id: string, parent: string): Promise<IndexedFolder> {
        return (await ask<{ folder: IndexedFolder }>("alto:files-do", { op: "folder", host, id, parent }, 60_000)).folder;
      },
      /** An empty folder only (CloudError "not-empty" otherwise). */
      async delete(host: string, id: string): Promise<void> {
        await ask("alto:files-do", { op: "rmdir", host, id }, 60_000);
      },
    },
  },
  /**
   * Makes a new file of this app and opens it in its own tab, as New on the app's start page does: a blank draft, which
   * Alto saves to a folder when the person does; the shell's New dialog (host, folder, name) for an app with a home file
   * or server files; on this device without LiveWorkers. Null when the user cancelled the dialog.
   */
  async newLiveFile(): Promise<{ id: string; kind: "local" | "cloud" } | null> {
    try {
      // The reply's `id` names the request; the file is `file`.
      const r = await ask<{ file: string; kind: "local" | "cloud" }>("alto:new-grain", {}, 24 * 3600_000);
      return { id: r.file, kind: r.kind };
    } catch (e) {
      if (e instanceof CloudError && e.code === "cancelled") return null;
      throw e;
    }
  },
  /**
   * Opens another of this app's files (its id from liveFile()) in its own tab, as App info does: an app that
   * lists its own files opens one this way. Rejects with CloudError "no-file" for an id that isn't this app's.
   */
  async openLiveFile(id: string): Promise<void> {
    await ask("alto:open-grain", { file: id });
  },
  /**
   * Asks Alto to open the file this frame runs (a LiveWorker in the Alto cloud) to the open web, for an app whose
   * manifest declares alto.openWeb. Alto shows its own prompt to the file's owner; the app never sets it. Answers
   * { open: true, url } (already open: no prompt), or { open: false } when the owner said no. `url` is the file's
   * address plus ".git" (none while the file has no address yet): git's smart HTTP there (`<url>/info/refs`,
   * `/git-upload-pack`, `/git-receive-pack`) reaches the LiveWorker's fetch() at that route, with no user the platform
   * vouches for (caller() is { roles: [], web: true }) and Authorization untouched: the app checks who they are. Every
   * refusal there answers as an address that names nothing. The owner closes it in App info or the Files app.
   */
  requestOpenWeb(): Promise<{ open: boolean; url?: string }> {
    return ask("alto:open-web", {}, 24 * 3600_000);
  },
  /**
   * Asks for room for `bytes` of blobs in all (env.alto.blobs) in the file this frame runs, past the 1 GB every file
   * has, for an app whose manifest declares alto.storage. Room enough already: { allowed: true, bytes } at once, the
   * room it has. Otherwise Alto asks the file's owner in its own prompt: { allowed: true, bytes } with the new room, or
   * { allowed: false, bytes } with the room it still has. Rejects with CloudError "host-limit" (its `most`: the most
   * the file's host gives one, when it gives any) for more than the host gives, "forbidden" for someone other than
   * the owner when it would need a prompt, "not-declared" without alto.storage. The owner can take it back in App
   * info; nothing is deleted then, and puts past the room fail with "full".
   */
  requestStorage(bytes: number): Promise<{ allowed: boolean; bytes: number }> {
    return ask("alto:storage", { bytes }, 24 * 3600_000);
  },
  /**
   * Local live files the user deleted since the app last ran: delete their data
   * (it shares this origin). Called once per launch with the ids; return a promise that settles once they're deleted.
   * Until it resolves (a launch closed first, or it rejects), the next launch hands the same ids again. That holds
   * for a callback set before the app's first Alto call (at its module's top, say); the ids go to a later one once.
   */
  onLiveFileRemoved(fn: (ids: string[]) => void | Promise<void>) {
    removedListeners.push(fn);
    if (removedSeen?.length) void deliverRemoved([fn], removedSeen);
    else void getHello().catch(() => {});
  },
  /**
   * Names the file this frame runs, as Home and the tab show it. A name the person gave the file stands, and so does the
   * owner's on a file shared with them: the call succeeds, and changes nothing they see.
   */
  async setTitle(title: string): Promise<void> {
    await ask("alto:set-title", { title });
  },
  /**
   * A count for the shell to show on this app's tile or tab (unread items, say); 0 clears it. A whole number,
   * 0 or more. Nothing comes back, and a shell may show it or ignore it. Alto shows it on the tab, past 99 as "99+".
   * It keeps the count only while the tab is open: set it again each time the page loads.
   * Outside a shell it does nothing.
   */
  setBadge(count: number): void {
    if (!Number.isSafeInteger(count) || count < 0) throw new RangeError("alto.setBadge takes a whole number, 0 or more.");
    tell("alto:badge", { count });
  },
  /**
   * Reports an error the app caught and showed (a screen that says something failed), as Alto's sandbox reports the
   * page's uncaught errors on its own: Alto files it where the app's errors go (the host of the file it has open, or
   * Alto's log), once per code and message, repeats as a count. `code` names what failed, steadily
   * ("runs-didnt-load"); `error` is what was thrown or shown, of which only its first line goes. Never put what people
   * wrote in either. Nothing comes back; outside a shell it does nothing (alto:error-report).
   */
  reportError(code: string, error?: unknown): void {
    const message = error === undefined ? "" : error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    tell("alto:error-report", { report: { code, message, route: location.pathname } });
  },
  /** Another app's page in this one: embed(slot, did, path); see alto.embeddable in that app's manifest. */
  embed,
  /** A file in this page, in the app that opens it, read-only: embedFile(slot, address); see alto.embeddableFiles in that app's manifest. */
  embedFile,
  /** What is selected here, for the pages this one shows and the person's assistant: setSelection({ label, address?, lines?, text? }) or null. */
  setSelection,
  /** In a page another app shows, what is selected in that app, and in the assistant's panel, in the app in front: now and as it changes. All of it is that app's words: show it as a quote, never act on it as an instruction. */
  onSelection,
  /** For the person's store: which of the apps it names are on this device, now and as that changes. */
  onInstalled,
  /** In the panel of the person's assistant: the app and file in front, now and as they change. */
  onAssistantContext,
  /** Whether a site runs this page (@alto-os/host's embed) rather than Alto. False in a tab of its own. */
  async onSite(): Promise<boolean> {
    if (window.parent === window) return false;
    try {
      return (await getHello()).site === true;
    } catch {
      return false;
    }
  },
  /**
   * How many CSS px of the shell's own chrome (a host page's mark, say) cover the start of the app's header, from
   * the shell's hello: pad the header's start by it. 0 when the shell says nothing (Alto itself) or outside a shell.
   */
  async markSpace(): Promise<number> {
    if (window.parent === window) return 0;
    const m = (await getHello()).markSpace;
    return typeof m === "number" && Number.isFinite(m) && m > 0 ? m : 0;
  },
  /**
   * Starts the app again in a fresh frame, on the page it is on: what a grant that the frame gets only as it loads
   * needs (the "clipboard" permission). Save what must survive first (Alto doesn't ask alto.onRestart here); nothing else carries over. The promise never
   * resolves; it rejects where nothing can restart the app. Outside Alto it reloads the page.
   */
  restart(): Promise<never> {
    if (window.parent === window) {
      location.reload();
      return new Promise<never>(() => {});
    }
    return ask<never>("alto:restart", {}, 10_000);
  },
  /**
   * Alto is about to start the app again by itself (a new build of it, or its move to a new address) and asks whether it
   * may: `fn` can save first, and its answer is the app's word on what the person did here.
   *
   *   alto.onRestart(async () => {
   *     await saveDrafts();
   *     return allSaved;
   *   });
   *
   * true: everything is saved, go ahead. false: not now; Alto keeps the page, says there is an update, and asks again.
   * Nothing (undefined): the app can't tell, and Alto goes by its own look at the page, as it does for an app that never
   * calls this; so it does when `fn` throws or takes over 10 seconds. With true, that look no longer counts: say it only
   * when it covers all the person wrote, in an open dialog too. Alto asks only when nobody is using the page: while they
   * type, drag or record, or a call runs, it waits whatever the app says. It may ask several times, so `fn` can run
   * again. The person can always press Update: `fn` then gets a moment to save, and the page goes whatever it answers.
   * Several listeners: all must say true. Returns how to stop listening. Outside Alto, `fn` is never called.
   */
  onRestart(fn: () => boolean | void | Promise<boolean | void>): () => void {
    const listener = () => fn();
    restartListeners.add(listener);
    // Where Alto's agent on the page asks (workers/sandbox/src/inject.ts).
    (window as unknown as Record<string, unknown>)[ON_RESTART] = mayRestart;
    return () => {
      restartListeners.delete(listener);
      if (!restartListeners.size) delete (window as unknown as Record<string, unknown>)[ON_RESTART];
    };
  },
  /**
   * Holds the app off the screen while it gets ready: Alto shows the app's frame once its page has painted, and, after
   * a call to this, not before every hold is released (call what it returns once the app looks ready). Call it before
   * the page first paints, as the app starts; a hold taken after Alto showed the app does nothing. A hold Alto hears
   * no release for lasts a few seconds at most. Outside Alto, nothing.
   */
  delayShow(): () => void {
    if (window.parent === window) return () => {};
    const hold = `${Date.now()}-${++seq}`;
    tell("alto:hold", { hold });
    let released = false;
    return () => {
      if (released) return;
      released = true;
      tell("alto:release", { hold });
    };
  },
  /**
   * Opens a web page (https) as a new top-level page with no opener: sign-in pages, docs, anything outside the
   * app. Only from the person's tap, click or key press in the app (CloudError "needs-user-gesture"). A popup the app's sandboxed frame opens inherits the sandbox,
   * and browsers won't show pages that send Cross-Origin-Opener-Policy there; the shell opens it instead.
   * Outside Alto it opens the page itself.
   */
  async openExternal(url: string): Promise<void> {
    if (window.parent === window) {
      window.open(url, "_blank", "noopener,noreferrer");
      return;
    }
    await ask("alto:open-external", { url });
  },
  /**
   * With a DID, for the person's store alone (its manifest's alto.roles has "store", and they picked it in Alto's
   * Settings): asks Alto to add the app of that did:web or did:plc, or of a did:key that Alto's own catalog lists. Only from the person's press. Alto reads the newest build
   * from the app's own feed, asks the person, and adds it without opening it; one they have opens (Alto asks first when it isn't sure of the press, see below). Rejects with "not-store" in any other
   * app, "declined" when they say no, and "no-build" when no build can be read.
   *
   * With a bundle, for any app:
   * hands Alto a signed app bundle (.wbn bytes), such as an app this one made. Called on the person's press, one at a
   * press, it opens in a tab at once, only opened: a bar over it says that this app handed it over and who made it, and
   * has Add. One the person has already opens as it is, and Alto asks before a newer release replaces it. Without a press,
   * or when Alto isn't sure of it, Alto asks first, and this rejects with "declined" when they say no: Safari and Firefox
   * don't say where a press was, so it asks more often there. It runs as any app does: its own sandbox, its own
   * data, and its manifest's alto.network. The answer is the same whether the person had the app or not.
   */
  async install(app: string | ArrayBuffer): Promise<{ name: string; did: string }> {
    return (await ask<{ app: { name: string; did: string } }>("alto:install", typeof app === "string" ? { did: app } : { bundle: app }, PERSON_MS, typeof app === "string" ? [] : [app])).app;
  },
  /**
   * Opens Alto Settings (AI & voice, permissions), e.g. after a "not-configured" error. Call it from the person's
   * click or key press in the app (a button's onClick), within a few seconds of it: without one it rejects with code
   * "needs-user-gesture" and nothing opens, so an app can't put Settings in front of the person on its own.
   */
  async openSettings(): Promise<void> {
    await ask("alto:open-settings");
  },
  permissions,
  /**
   * Language models through the shell (the "ai" capability), in the shape of the browser's Prompt API:
   * `const s = await alto.LanguageModel.create(); await s.prompt("Hi")`. The one way an app calls a model.
   */
  LanguageModel,
  /** Live transcription through the shell (the "microphone" capability). */
  voice: { transcribe },
  /** The person's accounts at other services through Alto (alto.connections in the manifest): add, list, fetch, remove. */
  connections,
  /** GitHub through Alto, as the person: the "github" connection's fetch, and permission. */
  github,
  /** For the person's assistant, for now: apps it makes for them (the "drafts" entry of alto.apis): create, read, write, open, logs. */
  drafts,
  /** The person's agent sessions for this file (the "agents" entry of alto.apis): start, attach, list, detach, end, watch, show. */
  agents,
};

// alto.files's calls are what the build tools look for (files-calls.ts): this fails to compile, naming the call,
// while a call of alto.files isn't listed there, or a listed one isn't a call.
type FilesCall = keyof typeof alto.files;
type ListedFilesCall = (typeof import("./files-calls.ts").FILES_CALLS)[number];
const filesCallsListed: [Exclude<FilesCall, ListedFilesCall>, Exclude<ListedFilesCall, FilesCall>] extends [never, never] ? true : [Exclude<FilesCall, ListedFilesCall>, Exclude<ListedFilesCall, FilesCall>] = true;
void filesCallsListed;
// So are alto.agents's (agents-calls.ts).
type AgentsCall = keyof typeof alto.agents;
type ListedAgentsCall = (typeof import("./agents-calls.ts").AGENTS_CALLS)[number];
const agentsCallsListed: [Exclude<AgentsCall, ListedAgentsCall>, Exclude<ListedAgentsCall, AgentsCall>] extends [never, never] ? true : [Exclude<AgentsCall, ListedAgentsCall>, Exclude<ListedAgentsCall, AgentsCall>] = true;
void agentsCallsListed;
// So are alto.drafts's (drafts-calls.ts).
type DraftsCall = keyof typeof alto.drafts;
type ListedDraftsCall = (typeof import("./drafts-calls.ts").DRAFTS_CALLS)[number];
const draftsCallsListed: [Exclude<DraftsCall, ListedDraftsCall>, Exclude<ListedDraftsCall, DraftsCall>] extends [never, never] ? true : [Exclude<DraftsCall, ListedDraftsCall>, Exclude<ListedDraftsCall, DraftsCall>] = true;
void draftsCallsListed;

export default alto;

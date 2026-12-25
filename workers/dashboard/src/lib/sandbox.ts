import { getApp, onAppsChanged, replaced, sameInstall, sandboxTrust, updateApp, type AppSummary, type InstalledApp, type VerifiedSummary } from "./apps";
import { authorLine } from "./publisher";
import { asTrust, canOpenCached, PUBLISHER_REQUIRED, type Trust } from "./swbn/identity";
import { backendApp, serveBackend, tellAgreed, uploadedBuild, warmBackend } from "./backend";
import { appHash, isHosted, readHosted, saveHosted } from "./hosted";
import { checkLoadedBuild } from "./loaded-build";
import { hex, sha256, sha256Hex } from "./swbn/digest";
import {
  accountNow,
  CloudError,
  createLiveText,
  driveChange,
  filesUnread,
  loadAccount,
  onAccount,
  resolvePath,
  signInPage,
} from "./cloud";
import { fileHost } from "../../../../packages/sdk/src/dbat.ts";
import { cleanText } from "./shown-name";
import { signIn } from "./sign-in";
import { CLOUD, parseLiveWorkerId, type Role } from "./live-workers/model";
import { NO_ANSWER, liveWorkerHost } from "./live-workers/hosts";
import { fileAppErrorReport, fileAppPerfReport, fileShellCount, fileShellError, noLongerOpens, reportOpenRefusal } from "./error-filing";
import { ackRemoved, findLiveWorkerLiveFile, getLiveFile, liveFilesOf, liveFileTitle, peekRemoved, takeRemoved, updateLiveFile, type LiveFile } from "./live-files";
import { DEVICE, hostLabel, keepsFilesOnHosts, loadTrash, moveToHost, newOf, openHomeFile } from "./files";
import { findOwnFile, listOwn, loadOwnFiles, ownFolderId, recentOwn } from "./app-files";
import { saveTab } from "./drafts";
import { accountNeeded, createFile, isCloudDraft, pickFiles, saveFile } from "./picker";
import { addLocation, allFiles, BROWSE_ASKS_AGAIN, BROWSE_PARTS, closeOpenWebOf, DOWNLOAD, downloadListed, DROP, dropListed, FAVORITE, favorite, filesChange, FORK, forkListed, IN_TRASH, LEAVE, leave, liveFileToOpen, NEW_APP, NEW_LOCATION, OFF_HOME, offHome, REMOVE, removeListed, TOOLS, toolsOf, UNFAVORITE } from "./files-app";
import { isBrowseApp, mayListFiles } from "./public-apps";
import { askOwner } from "./owner-prompts";
import { askGone } from "./delete-question";
import { requestOpenWeb } from "./open-web";
import { addByDid, takeBundle, watchInstalled } from "./app-install";
import { openApp } from "./files";
import { startWork } from "./work";
import { assistantNow, toggleChat, type Front } from "./assistant";
import { requestStorage } from "./storage";
import { agentsCall, appDids, OPEN_AGENT_SESSION, watchAgents, type AgentsWatch } from "./agent-start";
import { MAX_FILE_BYTES, byteLength, liveFileUrl } from "../livefile/protocol";
import { serveLiveFile } from "../livefile/serve";
import { logFromMessage, markRunning, pushLog } from "./logs";
import { appForLaunch, noteOpen, updateNow } from "./updates";
import { whenQuiet } from "./build-moves";
import { firstPress, framePresses, mayBePressed, type Press, pressedIn, pressedInAlto, TELLS_PRESS, unpressed, waitsForPress } from "./first-open";
import { holds } from "./let-go";
import { askDropChats, askReadChats, askStart } from "./press-question";
import { say } from "./say";
import { alreadyOffered } from "./offered";
import { PRODUCT_NAME } from "../name";
import { appVisible } from "./pwa";
import { PROVIDER_REFUSALS } from "../../../cloud/connections";
import { UNREACHABLE } from "./ai-budget";
import { whose } from "./grant-outbox";
import { askToConnect, askToRaiseLimit, askToSetUpAi, frameAllowFor, grantsOf, isCapability, isProvider, mayAsk, PROVIDERS, refreshAccountGrants, requestPermission, type Capability } from "./permissions";
import { declares, notDeclared, type Api } from "./swbn/manifest";
import { CapabilityError } from "./capabilities/errors";
import { ADD_PAUSED, addCancelled, mayAct, mayAdd, RATE_LIMITED, isShellAction } from "./shell-actions";
import { ConnectionError, connectionCall, connectionList, loadCloudProvider, removeConnection, requestConnection } from "./connections-account";
import { serveAi } from "./capabilities/ai";
import { identitySummary } from "./swbn/verify";
import { onThemeChanged, theme } from "./theme";
import { checkHostedHead, watchKeys, createSandboxFrame, confirmTrust, directOpenUrl, hiddenBootFrame, warmSandboxOrigin, type BootErrorData, type BootLoadedData, type SandboxFrameOptions } from "./sandbox-frame";
import type { StoreBoot } from "./store-boot";
import { ask as askKept, askKey, forgetKept, keep, keepKey } from "./kept";
import { bootTarget, eraseTarget, formerOriginsOf, runsOn } from "./origins";
import { ERASE_PATH, KEEP_LABEL } from "../../../sandbox/src/config";
import { SDK_REQUESTS } from "./sdk-requests";
import { Signs, signWords } from "./sign-words";
import { serveEmbeds, type EmbeddedSelection, type EmbedOf, type EmbedShell } from "./embeds";
import { fileToEmbed } from "./embed-file";
import { addShellPart, askToLeave } from "./dbcr";
import { brokerHello, brokerHelloFor, connectHost, hostOffline } from "./dbat";
import { loadHosts } from "./live-workers/saved-hosts";
import { onShellHost } from "../../../../packages/sdk/src/dbat";
import { hostSignIn } from "./sign-in-start";
import { CHUNK_FAILED, waited } from "./stale-chunks";

/**
 * Whose an app's device key is here (kept.ts keepKey): the person signed in to Alto, "" on a shell with no one
 * signed in; null while the sign-in can't be read (the page then keeps its own and tells the shell nothing).
 */
async function keyOwner(): Promise<string | null> {
  const a = await loadAccount();
  if (a.status === "signed-in") return a.user.id;
  return a.status === "loading" || (a.status === "unavailable" && a.unreachable) ? null : "";
}

/** Where each live file was opened from, when it was a share link (ShareOpen.tsx): sign-in comes back there, and joins. */
export const launchLinks = new Map<string, string>();

/** Asks the shell's router to open a live file (Layout listens). */
export const OPEN_LIVE_FILE = "alto:open-live-file";
/** Asks the shell to open Settings: detail is the pane to show (Layout listens). */
export const OPEN_SETTINGS = "alto:open-settings";
/** Settings' panes (src/components/Settings.tsx). */
export type SettingsPane = "ai" | "appearance" | "roles" | "connections" | "notifications" | "permissions" | "accounts";
/** Opens Settings, a dialog over the page that is open, at a pane, and with a setting in it in view (by the name the pane shows it under). */
export const openSettings = (pane: SettingsPane = "ai", setting?: string) => void window.dispatchEvent(new CustomEvent(OPEN_SETTINGS, { detail: { pane, setting } }));
/** Asks the shell for Quick open, its search of apps, drafts, files and places (Layout listens). */
export const OPEN_QUICK = "alto:quick-open";
/** Opens Quick open over the page that is open, as ⌘K does. */
export const openQuickOpen = () => void window.dispatchEvent(new Event(OPEN_QUICK));
/** Asks the shell for its New app dialog, the header's Create (Layout listens). */
export const OPEN_NEW_APP = "alto:open-new-app";
/** Asks the shell to fork an app, by its one fork flow: detail is a ForkAsk (Layout listens). */
export const OPEN_FORK = "alto:open-fork";
export interface ForkAsk {
  app: AppSummary;
  /** How it went: the flow's own answer, false when the person said no. */
  answer: (forked: Promise<boolean>) => void;
}
/** Asks the shell to show a file's Share sheet: detail { appId, LiveWorker } (Layout listens). */
export const OPEN_SHARE = "alto:open-share";
/**
 * Opens the Share sheet on a cloud file. A draft is saved first, in the Save dialog; nothing more opens when the person
 * cancels that. Throws while the cloud can't say whether it is one.
 */
export async function openShare(appId: string, liveWorker: string, title?: string): Promise<void> {
  if (await isCloudDraft(liveWorker)) {
    const app = await getApp(appId);
    if (!app) return;
    const saved = await saveFile(app, liveWorker, { name: title && title !== "Untitled" ? title : app.name, heading: "Save before sharing" });
    if (!saved) return;
    title = saved.name;
  }
  window.dispatchEvent(new CustomEvent(OPEN_SHARE, { detail: { appId, liveWorker, ...(title ? { title } : {}) } }));
}

const NEEDS_GESTURE = "Settings opens only from the person's click or key press in the app, within a few seconds of it.";
const NEEDS_OPEN_GESTURE = "A web page opens only from the person's click or key press in the app, within a few seconds of it.";
const NEEDS_SIGN_IN_GESTURE = "Alto's sign-in opens only from the person's click or key press in the app, within a few seconds of it.";
const NEEDS_REDIRECT_GESTURE = "A sign-in takes the tab only from the person's click or key press in the app.";
/** How long after the person's click in the app its sign-in may still take the tab (sandbox's tappedAt). */
const TAP_MS = 2 * 60_000;

const NEEDS_SHARE_GESTURE = "The Share sheet opens only from the person's click or key press in the app, within a few seconds of it.";
const NEEDS_DRAFT_GESTURE = "alto.drafts.open shows a draft only from the person's click or key press in the app, within a few seconds of it.";
const NEEDS_SHOW_GESTURE = "alto.agents.show opens Agents only from the person's click or key press in the app, within a few seconds of it.";

/**
 * Whether the person just clicked or typed in `iframe`: this page has transient user activation (a click or key press
 * in a frame gives it to every frame above, for a few seconds) and the focus is in that frame, not elsewhere in the
 * shell; on a touch screen Safari moves no focus, and first-open.ts pressedIn tells. A browser without
 * navigator.userActivation goes by the focus alone.
 *
 * Good enough for what the person then sees and can refuse. A press in the shell counts too, once the frame has the
 * focus, and a frame can take that itself: what must follow a press in this very app goes by first-open.ts
 * framePresses.
 */
function clickedIn(iframe: HTMLIFrameElement): boolean {
  const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
  return ((activation?.isActive ?? true) && document.activeElement === iframe) || pressedIn(iframe);
}

/**
 * The requests that are an API alto.apis lists (swbn/manifest.ts APIS), by message: refused at once ("not-declared")
 * for an app whose manifest has alto.apis without it. "ai" and "microphone" are their ports' (alto:ai, alto:voice)
 * and the permission prompt's (requestPermission).
 */
const API_OF: Record<string, Api> = {
  "alto:files-list": "files",
  "alto:files-recent": "files",
  "alto:files-open": "files",
  "alto:files-new": "files",
  "alto:files-save": "files",
  "alto:files-open-address": "files",
  "alto:files-all": "files",
  "alto:files-open-in": "files",
  "alto:files-do": "files",
  "alto:files-close-open-web": "files",
  "alto:new-grain": "files",
  "alto:open-grain": "files",
  "alto:share-file": "files",
  "alto:install": "install",
  "alto:store-rows": "install",
  "alto:store-tools": "install",
  "alto:agents-start": "agents",
  "alto:agents-list": "agents",
  "alto:agents-end": "agents",
  "alto:agents-attach": "agents",
  "alto:agents-detach": "agents",
  "alto:agents-watch": "agents",
  "alto:agents-unwatch": "agents",
  "alto:agents-show": "agents",
  "alto:sign": "agents",
  "alto:drafts-create": "drafts",
  "alto:drafts-read": "drafts",
  "alto:drafts-write": "drafts",
  "alto:drafts-open": "drafts",
  "alto:drafts-logs": "drafts",
};

/** Throws `refuse(message)` when the app's manifest has alto.apis without `api`. */
function mustDeclare<E extends Error>(app: Pick<InstalledApp, "apis">, api: Api | undefined, refuse: (message: string) => E): void {
  if (api && !declares(app.apis, api)) throw refuse(notDeclared(api));
}

/** The most listeners alto.onInstalled keeps for one frame. */
const WATCHES_MAX = 8;
/** Whether `liveWorker` is a file of this app's: the one it runs (`liveFile`), or another of its files the person has. */
const ownFile = async (appId: string, liveFile: LiveFile | undefined, liveWorker: string): Promise<boolean> =>
  liveFile?.actor === liveWorker || !!liveFile?.actors?.includes(liveWorker) || (await liveFilesOf(appId)).some((g) => g.actor === liveWorker);

/** How long an app's hello waits for its file to move to a host; the SDK gives the whole hello 20 s. */
const MOVE_WAIT_MS = 10_000;

/** What a read-only frame (a file another app shows, alto.embedFile) may ask its shell: to start, its tokens, and reads. */
const READ_ONLY_ASKS = new Set([
  "alto:hello",
  "alto:removed-done",
  "alto:dbat-broker",
  "alto:dbat-connect",
  "alto:dbat-build",
  "alto:files-list",
  "alto:files-recent",
  "alto:check-update",
]);
const READ_ONLY = "This file is shown inside another app, read-only. Open it to change it.";

/**
 * What an app hears of an error of the shell's: its code, and its message, but the bridge's own words where the shell's may
 * name one of the person's hosts: one that doesn't answer, or a request that failed (Chrome says to where).
 */
function told(e: unknown): { error: string; message: string } {
  const error = (e as { code?: string })?.code ?? "error";
  if (error === "unreachable" || error === "no-host" || error === "no-answer") return { error, message: NO_ANSWER };
  if (e instanceof TypeError) return { error, message: "Alto couldn't do that. Try again in a moment." };
  return { error, message: e instanceof Error ? e.message : String(e) };
}

/** The app that asks, as Alto's question before something goes names it. */
const askerOf = (app: InstalledApp) => ({ did: app.bundleId, appName: app.name, icon: app.icon, appKey: app.key, publisher: authorLine(app) });

/** What the @alto-os/sdk SDK in an app's frame asks its shell. `embed`: the frame is a page another app shows. */
async function cloudRequest(
  app: InstalledApp,
  liveFile: LiveFile | undefined,
  msg: Record<string, unknown>,
  embed?: EmbedOf,
  loadCurrent?: () => Promise<InstalledApp>,
  open: (id: string) => void = (id) => window.dispatchEvent(new CustomEvent(OPEN_LIVE_FILE, { detail: id })),
  agents?: AgentsWatch,
  /** Whether the person sees the frame now. */
  looking: () => boolean = () => true,
  /** The press alto:install comes from. */
  press?: Press,
): Promise<Record<string, unknown>> {
  // A file another app shows (alto.embedFile) is read-only: its frame starts and reads, and changes nothing through
  // the shell either (no rename, no share, no new file). Its title is the file's own, so a set-title is let go quietly.
  if (embed?.role === "viewer" && !READ_ONLY_ASKS.has(String(msg.type))) {
    if (msg.type === "alto:set-title") return {};
    throw new CloudError("read-only", READ_ONLY);
  }
  const readCurrent = () => (loadCurrent ? loadCurrent() : getApp(app.id).then((a) => a ?? app));
  if (msg.type === "alto:hello") {
    const preflight = msg.preflight === true;
    // An SDK that says when its app deleted their data (`acks`, then alto:removed-done) keeps them here until it does,
    // so a launch closed before the deletes ran hands them over again. An older SDK's hello takes them.
    const keep = preflight || msg.acks === true;
    const [current, removed] = await Promise.all([readCurrent(), keep ? peekRemoved(app.id) : takeRemoved(app.id)]);
    // Never drain removed files on `<head>` preflight: an app on an older SDK sends its own alto:hello after startup.
    if (preflight && removed.length) return { preflightSkipped: true };
    // A file on this device of an app with LiveWorkers moves to the person's host before the app learns which file it
    // runs (files.ts moveToHost), so the app only ever opens file.actor. No host, or none that answers in time: it
    // stays here for this launch. An app a link brought waits for the first press (first-open.ts): launch moves it then.
    if (liveFile && !embed && !unpressed(current) && liveFile.kind === "local" && !liveFile.actor && !liveFile.live && !liveFile.actors) {
      const actor = await Promise.race([
        moveToHost(current, liveFile.id).catch(() => {
          fileShellError("move-failed", "A file on this device didn't move to a host");
          return undefined;
        }),
        new Promise<undefined>((r) => setTimeout(r, MOVE_WAIT_MS)),
      ]);
      // The rest of this launch (shares, access) sees the file where it is now.
      if (actor) Object.assign(liveFile, { kind: "cloud", actor });
    }
    return {
      did: current.bundleId,
      name: app.name,
      version: current.version ?? "0",
      ...(current.build !== undefined ? { build: current.build } : {}),
      // The file this frame runs, and local live files deleted since the app last ran.
      ...(liveFile
        ? {
            grain: {
              id: liveFile.id,
              kind: liveFile.kind,
              primary: liveFile.primary === true,
              ...(liveFile.actor ? { actor: liveFile.actor } : {}),
              ...(liveFile.actors ? { actors: liveFile.actors } : {}),
              ...(liveFile.title ? { title: liveFile.title } : {}),
            },
          }
        : {}),
      removed,
      // A page another app shows (src/lib/embeds.ts): which app, and what is selected there now.
      // A file's (alto.embedFile) runs as a viewer at most (`role`): @alto-os/sdk caps its own calls with it too.
      ...(embed ? { embedded: { app: embed.by, ...(embed.role ? { role: embed.role } : {}) }, selection: embed.selection.get() } : {}),
      // DBAT: where this host's broker is (src/lib/dbat.ts), for the app's own token (backend.token()). A file on
      // another host gets its host's broker only when the app first needs it (alto:dbat-broker): looking it up costs
      // that host a request, and most apps never make a direct call.
      ...(onShellHost(liveFile?.actor) && brokerHello() ? { dbat: brokerHello() } : {}),
    };
  }
  if (msg.type === "alto:removed-done") {
    if (Array.isArray(msg.ids)) await ackRemoved(app.id, msg.ids.filter((id): id is string => typeof id === "string"));
    return {};
  }
  // The newest copy: an update may have replaced the bundle since launch.
  const current = await readCurrent();
  mustDeclare(current, API_OF[String(msg.type)], (m) => new CloudError("not-declared", m));
  const did = current.bundleId;
  const here = liveFile?.id ?? app.id;
  // Apps from a URL's server have no bundle, so no build and no cloud backend. An app its host serves has both.
  if (current.remote && msg.type !== "alto:new-grain" && msg.type !== "alto:open-grain" && msg.type !== "alto:set-title") {
    throw new CloudError("unavailable", "Apps from a URL have no Alto cloud backend.");
  }
  switch (msg.type) {
    case "alto:new-grain": {
      // alto.newLiveFile(): New, as the app's start page has it (files.ts newOf). Opens in its own tab.
      const at = window.location.pathname;
      const id = await newOf(current);
      if (!id) throw new CloudError("cancelled", "No file was made.");
      const made = await getLiveFile(id);
      // Signed out, an app that keeps its files on hosts alone (files.ts newFile).
      if (!made) throw new CloudError("signed-out", accountNeeded(current));
      // Not over another tab the person went to while it was made: the app gets the file either way.
      if (window.location.pathname === at) open(made.id);
      // Not `id`: that names the request its reply answers.
      return { file: made.id, kind: made.kind };
    }
    case "alto:move-file":
      // Builds of Dec 14, 2026 asked for the move the hello now makes (alto.moveLiveFile(), never released): they get
      // where the file is, at once. Remove on Jan 14, 2027, with its line in sdk-requests.ts.
      return liveFile?.actor ? { actor: liveFile.actor } : {};
    case "alto:files-new": {
      // alto.files.create(): the shell's New dialog; only the file the user made reaches the app.
      const kind = typeof msg.kind === "string" ? msg.kind : undefined;
      const actor = await createFile(current, kind ? { kind } : {});
      if (!actor) throw new CloudError("cancelled", "No file was made.");
      return { actor };
    }
    case "alto:files-save": {
      // Canvas's builds of Dec 21, 2026 (0.0.14 on) ask for the Save dialog themselves, on their own ⌘S (alto.files.save(),
      // never released): they get it, and its answer. Remove on Jan 21, 2027, with its lines in sdk-requests.ts,
      // shell-actions.ts and API_OF.
      const actor = liveFile?.actor;
      if (!actor) throw new CloudError("no-file", "Sign in to save files to your Drive.");
      const latest = await getLiveFile(liveFile.id);
      const suggested = typeof msg.name === "string" && msg.name.trim() ? msg.name.trim() : latest?.title && latest.title !== "Untitled" ? latest.title : current.name;
      const saved = await saveFile(current, actor, { name: suggested });
      if (!saved) throw new CloudError("cancelled", "Nothing was saved.");
      return saved;
    }
    case "alto:open-grain": {
      // alto.openLiveFile(id): another of this app's own files, in its tab, as App info opens it.
      const file = typeof msg.file === "string" ? await getLiveFile(msg.file) : undefined;
      if (!file || file.app !== app.id) throw new CloudError("no-file", "That file is gone.");
      open(file.id);
      return {};
    }
    case "alto:files-open": {
      // The shell's picker: only what the user picks or makes there reaches the app.
      const kind = typeof msg.kind === "string" ? msg.kind : undefined;
      const picked = await pickFiles(current, { multiple: msg.multiple === true, ...(kind ? { kind } : {}) });
      if (!picked) throw new CloudError("cancelled", "Nothing was picked.");
      return picked;
    }
    case "alto:files-list":
    case "alto:files-recent": {
      // alto.files.list() and recent(): this app's own files the person can reach, what they are and where, never their
      // data, never another app's (src/lib/app-files.ts).
      const { own, missing } = await loadOwnFiles(current);
      // One of the person's own hosts may be off for long: its files are left out. Without the cloud's it is no list.
      if (missing.includes(CLOUD)) throw filesUnread();
      if (msg.type === "alto:files-list") return { files: listOwn(own, typeof msg.folder === "string" ? msg.folder : undefined) };
      return { files: recentOwn(own, msg.limit) };
    }
    case "alto:files-open-address": {
      // alto.files.open(address): one of those, in its tab.
      const file = await findOwnFile(current, (o) => o.entry.address === msg.address);
      // Another app's, one they can't reach, or nothing: the same answer.
      if (!file) throw new CloudError("no-file", "None of this app's files you can open is at that address.");
      open(await openHomeFile(file));
      return {};
    }
    case "alto:open-web": {
      // alto.requestOpenWeb(): Alto's own prompt opens this frame's file to the open web.
      const actor = liveFile?.actor;
      if (!actor || parseLiveWorkerId(actor)?.host !== "cloud") throw new CloudError("bad-request", "Only files in the Alto cloud open to the web.");
      const title = (await getLiveFile(liveFile.id))?.title || current.name;
      return { ...(await requestOpenWeb(current, actor, title)) };
    }
    case "alto:install": {
      // alto.install(bundle): the app opens in a tab, or Alto asks first (src/lib/app-install.ts).
      // By its DID (`did`): the person's store asks Alto to add it.
      return { app: msg.did !== undefined ? await addByDid(current, msg.did, msg.pressed === true, open, press) : await takeBundle(current, msg.bundle, msg.pressed === true, open) };
    }
    // Alto's own Explore alone (store-lists.ts, which has everyone's list with it: read when it is asked for).
    case "alto:store-rows":
      return { apps: await (await import("./store-lists")).rowsFor(current) };
    case "alto:store-tools":
      return { tools: await (await import("./store-lists")).toolsFor(current, msg.did) };
    case "alto:agents-start":
    case "alto:agents-list":
    case "alto:agents-end":
    case "alto:agents-attach":
    case "alto:agents-detach":
    case "alto:agents-watch":
    case "alto:agents-unwatch":
    case "alto:agents-show": {
      // alto.agents: the person's agent sessions with this frame's file open (src/lib/agent-start.ts), once they
      // allowed the app (asked at its first call). A frame that runs no file (alto dev's) names the one its page
      // opened (`file`): only this app's own counts (agent-start.ts AgentsFile).
      const named = !liveFile && typeof msg.file === "string" ? msg.file : undefined;
      const actor = liveFile ? liveFile.actor : named;
      if (!actor || parseLiveWorkerId(actor)?.host !== "cloud") throw new CloudError("no-file", "Agent sessions open files in the Alto cloud, and this page runs none.");
      if (!(await requestPermission(current, "agents"))) throw new CloudError("denied", `${current.name} isn't allowed to use your agent sessions. Allow it in Settings or App info.`);
      return agentsCall(current, { lw: actor, ...(named ? { app: appDids(current) } : {}) }, msg, agents);
    }
    case "alto:drafts-create":
    case "alto:drafts-read":
    case "alto:drafts-write":
    case "alto:drafts-open":
    case "alto:drafts-logs":
      // alto.drafts: apps the person's assistant makes for them (src/lib/app-drafts.ts). Not from inside another app's page: a draft takes the shell's own page.
      if (embed) throw new CloudError("unavailable", "Drafts are made in the app itself, not in a page another app shows.");
      return (await import("./app-drafts")).draftsCall(current, msg, looking);
    case "alto:storage": {
      // alto.requestStorage(bytes): more room for this frame's file's blobs, within what its host gives, once its owner
      // allows it in Alto's own prompt.
      const actor = liveFile?.actor;
      if (!actor) throw new CloudError("no-file", "This page runs no file to give room to.");
      const title = (await getLiveFile(liveFile.id))?.title || current.name;
      return { ...(await requestStorage(current, actor, title, msg.bytes)) };
    }
    case "alto:files-close-open-web": {
      // The Files app only: closes a file it listed (alto.files.all(), openWeb) to the web.
      if (!mayListFiles(did)) throw new CloudError("forbidden", "Only the Files app closes other apps' files.");
      if (typeof msg.key !== "string" || !(await closeOpenWebOf(msg.key))) throw new CloudError("no-file", "That file is gone.");
      return {};
    }
    case "alto:files-do": {
      // The Files app: rename, move, delete (the shell asks first), share, fork and Trash, and its hosts' folders (src/lib/files-app.ts). Any
      // other app: rename, move, delete and share on one of its own files, named by its address (alto.files.list()),
      // as its own start page's menu does; a move names the folder by its path, and the shell asks before a delete.
      const files = mayListFiles(did);
      if (!files) {
        if (!["rename", "move", "delete", "share"].includes(String(msg.op))) throw new CloudError("forbidden", "Only the Files app changes other apps' files.");
        const file = await findOwnFile(current, (o) => o.entry.address === msg.key);
        if (!file) throw new CloudError("no-file", "None of this app's files you can reach is at that address.");
        const folder = msg.op === "move" ? await ownFolderId(typeof msg.folder === "string" ? msg.folder : "") : undefined;
        if (msg.op === "move" && folder === undefined) throw new CloudError("no-folder", "You have no folder at that path.");
        // No `expect`: an app can't know what Delete does to a file, so the shell always asks about its delete (files-app.ts).
        msg = { ...msg, key: file.key, expect: undefined, ...(folder !== undefined ? { folder } : {}) };
      }
      return filesChange(did, msg, {
        erase: eraseAppData,
        share: openShare,
        open: (id) => window.dispatchEvent(new CustomEvent(OPEN_LIVE_FILE, { detail: id })),
        askFork: (fork, fileName) => askOwner({ did: fork.bundleId, appName: fork.name, icon: fork.icon, appKey: fork.key, publisher: authorLine(fork), fileName, fork: true }),
        askGone: (question) => askGone(question, askerOf(current)),
      }, !files);
    }
    case "alto:files-all":
    case "alto:files-open-in": {
      // The Files app only: every file's place, never its data (src/lib/files-app.ts).
      if (!mayListFiles(did)) throw new CloudError("forbidden", "Only the Files app lists every file.");
      if (msg.type === "alto:files-all") return { ...(await allFiles(did, isBrowseApp(did) && (current.build ?? 0) >= BROWSE_ASKS_AGAIN, (current.build ?? 0) >= BROWSE_PARTS)) };
      // New › App in Browse.
      if (msg.key === NEW_APP) {
        window.dispatchEvent(new Event(OPEN_NEW_APP));
        return {};
      }
      if (typeof msg.key === "string" && msg.key.startsWith(OFF_HOME)) {
        await offHome(msg.key.slice(OFF_HOME.length));
        return {};
      }
      if (typeof msg.key === "string" && (msg.key.startsWith(FAVORITE) || msg.key.startsWith(UNFAVORITE))) {
        const on = msg.key.startsWith(FAVORITE);
        await favorite(msg.key.slice((on ? FAVORITE : UNFAVORITE).length), on);
        return {};
      }
      if (typeof msg.key === "string" && msg.key.startsWith(LEAVE)) {
        await leave(msg.key.slice(LEAVE.length), (question) => askGone(question, askerOf(current)), eraseAppData);
        return {};
      }
      if (typeof msg.key === "string" && msg.key.startsWith(REMOVE)) {
        await removeListed(msg.key.slice(REMOVE.length), (question) => askGone(question, askerOf(current)));
        return {};
      }
      if (typeof msg.key === "string" && msg.key.startsWith(DROP)) {
        await dropListed(msg.key.slice(DROP.length), (question) => askGone(question, askerOf(current)), eraseAppData);
        return {};
      }
      if (typeof msg.key === "string" && msg.key.startsWith(FORK)) {
        await forkListed(msg.key.slice(FORK.length), (forked) => new Promise((answer) => window.dispatchEvent(new CustomEvent<ForkAsk>(OPEN_FORK, { detail: { app: forked, answer } }))));
        return {};
      }
      if (typeof msg.key === "string" && msg.key.startsWith(IN_TRASH)) {
        const id = msg.key.slice(IN_TRASH.length);
        const { trash, sessionsUnread } = await loadTrash();
        // Unread, it may be there: its page says what it can.
        if (!sessionsUnread && !trash.some((t) => t.session && t.key === id)) throw new CloudError("no-file", "That isn't in Trash any more.");
        window.dispatchEvent(new CustomEvent(OPEN_AGENT_SESSION, { detail: id }));
        return {};
      }
      if (typeof msg.key === "string" && msg.key.startsWith(DOWNLOAD)) {
        await downloadListed(msg.key.slice(DOWNLOAD.length));
        return {};
      }
      if (typeof msg.key === "string" && msg.key.startsWith(TOOLS)) return { ...(await toolsOf(msg.key.slice(TOOLS.length))) };
      if (typeof msg.key === "string" && msg.key.startsWith(NEW_LOCATION)) {
        await addLocation(msg.key.slice(NEW_LOCATION.length));
        return {};
      }
      const id = typeof msg.key === "string" ? await liveFileToOpen(msg.key) : undefined;
      if (!id) throw new CloudError("no-file", "That file is gone.");
      window.dispatchEvent(new CustomEvent(OPEN_LIVE_FILE, { detail: id }));
      return {};
    }
    case "alto:set-title": {
      // The app names the file it runs, as a document names itself (alto.setTitle, whose comment in the SDK says when).
      let title = typeof msg.title === "string" ? msg.title.replace(/\s+/g, " ").trim().slice(0, 120) : "";
      // Someone else's file goes by its owner's name for it.
      if (!liveFile || !title || (await getLiveFile(liveFile.id))?.theirs) return {};
      // A cloud file its user owns: its name in their files too, until they rename it (workers/cloud/drive.ts). Anyone else's: no-file.
      if (liveFile.actor && parseLiveWorkerId(liveFile.actor)?.host === "cloud") {
        const named = await driveChange({ op: "rename", auto: true, app: did, id: liveFile.actor, name: title.replace(/[/\\]/g, "-") }).catch(() => undefined);
        // Its tab shows the name it has there: the one the person gave it, or this one. Unanswered, the one it had here.
        title = named?.file?.name ?? (await getLiveFile(liveFile.id))?.title ?? title;
      }
      // Its owner's name may have come meanwhile.
      if (!(await getLiveFile(liveFile.id))?.theirs) await updateLiveFile(liveFile.id, { title });
      return {};
    }
    case "alto:share-sheet": {
      // alto.share(id): the shell's one Share sheet for the file, the same for every app.
      const named = typeof msg.actor === "string" ? msg.actor : "";
      // With no file named, the one this frame runs. One still on this device has nobody to share it with yet: the
      // sheet opens all the same, says so, and offers to sign in (components/ShareSheet.tsx).
      const liveWorker = named || (liveFile?.actor ?? "");
      if (!liveWorker) {
        window.dispatchEvent(new CustomEvent(OPEN_SHARE, { detail: { appId: app.id, liveWorker: "", title: liveFile ? liveFileTitle(liveFile, app) : app.name } }));
        return {};
      }
      if (parseLiveWorkerId(liveWorker)?.host !== "cloud") throw new CloudError("bad-request", "Only files in the Alto cloud are shared here.");
      if (!(await ownFile(app.id, liveFile, liveWorker))) throw new CloudError("no-file", "That isn't one of this app's files.");
      await openShare(app.id, liveWorker, (await findLiveWorkerLiveFile(app.id, liveWorker))?.title);
      return {};
    }
    case "alto:share-file": {
      // Moves this file to the cloud as a live file: no owner, the link is
      // the key. Already live: its link.
      if (!liveFile) throw new CloudError("no-file", "This app runs no file to share.");
      const fileId = liveFile.id;
      // One share of a file at a time, in every window of the shell: a second asks after the first made its cloud
      // file, and gets that one's link, not a second cloud copy that edits apart from it.
      const once = <T>(fn: () => Promise<T>): Promise<T> => (navigator.locks ? navigator.locks.request(`alto:share-file:${fileId}`, fn) : fn());
      return once(async () => {
        const now = await getLiveFile(fileId);
        if (!now) throw new CloudError("no-file", "This file is gone.");
        if (now.kind === "cloud") throw new CloudError("bad-request", "Shared live files share with alto.share().");
        if (now.live) return { url: liveFileUrl(location.origin, now.live.id, now.live.key), created: false };
        const data = typeof msg.data === "string" ? msg.data : undefined;
        if (data === undefined) throw new CloudError("bad-request", "share-file needs the file's data as text.");
        if (byteLength(data) > MAX_FILE_BYTES) throw new CloudError("too-big", `Shared files are capped at ${MAX_FILE_BYTES / 1024} KB.`);
        const live = await createLiveText(did, data, await appHash(current));
        await updateLiveFile(now.id, { live });
        return { url: liveFileUrl(location.origin, live.id, live.key), created: true };
      });
    }
    case "alto:sign-in": {
      // Read afresh: a tab open since its sign-in ended still holds "signed-in", and would never go sign in.
      // Only from the signed-out state: a frame can't bounce a signed-in user away. Signed in, the app's next call
      // asks the broker again, which asks the host (and the host renews a stale broker cookie).
      if ((await loadAccount(true)).status === "signed-out") signIn(launchLinks.get(here) ?? `/apps/${here}`);
      return {};
    }
    case "alto:check-update": {
      // The app asks for its newest build now (alto.checkForUpdate): its feed, applied at once (updates.ts updateNow).
      const result = await updateNow(app.id);
      return { ...result };
    }
    case "alto:dbat-broker": {
      // An app's own call to a file on another host, or to its server: that host's broker, framed here the first time.
      const dbat = await brokerHelloFor(await callActor(msg.to, liveFile?.actor));
      return dbat ? { dbat } : {};
    }
    case "alto:dbat-connect":
      // An app whose target's host refused its token (login_required, consent_required): "Connect <host>", then its
      // broker again. Only the shell's question and the host's own page: the app learns only whether to ask again.
      {
        const actor = await callActor(msg.to, liveFile?.actor);
        const connected = await connectHost(actor);
        // Out of reach for no reason the person can fix here: the app shows its plain offline state, not a sheet.
        return connected ? { connected } : { connected, ...((await hostOffline(actor)) ? { offline: true } : {}) };
      }
    case "alto:dbat-build":
      // The build the app's own calls to a host name, held by that host first. Only that: the calls themselves go from
      // the app's origin with its own token, never through here.
      {
        // A file on another host: that host holds the build (host-client.ts), not the cloud.
        const named = parseLiveWorkerId(await callActor(msg.to, liveFile?.actor))?.host;
        const other = named && named !== CLOUD ? liveWorkerHost(named) : undefined;
        if (other?.holdBuild) return { hash: await other.holdBuild(backendApp(current), msg.again === true) };
        return { hash: await uploadedBuild(backendApp(current), msg.again === true) };
      }
  }
  throw new CloudError("unknown", "Unknown request.");
}


/**
 * The origin an app runs on. Production uses `<key>.<sandbox-domain>`: set
 * VITE_ALTO_SANDBOX_ORIGIN="https://{key}.apps.auiusercontent.com".
 * On localhost each app gets `<key>.localhost:10032`. Any other host has no
 * wildcard name for apps, and the sandbox runs no app on a host without one
 * (APP_HOST_SUFFIXES in workers/sandbox/src/config.ts): the origin built there
 * names no app, and launch refuses it (NO_APP_HOST).
 * VITE_ALTO_SANDBOX_PORT moves the dev sandbox to another port.
 */
export function sandboxOrigin(key: string): string {
  const template = import.meta.env.VITE_ALTO_SANDBOX_ORIGIN as
    | string
    | undefined;
  if (template) return template.replace("{key}", key);
  const port = (import.meta.env.VITE_ALTO_SANDBOX_PORT as string | undefined) || "10032";
  const { protocol, hostname } = location;
  if (hostname === "localhost" || hostname === "127.0.0.1") {
    return `http://${key}.localhost:${port}`;
  }
  return `${protocol}//${hostname}:${port}`;
}

/** Why apps can't run from this page's host, or undefined when they can (see sandboxOrigin). */
const NO_APP_HOST =
  !import.meta.env.VITE_ALTO_SANDBOX_ORIGIN && location.hostname !== "localhost" && location.hostname !== "127.0.0.1"
    ? `Apps can't run from ${location.hostname}: open Alto on localhost, or build it with VITE_ALTO_SANDBOX_ORIGIN.`
    : undefined;

/**
 * Warm the sandbox's shared connection on the keep origin, which names no app. Installed apps' origins
 * aren't looked up ahead of an open, since each lookup would tell the sandbox zone's DNS a salted label the person
 * isn't loading (AUI-856).
 */
export function warmSandbox(): void {
  if (!NO_APP_HOST) warmSandboxOrigin(sandboxOrigin(KEEP_LABEL));
}

/** Each app's frames launch() runs in this page, by app id. */
const appFrames = new Map<string, Set<HTMLIFrameElement>>();

/** Ends the app's running frames in this page: each goes to about:blank, so its pagehide runs and nothing writes after. */
async function stopFrames(appId: string): Promise<void> {
  await Promise.all(
    [...(appFrames.get(appId) ?? [])].map(
      (iframe) =>
        new Promise<void>((done) => {
          const timer = setTimeout(done, 2000);
          iframe.addEventListener("load", () => (clearTimeout(timer), done()), { once: true });
          iframe.src = "about:blank";
        }),
    ),
  );
}

/**
 * Erases what an app's origin stores (its local data and the sandbox's copy
 * of the bundle), in a hidden boot page. For deleting an app's last local
 * live file. Its frames open in this page stop first, so a running app can't
 * write its data back after the erase. Resolves once the sandbox says it is done.
 */
async function eraseOrigin(app: Pick<InstalledApp, "id" | "key" | "runsOn" | "remote" | "bundleId">, mark?: (step: EraseMark) => void): Promise<void> {
  mark?.("stop");
  await stopFrames(app.id);
  // The origin the app runs on now, with the salt it was opened with: the sandbox erases only this Alto's copy of the
  // app it names. On its erase page (workers/sandbox/src/erase-page.ts), not its boot page: the service worker never
  // answers that page, so a copy whose worker or boot page is broken still goes.
  const { url, key } = await eraseTarget(app, ERASE_PATH);
  await eraseAt(url, app.bundleId, key, mark);
}

/** Erases this Alto's copy of the app `id` on the erase page at `url`, with its copy key `key` when salted. */
async function eraseAt(url: string, id: string, key: string | undefined, mark?: (step: EraseMark) => void): Promise<void> {
  // Its companion origin may take 10 s (workers/sandbox/src/erase-copy.ts), the origin itself 15 s more.
  // Its error keeps the frame's code ("no-sandbox": no answer in time; else the sandbox's refusal), for the remove's
  // report, and with no answer, the step the page last said it was on ("load": it never started erasing). `begun`: it had
  // started, so some of the data may be gone.
  let step = "load";
  const onOther = (data: Record<string, unknown>) => {
    if (data.type === "alto:erase-step" && (data.step === "others" || data.step === "origin")) mark?.((step = data.step));
  };
  mark?.("load");
  await hiddenBootFrame(url, (post) => post({ type: "alto:erase", id, ...(key ? { key } : {}) }), ["alto:erased"], { timeoutMs: 60_000, onOther }).done.catch(
    (e: unknown) => {
      const begun = step !== "load";
      throw Object.assign(e as Error, { begun, ...((e as { code?: unknown }).code === "no-sandbox" ? { step } : {}) });
    },
  );
}

/**
 * Where an erase is, for its timing (remove-app.ts): stopping the app's frames and finding its origin, the erase page
 * loading, its old and companion origins going, the origin itself, then what the shell kept for it.
 */
export type EraseMark = "stop" | "load" | "others" | "origin" | "kept";

/**
 * Erases an app origin's data, and forgets what the sandbox held and what the shell kept for it, for live-files.ts.
 * `mark`: called as each step starts.
 */
export async function eraseAppData(given: Pick<InstalledApp, "id" | "name" | "install" | "key" | "runsOn" | "remote" | "bundleId" | "movedFrom" | "formerOrigins" | "moving">, mark?: (step: EraseMark) => void): Promise<void> {
  // A move of it under way ends first, and none starts meanwhile: it would copy what is being erased.
  const { moveLock } = await import("./did-moves");
  if (!navigator.locks) return eraseAll(given, mark);
  return navigator.locks.request(moveLock(given.id), { mode: "shared" }, () => eraseAll(given, mark));
}

async function eraseAll(given: Parameters<typeof eraseAppData>[0], mark?: (step: EraseMark) => void): Promise<void> {
  // As stored now: a relabel or a DID move in another tab may have changed where it runs since `given` was read.
  const now = await getApp(given.id);
  if (now && !sameInstall(now, given)) throw replaced(given.name);
  const app = now ?? given;
  // The copies it left behind (origins.ts formerOriginsOf: a relabel, a DID move), which kept the data they carried over:
  // found before anything is erased.
  const former = await formerOriginsOf(app);
  await eraseOrigin(app, mark);
  try {
    await Promise.all(former.map((o) => eraseAt(`${sandboxOrigin(o.runsOn)}${ERASE_PATH}`, o.bundleId, o.key).catch(() => {})));
    mark?.("kept");
    await forgetKept(app.id);
    await updateApp(app.id, { sandbox: undefined });
  } catch (e) {
    throw Object.assign(e as Error, { begun: true });
  }
}

/** True when the origin belongs to this app alone, so what it holds is ours. */
function isPrivateOrigin(origin: string, key: string) {
  return new URL(origin).hostname.split(".")[0] === key;
}

/** How an open reached the app. */
type OpenPath =
  | "direct" // iframe pointed straight at the app; no boot page
  | "boot-cached" // boot page, bundle already in the sandbox
  | "boot-transfer" // boot page, bundle sent over postMessage
  | "boot-range"; // boot page, signed bundle read from its URL (streamed when cold, by range for gaps)

export interface OpenTiming {
  ms: number;
  path: OpenPath;
}

interface LaunchHandlers {
  onError: (message: string, code?: string) => void;
  /** The app's own document has loaded; safe to show the frame. */
  onAppLoaded: (timing: OpenTiming) => void;
  /** The frame must be hidden again (a direct open fell back to booting). */
  onHide: () => void;
  /**
   * The app's page moved (load, pushState, hash change). `step`: a step the shell takes into its own history, with the
   * page's history state, once the shell owns the page's history (alto:own-history). `owned`: whether the page says
   * the shell owns it now (undefined from an older sandbox).
   */
  onLocation?: (path: string, step: { push: boolean; state: unknown; owned?: boolean }) => void;
  /** The count the app wants on its tab (alto.setBadge), a whole number, 0 or more; 0 as each launch or reboot starts. */
  onBadge?: (count: number) => void;
  /** The app asked for a fresh launch (alto.restart()): a new frame, with the grants as they are now. */
  onRestart?: () => void;
  /** The sandbox verified the app's signature and identity. */
  onIdentity?: (identity: VerifiedSummary) => void;
  /**
   * What the app's backend calls found about the person's access to the file this frame runs: signed out, the
   * sign-in not readable just now, not a member of its LiveWorker, or (null) an answer that clears what the last one
   * found. A refusal from another LiveWorker than the file's says nothing about the file. `unread`: the file never
   * opened here, and won't as things are, so whatever the app draws isn't it.
   */
  onAccess?: (problem: AccessProblem | null, unread: boolean) => void;
  /**
   * The frame is shown outside a tab (Developer's preview): a file of its own the app opens or makes
   * (alto.files.open(address), newLiveFile(), openLiveFile()) comes here, by its live file's id, not to a tab.
   */
  onOpenFile?: (id: string) => void;
  /** What the app says is selected in it (alto.setSelection); null for nothing, and once its page goes. */
  onSelection?: (selection: EmbeddedSelection | null) => void;
  /** The frame is the assistant's, in its panel: its key was pressed there, which closes the panel. */
  onAssistantKey?: () => void;
}

/**
 * sign-in-required: signed out, and the app's server (its route handlers) answered so: it runs only signed in.
 * needs-account: signed out, and the app asked for a file, which it keeps in accounts alone (files.ts keepsFilesOnHosts).
 * missing: the file was deleted or never was there; no-answer: its host didn't answer. Both only of a file not read yet.
 */
export type AccessProblem = "signed-out" | "sign-in-required" | "unreachable" | "no-answer" | "not-member" | "missing" | "needs-account";
/** What keeps a file not read yet from opening until something changes; the rest passes, and an app may show what it kept of the file meanwhile. */
const SHUT = new Set<AccessProblem | null>(["signed-out", "not-member", "missing"]);
/** What an app asks for a file with: alto.files.open() and create(), and alto.newLiveFile(). */
const WANTS_FILE = new Set(["alto:files-open", "alto:files-new", "alto:new-grain"]);

interface LaunchOptions {
  /**
   * The frame is covered while it loads, not hidden, so it paints (AppView's panes): it shows once its page has painted
   * and released its holds (alto.delayShow()). Otherwise at its page's load, as a hidden frame doesn't paint.
   */
  paints?: boolean;
  /** A first Store install can already have boot.html loading in this iframe. */
  early?: StoreBoot;
  /** Land on this path instead of the primary document. */
  startPath?: string;
  /** Remember what the sandbox holds (installed apps only). Default true. */
  persist?: boolean;
  /** The live file (file) this frame runs; the SDK reads it (alto.liveFile()). */
  liveFile?: LiveFile;
  /** The frame is a page another app shows (src/lib/embeds.ts): who, the selection there, and where its height goes. */
  embed?: EmbedOf;
  /** The frame is the assistant's, in its panel: what it hears of what is in front (assistant.ts). No other frame has it. */
  front?: Front;
  /** Keeps the hosting tab awake while background work (AI stream, voice capture, prompts/pickers) runs. */
  hold?: () => () => void;
  /** Whether the person can see the frame now. Default: whenever the window shows. */
  looked?: () => boolean;
  /**
   * Settles once the person sees the frame: a frame that loads behind what shows (a hover or a press warming it up,
   * src/lib/opening.ts, or a tab launched in the background) puts no question to them till then (permission prompts,
   * and shell actions, shell-actions.ts: tabs, pickers, dialogs, sign-in, Alto's delete and fork questions), so pointing at an app never asks anything. Such a call waits;
   * one a grant already answers doesn't. A frame stopped unseen ends the waits: each is refused ("closed"), so its
   * awake hold goes too. Default: seen.
   */
  seen?: Promise<void>;
}


/** Show the frame anyway if the app never reports back. */
const REVEAL_TIMEOUT_MS = 8000;
/** After its page's load, how long the frame waits for the page's first paint (alto:painted) before it shows anyway. */
const PAINT_WAIT_MS = 1500;
/** After its page's load, how long holds the page took (alto.delayShow()) keep the frame from showing at most. */
const HOLD_MAX_MS = 5000;
/** Grace window after iframe removal so cross-process `pagehide` writes (`alto:backend`, `alto:live-file`) finish before ports close. */
const PAGEHIDE_FLUSH_MS = 1500;

let openStart: number | undefined;

/** Call when the user asks to open an app; the open is timed from here. */
export function markOpenStart(startTime = performance.now()) {
  openStart = startTime;
  performance.mark("alto:open-start", { startTime });
}

function takeOpenStart() {
  const start = openStart ?? performance.now();
  openStart = undefined;
  return start;
}

/**
 * A frame shown outside a tab's pane (a page another app shows, a widget on Home), kept on its app's build as a pane is
 * (AppView): `start` runs it on `target`, and again on a newer build once one is applied and nothing in it waits.
 * `shows`: it only shows a file, and nobody works in it. `onPause`: it went for a moment (let-go.ts). Answers what takes
 * it away.
 */
async function keepOnBuild(target: InstalledApp, start: (app: InstalledApp, hold: () => () => void) => Promise<{ frame: HTMLIFrameElement; stop: () => void }>, { hold, onPause, shows = false }: { hold?: () => () => void; onPause?: () => void; shows?: boolean } = {}): Promise<() => void> {
  let work = 0;
  const counted = () => {
    const release = hold?.();
    let held = true;
    work++;
    return () => {
      if (held) work--;
      held = false;
      release?.();
    };
  };
  let ended = false;
  let at: Awaited<ReturnType<typeof start>> | undefined = await start(target, counted);
  let waiting: (() => void) | undefined;
  const stop = () => {
    // The frame first, so what its page writes as it goes still reaches its ports.
    at?.frame.remove();
    at?.stop();
    at = undefined;
  };
  const run = (next: InstalledApp) => {
    target = next;
    waiting?.();
    void start(next, counted).then((now) => {
      at = now;
      if (ended) stop();
    });
  };
  const looked = () => document.visibilityState === "visible";
  const read = async () => {
    const next = await getApp(target.id);
    if (ended || !at || !next || next.hash === target.hash || next.bundleId !== target.bundleId) return;
    waiting?.();
    waiting = whenQuiet({
      frames: () => (at ? [at.frame] : []),
      working: () => work > 0,
      looked,
      move: () => {
        stop();
        run(next);
      },
    });
  };
  const off = onAppsChanged(() => void read());
  // While the app moves to another DID (let-go.ts): it goes, and comes back as the app then is.
  const free = holds({
    appId: target.id,
    running: () => !!at,
    ...(shows ? {} : { use: { frames: () => (at ? [at.frame] : []), working: () => work > 0, looked } }),
    pause: () => {
      waiting?.();
      stop();
      onPause?.();
    },
    resume: () => void getApp(target.id).then((now) => !ended && run(now ?? target)),
  });
  return () => {
    ended = true;
    off();
    free();
    waiting?.();
    stop();
  };
}

/** How a frame outside a tab's pane is doing: shown or not, or not opening and why. */
type InBox = { loaded(on: boolean): void; fail(why: string): void };

/**
 * `app` in a frame of its own in `box`, with its grants, kept on its build: a page another app shows (`embed`), or with
 * none a file to use, which a permission it is given starts again (`restart`).
 */
const frameIn = (box: HTMLElement, app: InstalledApp, embed: EmbedOf | undefined, on: InBox & { restart?(): void; key?(): void }, { hold, ...opts }: Pick<LaunchOptions, "startPath" | "liveFile" | "hold" | "front">) =>
  keepOnBuild(
    app,
    async (target, hold) => {
      const grants = await grantsOf(target.bundleId);
      const frame = document.createElement("iframe");
      frame.referrerPolicy = "no-referrer";
      frame.title = target.name;
      // Without the clipboard for a shown page: it can't ask for it, and nothing restarts it.
      frame.allow = frameAllowFor(target.permissions, embed ? { ...grants, clipboard: undefined } : grants, target.apis);
      box.append(frame);
      // The assistant's own file, unread here: the panel says so, as its tab would, not what the app draws without it.
      const onAccess = opts.front && ((_: AccessProblem | null, unread: boolean) => unread && on.fail("Alto can't open this file here."));
      return { frame, stop: launch(frame, target, { onError: on.fail, onAppLoaded: () => on.loaded(true), onHide: () => on.loaded(false), ...(on.restart && { onRestart: on.restart }), onAccess, onAssistantKey: on.key }, { ...opts, ...(opts.liveFile && { liveFile: { ...opts.liveFile, did: target.bundleId } }), embed, hold }) };
    },
    { hold, onPause: () => on.loaded(false) },
  );

/** This device's live file `id` opened in `box` as its tab runs it, with the person's role: Browse's file to use, and the assistant's home file. */
async function openToUse(box: HTMLElement, id: string | undefined, on: InBox & { key?(): void }, opts: Pick<LaunchOptions, "hold" | "front">): Promise<() => void> {
  let ended = false;
  let stop = () => {};
  const run = async () => {
    const liveFile = id === undefined ? undefined : await getLiveFile(id);
    const target = liveFile && (await appForLaunch(liveFile.app));
    if (!target) throw new CloudError("no-file", "That file is gone.");
    const restart = () => {
      stop();
      on.loaded(false);
      run().catch((e: unknown) => on.fail(told(e).message));
    };
    const end = await frameIn(box, target, undefined, { ...on, restart }, { ...opts, liveFile });
    if (ended) end();
    else stop = end;
  };
  await run();
  return () => {
    ended = true;
    stop();
  };
}

/** The assistant's panel (components/AssistantPanel.tsx): the app's home file in `box`, found or made as opening the app does, hearing `front`. `on.file`: its live file; `on.key`: the assistant's key was pressed in it. Answers what takes it away. */
export async function showAssistant(box: HTMLElement, appId: string, front: Front, on: InBox & { file(id: string): void; key(): void }): Promise<() => void> {
  const id = await openApp(appId);
  if (!id) throw new CloudError("cancelled", "Nothing was opened.");
  on.file(id);
  return openToUse(box, id, on, { hold: startWork, front });
}

/** What Browse puts before a file's key, in place of an address, for the file to use and not only see. `opensHere` in alto.files.all() says this shell has it. */
const USE = "use:";

/**
 * How Alto shows another app's page in `app`'s frame (embeds.ts): an app installed here, launched in a frame of its
 * own with its grants, on the app's file the person opened last here (none: the page runs without one; never a new
 * one). A file (alto.embedFile) is the cloud's file at its address, for the person here (embed-file.ts), in the app
 * that opens it, as opening the address gets that app (ShareOpen's appForLink); it runs on this device's live file for
 * it, else on one made for this frame alone, kept nowhere: shown in another app, it isn't opened, so it isn't in Recent.
 * Browse alone opens one to use (USE): the file as its own tab runs it, with the person's role. Browse is Alto's own, by
 * its DID, as Home is, so it asks the file's app nothing and can't be the app whose trick a click is (embeds.ts).
 * A page that didn't show goes to `app`'s log.
 */
function embedShell(app: InstalledApp, hold?: () => () => void): EmbedShell<InstalledApp> {
  return {
    async find(did) {
      // By its DID, or one it moved from or is to move to (did-moves.ts): the page names the app as it knew it.
      const listed = (await (await import("./did-moves")).movedApp(did)).app;
      return (listed && (await appForLaunch(listed.id))) ?? null;
    },
    async mount(box, target, path, embed, on) {
      return frameIn(box, target, embed, on, { startPath: path, liveFile: (await liveFilesOf(target.id))[0], hold });
    },
    async openFile(box, address, embed, on) {
      if (isBrowseApp(app.bundleId) && address.startsWith(USE)) return openToUse(box, await liveFileToOpen(address.slice(USE.length)), on, { hold });
      const file = await fileToEmbed(address, {
        origin: location.origin,
        resolve: resolvePath,
        app: async (at) => {
          const { appForLink } = await import("../pages/ShareOpen");
          const got = await appForLink(at.app, at.hash, address, alreadyOffered(at));
          return (await appForLaunch(got.id)) ?? null;
        },
      });
      if ("refused" in file) {
        on.refuse(file.refused);
        return () => {};
      }
      const target = file.app;
      const kept = (await liveFilesOf(target.id)).find((g) => g.actor === file.actor);
      const liveFile: LiveFile = kept ?? { id: crypto.randomUUID(), app: target.id, did: target.bundleId, kind: "cloud", actor: file.actor, from: "file", createdAt: Date.now() };
      return frameIn(box, target, embed, on, { liveFile, hold });
    },
    cleanText,
    report: (text) => pushLog(app.id, { level: "error", text, time: Date.now() }),
  };
}

/**
 * A file on Home, itself (a file shown as a widget, components/FileWidgets.tsx): the file in its own app, in a frame of
 * its own in `box`, run as a file another app shows is (embedShell's openFile): read-only whoever's it is, never moved
 * to a host, and without the clipboard. Home is Alto's own page, so it asks the file's app nothing: alto.embeddableFiles
 * is an app's say over what other apps show. `liveFile`: this device's live file for it, or one made for this frame
 * alone, kept nowhere, so showing a file doesn't open it. Answers what takes the frame away.
 */
export async function showFileIn(box: HTMLElement, appId: string, liveFile: LiveFile, on: { loaded(on: boolean): void; fail(why: string): void }): Promise<() => void> {
  const app = await appForLaunch(appId);
  if (!app) {
    on.fail("Its app is gone.");
    return () => {};
  }
  const embed: EmbedOf = { by: { did: `did:web:${location.hostname}`, name: PRODUCT_NAME }, selection: { get: () => null, subscribe: () => () => {} }, onSize: () => {}, role: "viewer" };
  return keepOnBuild(
    app,
    async (target) => {
      const grants = await grantsOf(target.bundleId);
      const frame = document.createElement("iframe");
      frame.referrerPolicy = "no-referrer";
      frame.title = liveFileTitle(liveFile, target);
      // Nothing in it takes focus or a press: Home's own widget under it opens the file.
      frame.tabIndex = -1;
      frame.allow = frameAllowFor(target.permissions, { ...grants, clipboard: undefined }, target.apis);
      box.append(frame);
      // The app may have moved to another DID while the frame was away: its file is that DID's now.
      // A file that can't be read here (signed out, say): Home's card says so, not what its app draws without it.
      const onAccess = (_: AccessProblem | null, unread: boolean) => unread && on.fail("Alto can't open this file here.");
      return { frame, stop: launch(frame, target, { onError: on.fail, onAppLoaded: () => on.loaded(true), onHide: () => on.loaded(false), onAccess }, { liveFile: { ...liveFile, did: target.bundleId }, embed, persist: false }) };
    },
    { shows: true, onPause: () => on.loaded(false) },
  );
}

/**
 * Opens the app in `iframe`.
 *
 * If the app's private sandbox origin already holds this exact bundle, the
 * iframe goes straight to the app's URL and the service worker serves it.
 * Otherwise it loads the boot page, which skips the bundle transfer when the
 * stored hash matches. Either way the frame stays hidden until the app shows:
 * at its first paint after DOMContentLoaded (with `paints`, a pane), else once
 * its document has loaded. Returns a cleanup function.
 */
/** How often an app's badge changes on its tab at most (alto.setBadge). */
const BADGE_MS = 250;

/** The moves to a gone build's newest going on now (launch's moveOn), by app and build. */
const movesGoing = new Map<string, Promise<boolean>>();

export function launch(
  iframe: HTMLIFrameElement,
  app: InstalledApp,
  { onError: shown, onAppLoaded, onHide, onLocation, onBadge, onRestart, onIdentity, onAccess, onOpenFile, onSelection, onAssistantKey }: LaunchHandlers,
  { startPath, persist = true, liveFile, embed, front, early, paints = false, hold, looked = () => document.visibilityState === "visible", seen: shows = Promise.resolve() }: LaunchOptions = {},
): () => void {
  // Settles once the person sees the frame (LaunchOptions.seen); stopped unseen, it is refused, ending every wait on it.
  let unseen = (_: Error) => {};
  const seen = new Promise<void>((resolve, reject) => {
    unseen = reject;
    void shows.then(resolve);
  });
  seen.catch(() => {});
  const abort = new AbortController();
  // An app a link brought waits for the person's first press in it for whatever needs one (first-open.ts).
  const waiting = unpressed(app);
  /** The person's presses in this app. */
  const presses = framePresses(iframe);
  /** Ends the wait on the person's yes to Alto, also where it can't be kept. */
  let saidYes = () => {};
  const pressed = waiting ? Promise.race([firstPress(presses, app, abort.signal), new Promise<void>((done) => (saidYes = done))]) : Promise.resolve();
  pressed.catch(() => {});
  /**
   * The one way to wait for that press. In a browser that doesn't say where a press was, one here may not be sure (another
   * app is in sight too): then Alto asks, so that no wait is without an end the person can see. After a no, a press asks
   * again a minute later at the earliest.
   */
  const started = (): Promise<void> => {
    if (waiting && !TELLS_PRESS && !settled && !disposed) unsure ??= setInterval(askStarted, 500);
    return pressed;
  };
  let unsure: ReturnType<typeof setInterval> | undefined;
  let quietUntil = 0;
  let settled = false;
  /** When the frame's page last told of a press (alto:pressed). It may make that up, so it leads to a question at most. */
  let toldAt = -Infinity;
  void pressed.then(() => ((settled = true), clearInterval(unsure)), () => {});
  const askStarted = () => {
    if (performance.now() < quietUntil || !(pressedIn(iframe) || mayBePressed(toldAt))) return;
    quietUntil = Infinity;
    void presses.settled()
      .then(() => showing(async () => {
        // Pressed here for sure, started elsewhere or closed meanwhile.
        const now = await getApp(app.id);
        if (disposed || settled || presses.latest() || !unpressed(now) || !(await askStart(app))) return;
        await pressedInAlto(app.id, true).catch(() => say(`${app.name} started, but Alto couldn't keep that on this device. It asks again the next time you open it.`, true));
        saidYes();
      }))
      .catch(() => {})
      .finally(() => (quietUntil = performance.now() + 60_000));
  };
  let stopMove: (() => void) | undefined;
  // A press in a file someone shared with the person is their yes to its app knowing who they are, as Join is: a sure
  // one, so with none it isn't told.
  const file = app.fromLink && !embed && parseLiveWorkerId(liveFile?.actor)?.host === CLOUD ? liveFile!.actor : undefined;
  if (file) void presses.next(abort.signal).then(() => currentApp()).then((a) => tellAgreed(backendApp(a), file)).catch(() => {});
  // Its hosts are allowed from then on, for a page that was told its build before.
  if (waiting && app.network?.length) void pressed.then(() => currentApp()).then((a) => uploadedBuild(backendApp(a))).catch(() => {});
  // A file on this device it began on moves to the person's host after that, as a first open's does before the page
  // loads. The frame starts again on it, so only where nobody sees: once its pane or the window is out of sight and
  // nothing in it waits to be saved. Else the next open moves it (alto:hello), or Share, which needs it there.
  const local = !embed && app.movesIn && liveFile?.kind === "local" && !liveFile.live ? liveFile.id : undefined;
  const moveIn = async (): Promise<string | undefined> => {
    if (!local || !onRestart || disposed) return undefined;
    const [a, file] = await Promise.all([currentApp(), getLiveFile(local)]);
    const actor = file?.kind === "local" ? await moveToHost(a, local) : file?.actor;
    if (actor && !disposed) onRestart();
    return actor;
  };
  if (waiting && local) {
    void pressed.then(() => {
      if (!disposed) stopMove = whenQuiet({ frames: () => [iframe], working: () => capPorts.size > 0 || looked(), looked, move: () => void moveIn().catch(() => {}) });
    }, () => {});
  }
  /**
   * Runs `act`, which puts something of the shell's before the person (a dialog, a sheet, a tab, its words) for this
   * app: once they see the frame, and within the app's limit (shell-actions.ts). Every message that does so goes through
   * here, or, where it needs the person's press in the frame, through refusal below: nothing else asks mayAct.
   */
  const showing = async <T>(act: () => T | Promise<T>): Promise<T> => {
    await seen;
    if (!mayAct(app.id)) throw new CloudError("rate-limited", RATE_LIMITED);
    return act();
  };
  /** Why what the app asks for isn't opened now: no press of the person's in its frame (`needs` says so), or over its limit. Synchronous, so the press still counts for the browser. */
  const refusal = (pressed: boolean, needs: string): { error: string; message: string } | undefined =>
    !pressed ? { error: "needs-user-gesture", message: needs } : !mayAct(app.id) ? { error: "rate-limited", message: RATE_LIMITED } : undefined;
  // requestPermission, but a question waits till the person sees the frame (seen); an answer they gave doesn't.
  const ask = async (a: InstalledApp, cap: Capability) => {
    if (!(await grantsOf(a.bundleId))[cap] && !(await seen.then(() => true, () => false))) return false;
    return requestPermission(a, cap);
  };
  // Every way this frame can't open the app is a refusal the person didn't choose: shown, and filed under the app.
  const onError = (message: string, code?: string) => {
    reportOpenRefusal(app, code, message, liveFile?.actor);
    shown(message, code);
  };
  // Set once the app is placed (src/lib/origins.ts): an app still on an old label is put on its origin first, where it
  // starts fresh. Until then no message is the app's.
  let origin = "";
  // The frame's alto.agents.watch: its sessions, posted to it alone as they change, until it stops watching or closes.
  let unwatchAgents: (() => void) | undefined;
  const agentsWatch: AgentsWatch = {
    watch: (file, first) => {
      unwatchAgents?.();
      unwatchAgents = watchAgents(file, first, (sessions) => iframe.contentWindow?.postMessage({ type: "alto:agents", sessions }, origin));
    },
    unwatch: () => {
      unwatchAgents?.();
      unwatchAgents = undefined;
    },
  };
  const start = takeOpenStart();
  let disposed = false;
  let path: OpenPath = "boot-cached";
  let revealed = false;
  let hash = app.hash;
  // The build this frame runs is gone from its host (its feed keeps only its newest builds): the app moves to the
  // feed's newest whatever its update setting (an app set to ask or off kept a build that no longer exists, so there is
  // nothing left to ask: its setting holds for the next update), with every check an update makes (updates.ts
  // updateNow), and its frame relaunches there. One move per build: a build moved to that is gone too, or a feed with
  // nothing newer, shows the error instead of booting again. True once it moved.
  const moves = new Map<string | undefined, Promise<boolean>>();
  const moveOn = () => {
    const from = app.bundleHash;
    let move = moves.get(from);
    if (!move) {
      // Frames of one app that find its build gone at once (two of its files) share one move: a second ask would be
      // within updateNow's wait, answer none, and fail its frame.
      const key = `${app.id} ${from}`;
      move = movesGoing.get(key);
      if (!move) {
        move = isHosted(app) && !app.followsUrl ? updateNow(app.id).then(async (r) => r.status === "updated" && (await getApp(app.id))?.bundleHash !== from, () => false) : Promise.resolve(false);
        movesGoing.set(key, move);
        void move.finally(() => movesGoing.delete(key));
      }
      moves.set(from, move);
    }
    return move;
  };
  // Data ports (`alto:backend`, `alto:live-file`) drain briefly on unmount so cross-process `pagehide` flushes complete;
  // capability ports (`alto:ai`, `alto:voice`) stop immediately.
  const dataPorts: (() => void)[] = [];
  // A call leaves the set when it ends (`ended`), so a tab kept open doesn't keep every past call.
  const capPorts = new Set<() => void>();
  const capPort = (serve: (ended: () => void) => () => void) => {
    const stop = serve(() => capPorts.delete(stop));
    capPorts.add(stop);
  };
  const stopCapPorts = () => {
    const all = [...capPorts];
    capPorts.clear();
    for (const close of all) close();
  };
  // What the backend calls last found about the person's access (onAccess).
  let problem: AccessProblem | null = null;
  // Whether the frame's file has answered it.
  let read = false;
  const unread = () => !read && !!liveFile?.actor && SHUT.has(problem);
  const found = (next: AccessProblem | null) => {
    if (next === problem) return;
    problem = next;
    onAccess?.(next, unread());
  };
  // Signed in since, from another tab: signed out is over, though the app may make no call whose answer says so.
  let signedIn = accountNow().status === "signed-in";
  const offAccount = onAccount(() => {
    const was = signedIn;
    signedIn = accountNow().status === "signed-in";
    if (!signedIn || was) return;
    // The app gave up on a file it couldn't read: it starts over.
    if (problem === "signed-out" && unread()) onRestart?.();
    else if (problem === "signed-out" || problem === "sign-in-required") found(null);
  });
  // The person's role in each LiveWorker this frame's calls reached, as the last answer said (null: not on it). The
  // first role heard is no change; a role after none (granted) is, and so is none after anything.
  const roles = new Map<string, Role | null>();
  const heard = (liveWorker: string, heardRole: Role | null) => {
    // A file another app shows hears itself a viewer at most, as its host caps its calls (embed.role).
    const role = heardRole && embed?.role ? "viewer" : heardRole;
    const was = roles.get(liveWorker);
    roles.set(liveWorker, role);
    if (role !== was && (role === null || was !== undefined)) iframe.contentWindow?.postMessage({ type: "alto:access", actor: liveWorker, role }, origin);
  };
  let latest: Promise<InstalledApp> | undefined;
  const currentApp = () => (latest ??= getApp(app.id).then((a) => a ?? app));
  const offApps = onAppsChanged(() => (latest = undefined));
  /** Keeps what this frame's open found of its app, and reads the app again: Alto's questions say who it is by (publisher.ts), as checked now. */
  const saveApp = async (...write: Parameters<typeof updateApp>) => {
    await updateApp(...write);
    latest = undefined;
  };

  // While the shell checks the build a boot page says it opened (handleBootLoaded): a reveal waits for it.
  let checking = false;
  let revealWhenChecked = false;
  // The app's badge: its last count within BADGE_MS goes on, so an app that sets it in a loop redraws nothing more often.
  let badge = 0;
  let badgeTimer: ReturnType<typeof setTimeout> | undefined;
  const clearBadge = () => {
    clearTimeout(badgeTimer);
    badgeTimer = undefined;
    onBadge?.(0);
  };
  clearBadge();
  const reveal = () => {
    if (revealed || disposed) return;
    if (checking) {
      revealWhenChecked = true;
      return;
    }
    revealed = true;
    clearTimeout(timer);
    clearTimeout(wait);
    const ms = Math.round(performance.now() - start);
    performance.measure("alto:open", { start, end: performance.now() });
    appVisible(app.bundleId);
    console.info(`[alto] ${app.name} ready in ${ms} ms (${path})`);
    onAppLoaded({ ms, path });
  };
  let timer = setTimeout(reveal, REVEAL_TIMEOUT_MS);
  // With `paints`, the app's page shows once it has painted after DOMContentLoaded (alto:painted, inject.ts) and every
  // hold it took (alto.delayShow()) is released, without waiting on slow subresources at window.load. A page with no
  // paint to report shows PAINT_WAIT_MS after its load; holds last HOLD_MAX_MS from it. A frame out of sight (an
  // inactive tab) doesn't paint, and shows by those waits.
  let appLoaded = false;
  let painted = false;
  let held = false;
  const holds = new Set<string>();
  let wait: ReturnType<typeof setTimeout> | undefined;
  const settle = () => {
    if (!paints) {
      if (appLoaded) reveal();
      return;
    }
    if (!holds.size && (painted || (appLoaded && held))) reveal();
  };
  /** The build checked out: a reveal it held back happens now. */
  const checked = () => {
    checking = false;
    if (revealWhenChecked) {
      revealWhenChecked = false;
      reveal();
    } else settle();
  };
  /** The frame goes back to loading (a reboot): hidden again if it showed, and the next page's paint and holds count. */
  const hide = () => {
    checking = revealWhenChecked = false;
    clearBadge();
    appLoaded = painted = held = false;
    holds.clear();
    clearTimeout(wait);
    if (!revealed) return;
    revealed = false;
    onHide();
    timer = setTimeout(reveal, REVEAL_TIMEOUT_MS);
  };
  const onAppLoad = () => {
    appLoaded = true;
    settle();
    if (revealed) return;
    const at = performance.now();
    clearTimeout(wait);
    wait = setTimeout(() => {
      if (!holds.size) return reveal();
      wait = setTimeout(reveal, HOLD_MAX_MS - (performance.now() - at));
    }, PAINT_WAIT_MS);
  };

  let verifyKeys = false;
  let bootKey: string | undefined;
  const keyed = () => (bootKey ? { key: bootKey } : {});
  // Every boot starts hidden: a reboot (a gone build, revoked keys, a direct open with nothing stored) hides a frame
  // that showed.
  const boot = (recheck = false, bootUrl?: string) => {
    hide();
    verifyKeys = recheck;
    frame.clear();
    path = "boot-cached";
    if (bootUrl) {
      frame.openBoot(bootUrl);
      return;
    }
    // Resolves the app's placed origin and copy key for salted origins (src/lib/origins.ts).
    void bootTarget(app).then(
      ({ url, key }) => {
        if (disposed) return;
        bootKey = key;
        frame.openBoot(url);
      },
      (error: unknown) => onError(error instanceof Error ? error.message : String(error)),
    );
  };

  // The pages of other apps this frame shows (src/lib/embeds.ts), from its first alto:embed; none for a shown page.
  let embeds: ReturnType<typeof serveEmbeds> | undefined;
  // A shown page hears the selection of the app that shows it as it changes.
  const offSelection = embed?.selection.subscribe(() => frame.post({ type: "alto:selection", selection: embed.selection.get() }));

  // The assistant's page asked for what is in front (alto.onAssistantContext, alto.onSelection): it hears each change of
  // either from then on.
  let offFront: (() => void) | undefined;
  /** alto.onInstalled's listeners in this frame, by the ids the page gave them. */
  const watches = new Map<string, () => void>();
  let sent: string[] = [];
  const tellFront = () => {
    const { context, selection } = front!.get();
    const now = [JSON.stringify(context), JSON.stringify(selection)];
    if (now[0] !== sent[0]) frame.post({ type: "alto:assistant-context", context });
    if (now[1] !== sent[1]) frame.post({ type: "alto:selection", selection });
    sent = now;
  };

  /** The boot page's alto:ready: what it should load. */
  let bootGen = 0;
  const answerReady = async (gen: number) => {
    hash ??= await sha256Hex(app.bundle);
    if (disposed || gen !== bootGen) return;
    if (app.remote) {
      // An app from a URL: the boot page checks the origin is its URL's.
      frame.post({ type: "alto:remote", url: app.remote.url, start: app.remote.start, path: startPath });
    } else if (app.bundleUrl) {
      // An app its host serves (src/lib/hosted.ts): the boot page reads its head (streamed when cold), checks it like an install,
      // and the service worker streams and serves the rest. Pinned to its build (`hash`) unless it follows its URL.
      path = "boot-range";
      const pin = !app.followsUrl && app.bundleHash ? { hash: app.bundleHash } : {};
      frame.post({
        type: "alto:load-range",
        url: app.bundleUrl,
        did: app.bundleId,
        ...pin,
        ...keyed(),
        path: startPath,
        ...(verifyKeys ? { recheck: true } : {}),
        trust: sandboxTrust(app),
      });
    } else {
      // `bundleHash` pins the build: `hash` is only the label the origin keeps it under, which the app's code can write.
      const bundleHash = await appHash(app);
      if (disposed || gen !== bootGen) return;
      frame.post({ type: "alto:open", hash, bundleHash, ...keyed(), path: startPath, ...(verifyKeys ? { recheck: true } : {}), trust: sandboxTrust(app) });
    }
  };

  let stopChecking: (() => void) | undefined;
  const observe = (trust: Trust | undefined, build: string | undefined) => {
    stopChecking?.();
    stopChecking = watchKeys(trust, (next, revoked) => {
      app = { ...app, trust: next };
      const checkedAt = trust?.identity?.verifiedAt;
      if (persist) void saveApp(app.id, { trust: next, ...(revoked && { sandbox: undefined }) }, {
        when: (saved) => saved.hash === build && saved.bundleId === app.bundleId && saved.trust?.identity?.verifiedAt === checkedAt,
      });
      trust = next;
      if (!revoked) return;
      frame.clear("about:blank");
      stopCapPorts();
      for (const close of dataPorts.splice(0)) close();
      boot(true);
    });
  };

  /**
   * The boot page's alto:loaded. Its origin is the app's, whose code can answer in its place (AUI-888): another window
   * of the app's origin can script a fresh boot page, and the origin's records are the app's to write. So the shell
   * keeps nothing the answer says: the build must be the one the shell holds (or, for a bundle that follows its URL,
   * the one the shell reads there itself), and the identity is the shell's own read of the DID (confirmTrust). An
   * answer naming another build is a failed boot: the frame goes.
   */
  const handleBootLoaded = (data: BootLoadedData) => {
    bootGen++;
    verifyKeys = false;
    const loadedApp = app;
    const kept = app.trust;
    // The build the shell asked for: its own hash of what it holds (answerReady), or the one its host was read as.
    const expected = hash ?? app.hash;
    // Not shown until the build checks out (reveal waits on it; no message of the app's ends it). A boot begun since
    // answers for itself.
    const gen = bootGen;
    checking = true;
    void (async () => {
      const bundleHash = loadedApp.remote ? loadedApp.hash : await appHash(loadedApp).catch(() => undefined);
      const url = loadedApp.followsUrl ? loadedApp.bundleUrl : undefined;
      const check = await checkLoadedBuild(data, { hash: expected, bundleHash }, url ? {
        did: loadedApp.bundleId,
        // Its keys as its DID lists them now, so the publisher's new key goes through.
        read: async () => {
          const read = await readHosted(url, loadedApp.bundleId);
          return { ...read, rangeHash: `range:${hex(await sha256(read.head.block))}` };
        },
      } : undefined).catch((error: unknown) => ({ status: "unconfirmed" as const, error }));
      if (disposed || gen !== bootGen) return;
      if (check.status === "mismatch") return refuseBuild();
      checked();
      // Couldn't read the app's URL to confirm a move: it runs, and its records stay on the build they pin, which the
      // next open checks again.
      if (check.status === "unconfirmed") {
        // Watched for revoked keys all the same, by the trust it has.
        observe(app.trust, expected);
        pushLog(app.id, { level: "warn", text: `${app.name} couldn't be checked against ${url ? new URL(url).host : "its URL"}: it opens as loaded, and is checked again next time.`, time: Date.now() });
        return;
      }
      if (check.read && persist) await saveHosted(check.read, loadedApp.source ?? { kind: "url", value: url! }, { followsUrl: true });
      const trust = await confirmTrust(loadedApp.bundleId, (await getApp(loadedApp.id))?.trust ?? kept, asTrust(data.trust));
      if (disposed) return;
      const identity = trust?.identity ? (identitySummary(trust.identity) as VerifiedSummary) : undefined;
      if (identity) onIdentity?.(identity);
      if (trust) app = { ...app, trust };
      observe(trust, check.hash);
      if (!persist || !data.primaryPath) return;
      await saveApp(loadedApp.id, {
        hash: check.hash,
        problem: undefined,
        sandbox: {
          origin,
          hash: check.hash,
          primaryPath: data.primaryPath,
          identity,
          ...(check.bundleHash ? { bundleHash: check.bundleHash } : {}),
        },
        ...(trust ? { trust } : {}),
        // Another tab may have updated the app since this frame began to load.
      }, { when: (saved) => saved.hash === loadedApp.hash || saved.hash === check.hash });
    })();
  };

  /** The boot page opened another build than the shell runs: the frame goes, as for a boot that failed. */
  const refuseBuild = () => {
    checking = false;
    clearBadge();
    frame.clear("about:blank");
    stopCapPorts();
    for (const close of dataPorts.splice(0)) close();
    const problem = `${app.name} opened a different build from the one installed. Open it again to reinstall it.`;
    pushLog(app.id, { level: "error", text: problem, time: Date.now() });
    if (persist) void updateApp(app.id, { problem, sandbox: undefined }, { when: (saved) => saved.hash === app.hash });
    onError(problem, "mismatch");
    reveal();
  };

  const handleBootError = async (data: BootErrorData) => {
    bootGen++;
    // A stale boot page's refusal never gets here: the frame opens it once more (sandbox-frame.ts staleBootPage).
    let moved = false;
    const code = data.code;
    // Gone from its host, or below the floor its publisher's DID document sets now (boot.ts keepFloor): its newest build.
    // One that doesn't move shows AppView's TooOld, whose Update asks again.
    if (code === "gone" || code === "below-floor") {
      // Off the boot page first: the relaunch on the new build sets the same URL, which wouldn't load it again.
      frame.clear("about:blank");
      moved = await moveOn();
    }
    if (disposed) return;
    // Moved: no error, the frame stays on its loading state and boots the new build (a shell that relaunches on the
    // change, like AppView, may get there first and dispose this).
    const next = moved ? await getApp(app.id) : undefined;
    if (disposed) return;
    if (next) {
      app = next;
      hash = next.hash;
      boot();
      return;
    }
    // Only text: whatever else a message carries never reaches the page as it is.
    let problem = data.message || "Unknown error";
    // An app read from its URL that couldn't be read (no code: not a bad bundle) and that this device has no copy
    // of yet: say so plainly, offline above all.
    if (app.bundleUrl && code === undefined) {
      const host = new URL(app.bundleUrl).host;
      problem = navigator.onLine
        ? `${app.name} loads from ${host}, which didn't answer (${problem}). Try again in a moment.`
        : `You're offline. ${app.name} loads from ${host}, and opens offline only once it has run on this device.`;
    }
    pushLog(app.id, { level: "error", text: problem, time: Date.now() });
    // App info shows what's kept: for an app that can no longer open, the words the person gets, not the check's.
    const shownProblem = noLongerOpens(code) ? `${app.name} can no longer open.` : code === "below-floor" ? `This version of ${app.name} is too old to open.` : problem;
    if (persist) void updateApp(app.id, { problem: shownProblem, sandbox: undefined }, { when: (saved) => saved.hash === app.hash });
    onError(problem, code);
    reveal();
  };

  /**
   * When the person last clicked or typed in this app, as the shell sees it, a few times a second, for an app that may
   * sign in. A sign-in's redirect may come later than the click's few seconds: the host's start is a round trip, and its
   * token may wait for the Allow sheet, whose tap moves the focus away. It counts within TAP_MS, once.
   */
  let tappedAt = 0;
  /** Chat's calls about the person's old conversations (old-chats.ts), in this launch. */
  let chatsCall: ReturnType<typeof import("./old-chats").oldChats> | undefined;
  const tapWatch = declares(app.apis, "sign-in") ? setInterval(() => clickedIn(iframe) && (tappedAt = Date.now()), 250) : undefined;
  /** What may be signed of their words in it (sign-words.ts). */
  const signs = declares(app.apis, "agents") && !embed ? new Signs() : undefined;
  const onMessage = async (type: string, data: Record<string, unknown>, event: MessageEvent, post: (msg: unknown, transfer?: Transferable[]) => void): Promise<void> => {
    presses.hear(event);
    if (type === "alto:pressed") toldAt = performance.now();
    if (SDK_REQUESTS.has(type)) {
      // The @alto-os/sdk SDK in the frame (packages/sdk). Answers go
      // to this app's own origin only.
      const msg = event.data as { type: string; id?: unknown } & Record<string, unknown>;
      const reply = (body: Record<string, unknown>) =>
        post({ type: `${msg.type}:reply`, id: typeof msg.id === "string" ? msg.id : "", ...body });
      // The Share sheet, like Settings, opens only from the person's click or key press in the app.
      if (msg.type === "alto:share-sheet" && !clickedIn(iframe)) {
        pushLog(app.id, { level: "warn", text: `alto.share() was refused: ${NEEDS_SHARE_GESTURE}`, time: Date.now() });
        reply({ error: "needs-user-gesture", message: NEEDS_SHARE_GESTURE });
        return;
      }
      // So does the sign-in, which takes the whole tab.
      if (msg.type === "alto:sign-in" && !clickedIn(iframe)) {
        reply({ error: "needs-user-gesture", message: NEEDS_SIGN_IN_GESTURE });
        return;
      }
      // So does an agent session's page in Agents, which takes the person away from the app.
      if (msg.type === "alto:agents-show" && !clickedIn(iframe)) {
        reply({ error: "needs-user-gesture", message: NEEDS_SHOW_GESTURE });
        return;
      }
      // The person's words, signed for the file they are in: the one the app names, of its own, else the one it runs.
      if (msg.type === "alto:sign") {
        if (embed) return reply({ error: "read-only", message: READ_ONLY });
        if (!signs) return reply({ error: "not-declared", message: notDeclared("agents") });
        const file = typeof msg.file === "string" ? msg.file : (liveFile?.actor ?? "");
        if (!file || !(await ownFile(app.id, liveFile, file))) return reply({ error: "no-file", message: "That isn't one of this app's files." });
        await presses.settled();
        return signWords({ event: msg.event, to: msg.to, data: msg.data }, file, () => signs.take(presses.latest())).then(reply, (e: unknown) => reply(told(e)));
      }
      // Chat's alone, on the person's own home file: in one shared with them it would be giving their conversations away.
      if (msg.type === "alto:old-chats") {
        // Whatever goes wrong is told: Chat waits for the answer, as a question to the person may stand long.
        try {
          const { mayTakeChats, oldChats } = await import("./old-chats");
          if (embed || !mayTakeChats(app.bundleId) || !liveFile || !(await getLiveFile(liveFile.id))?.home) return reply({ error: "forbidden", message: "Only Chat takes Alto's conversations along." });
          const asked = (question: () => Promise<boolean>) => showing(question).catch(() => false);
          chatsCall ??= oldChats(app.bundleId, presses, { read: () => asked(() => askReadChats(app)), drop: (titles) => asked(() => askDropChats(app, titles)) });
          return reply(await chatsCall(msg));
        } catch (e) {
          return reply(told(e));
        }
      }
      // And a draft's page. A new one shows by itself as it is made (app-drafts.ts).
      if (msg.type === "alto:drafts-open" && !clickedIn(iframe)) {
        reply({ error: "needs-user-gesture", message: NEEDS_DRAFT_GESTURE });
        return;
      }
      // The person's press it comes from, told as it arrives: the shell's word, over any of the page's. One press opens one
      // app (Press.spend); without one, or for another app, Alto asks first (app-install.ts).
      let press: Press | undefined;
      if (msg.type === "alto:install") {
        const likely = clickedIn(iframe);
        await presses.settled();
        press = presses.now();
        if (likely && !TELLS_PRESS) fileShellCount(`install-press/${navigator.userAgent.includes("Firefox/") ? "firefox" : "safari"}-${press ? "heard" : "unsure"}`, 1);
        // A bundle opens at once. By its DID (the person's store), only Alto's reading says whether an app opens or is asked about: a likely press is enough to ask.
        (msg as { pressed?: boolean }).pressed = (msg as { did?: unknown }).did === undefined ? !!press?.spend() : !!press || likely;
      }
      if (waitsForPress(app, msg, liveFile?.actor)) {
        try {
          await started();
        } catch {
          return;
        }
      }
      const releaseHold = msg.type === "alto:hello" && msg.preflight === true ? undefined : hold?.();
      const answer = async (): Promise<Record<string, unknown>> => {
        // Sharing a file still on this device moves it first, for a person who has a host for it: Alto's sheet shares it
        // from there, over its page starting again. Without one, its link alone shares it (alto:share-file).
        const shares = (msg.type === "alto:share-sheet" && !msg.actor) || msg.type === "alto:share-file";
        const actor = shares ? await moveIn() : undefined;
        if (!actor) return cloudRequest(app, liveFile, msg, embed, currentApp, onOpenFile, agentsWatch, looked, press);
        await openShare(app.id, actor, liveFile && (liveFile.title || app.name));
        if (msg.type === "alto:share-file") throw new CloudError("moved", "This file is in your files now: share it in Alto's Share sheet.");
        return {};
      };
      void (isShellAction(msg) ? showing(answer) : answer())
        .then((body) => {
          reply(body);
          // The app asked for its newest build (alto.checkForUpdate) and it is in: this frame goes to it at once.
          if (msg.type === "alto:check-update" && body.status === "updated") onRestart?.();
        }, (e: unknown) => {
          // It asked for a file and there is no account to have one in: the shell says so, with Sign in. Over the frame only
          // when it runs none; a file the person is reading (a shared one) stays in sight, under the bar.
          if (e instanceof CloudError && e.code === "signed-out" && WANTS_FILE.has(String(msg.type))) {
            if (liveFile?.actor || liveFile?.actors || liveFile?.live) found("signed-out");
            else if (keepsFilesOnHosts(app)) found("needs-account");
          }
          reply({
            ...(e instanceof CloudError ? e.details : {}),
            ...told(e),
          });
        })
        .finally(() => releaseHold?.());
      return;
    }
    switch (type) {
      case "alto:painted":
        painted = true;
        settle();
        break;
      case "alto:save-key":
        // From the app's page (inject.ts): ⌘S or Ctrl+S that the app did nothing with. An app may say it falsely: with no
        // press in its frame (it loads out of sight, or another tab is shown) it is dropped.
        if (embed || !liveFile || !clickedIn(iframe)) break;
        void showing(() => saveTab(liveFile.id)).then(
          () => document.activeElement === document.body && iframe.focus(),
          () => {},
        );
        break;
      case "alto:assistant-context":
        // Only the frame the shell put in the assistant's panel is told anything.
        if (!front) break;
        offFront ??= front.subscribe(tellFront);
        sent = [];
        tellFront();
        break;
      case "alto:installed":
        // alto.onInstalled: only the person's store is told anything (app-install.ts). `dids` missing: it stops listening.
        if (embed || typeof data.id !== "string") break;
        watches.get(data.id)?.();
        watches.delete(data.id);
        if (data.dids !== undefined && watches.size < WATCHES_MAX) {
          const id = data.id;
          let over = false;
          let off = () => {};
          watches.set(id, () => ((over = true), off()));
          void watchInstalled(app, data.dids, (here) => !over && !disposed && frame.post({ type: "alto:installed", id, here })).then(
            (stop) => (over || disposed ? stop() : (off = stop)),
            (e: unknown) => pushLog(app.id, { level: "warn", text: `alto.onInstalled hears nothing: ${e instanceof Error ? e.message : String(e)}`, time: Date.now() }),
          );
        }
        break;
      case "alto:assistant-key":
        // From the app's page (inject.ts): ⌘. or Ctrl+. that the app did nothing with. An app may say it falsely: with
        // no press in its frame it is dropped, as the save key is, and the assistant itself never opens its panel with
        // it, from there or from a tab of its own. In the panel it closes it.
        if (embed || !clickedIn(iframe)) break;
        if (assistantNow()?.did === app.bundleId) onAssistantKey?.();
        else if (assistantNow()) void showing(toggleChat).catch(() => {});
        break;
      case "alto:hold":
        if (!revealed && typeof data.hold === "string") {
          holds.add(data.hold);
          held = true;
        }
        break;
      case "alto:release":
        if (typeof data.hold === "string" && holds.delete(data.hold)) settle();
        break;
      case "alto:gone":
        // From the app's page (inject.ts): a file of its build is gone. An app may say it falsely; it could already ask
        // for its newest build (alto:check-update), which is all this does.
        void moveOn();
        break;
      case "alto:log": {
        const entry = logFromMessage(data as Parameters<typeof logFromMessage>[0]);
        if (entry) pushLog(app.id, entry);
        break;
      }
      case "alto:location":
        if (typeof data.path === "string")
          onLocation?.(data.path, {
            push: data.push === true,
            state: data.state ?? null,
            owned: typeof data.owned === "boolean" ? data.owned : undefined,
          });
        break;
      case "alto:badge":
        // Only a whole number, 0 or more, and only for this frame's own tab: whatever else it sends is dropped.
        if (!Number.isSafeInteger(data.count) || (data.count as number) < 0) break;
        badge = data.count as number;
        badgeTimer ??= setTimeout(() => {
          badgeTimer = undefined;
          onBadge?.(badge);
        }, BADGE_MS);
        break;
      case "alto:backend": {
        // The backend handle: a port the frame made. Its requests carry the
        // token only from here on (src/lib/backend.ts).
        const port = event.ports[0];
        const id = (event.data as { id?: unknown }).id;
        if (!port) break;
        if (app.remote) {
          port.close();
          post({
            type: "alto:backend:reply",
            id: typeof id === "string" ? id : "",
            error: "no-cloud",
            message: "Apps from a URL have no Alto cloud backend.",
          });
          break;
        }
        dataPorts.push(
          serveBackend(
            port,
            async () => {
              const a = await currentApp();
              return backendApp(a);
            },
            // The app's server made a model call the cloud refused: ask, or offer Settings or a higher limit.
            async (refused) => {
              if (!(await seen.then(() => true, () => false))) return;
              const a = await currentApp();
              // The account has no yes for it (a Reset on another device, say): read it again, then ask.
              if (refused === "ask") void refreshAccountGrants().then(() => requestPermission(a, "ai"));
              if (refused === "no-key") askToSetUpAi(a);
              if (refused === "over-limit") askToRaiseLimit(a);
            },
            (access) => {
              // The person's role in a LiveWorker, as each answer from it says, or none once one finds them not on
              // it (revoked, or they left elsewhere): the page hears each change (alto.onAccess).
              if (access.liveWorker && (access.role || access.state === "not-member")) heard(access.liveWorker, access.role ?? null);
              // And the shell says what's wrong over the frame (AppView): signed out, the wrong account, no answer.
              // Only about the file's own LiveWorkers and one it would make (an app that only lists files signed out says nothing); any
              // answer clears signed out and unreachable, and only one from the file's clears not a member and missing, or
              // anything found while the file never opened (unread): a list that answers signed out says nothing of it.
              // The app's server (route handlers) isn't the file: it sets and clears only its own sign-in-required,
              // never the file's access (not a member, unreachable), which only the file's own calls decide.
              if (access.server) {
                if (access.state === "signed-out") found("sign-in-required");
                else if (access.state === "ok" && problem === "sign-in-required") found(null);
                return;
              }
              const own = !!access.liveWorker && [liveFile?.actor, ...(liveFile?.actors ?? [])].includes(access.liveWorker);
              if (own && access.state === "ok") read = true;
              if (access.state !== "ok") {
                // Once it is read, its app has its own words for a lost connection and a file deleted meanwhile.
                if (read && (access.state === "missing" || access.state === "no-answer")) return;
                if (own || (access.making && access.state === "signed-out")) found(access.state);
              } else if (own || (!unread() && problem !== "not-member" && problem !== "missing")) found(null);
            },
            // The app asked to change who a file is shared with: the Share sheet opens for the person instead, through
            // alto.share()'s own gate (the person's click in this frame, one of this app's files), never around it.
            (liveWorker) => {
              if (!clickedIn(iframe)) {
                pushLog(app.id, { level: "warn", text: `The Share sheet didn't open: ${NEEDS_SHARE_GESTURE}`, time: Date.now() });
                return;
              }
              void showing(() => cloudRequest(app, liveFile, { type: "alto:share-sheet", actor: liveWorker }, embed, currentApp)).catch((e: unknown) =>
                pushLog(app.id, { level: "warn", text: `The Share sheet didn't open: ${e instanceof Error ? e.message : String(e)}`, time: Date.now() }),
              );
            },
            embed?.role,
            started,
          ),
        );
        post({ type: "alto:backend:reply", id: typeof id === "string" ? id : "" });
        break;
      }
      case "alto:live-file": {
        // The live file this frame runs (src/livefile/serve.ts): the shell
        // holds the socket and the key; the frame gets the file's messages.
        const port = event.ports[0];
        const id = (event.data as { id?: unknown }).id;
        const reply = (body: Record<string, unknown>) =>
          post({ type: "alto:live-file:reply", id: typeof id === "string" ? id : "", ...body });
        // A file another app shows (embed.role) holds no key: it is read-only, and a link's key writes.
        const g = liveFile && !app.remote && !embed?.role ? await getLiveFile(liveFile.id) : undefined;
        if (!port || !g?.live) {
          port?.close();
          reply({ error: "not-live", message: "This file is not a live file." });
          break;
        }
        dataPorts.push(serveLiveFile(port, g.live));
        reply({ url: liveFileUrl(location.origin, g.live.id, g.live.key) });
        break;
      }
      case "alto:ai": {
        // A shell capability (src/lib/capabilities): a port per call. The
        // permission check, and its prompt, run on the first request.
        const port = event.ports[0];
        if (!port) break;
        await started();
        const a = await currentApp();
        if (disposed) {
          port.close();
          break;
        }
        capPort((ended) =>
          serveAi(port, a.bundleId, {
            allowed: async () => {
              mustDeclare(a, "ai", (m) => new CapabilityError("not-declared", m));
              return ask(a, "ai");
            },
            onNotConfigured: () => askToSetUpAi(a),
            onOverLimit: () => askToRaiseLimit(a),
            hold,
            ended,
          }),
        );
        break;
      }
      case "alto:voice": {
        const port = event.ports[0];
        if (!port) break;
        await started();
        const [a, voice] = await Promise.all([currentApp(), waited(import("./capabilities/voice")).catch(() => undefined)]);
        if (!voice) {
          port.postMessage({ event: "error", code: "unavailable", message: CHUNK_FAILED });
          port.postMessage({ event: "end" });
        }
        if (disposed || !voice) {
          port.close();
          break;
        }
        capPort((ended) =>
          voice.serveVoice(
            port,
            a.bundleId,
            async () => {
              mustDeclare(a, "microphone", (m) => new CapabilityError("not-declared", m));
              return ask(a, "microphone");
            },
            hold,
            ended,
          ),
        );
        break;
      }
      case "alto:connections": {
        // Connections (apps/examples/gallery/api/frame-protocol.md, "Connections, sign-in & DBAT"): the cloud makes each call with the person's token or key, under
        // what the app's signed manifest declares; the frame never sees one. { op, ... } in, the answer or
        // { error } out:
        //   fetch { id, request }   the connection's { answer }. For a provider ("github", "atproto") the permission
        //                           prompt runs on the first call, and Connect when there is none.
        //   list                    { connections }: what fetch takes now
        //   add { url, label?, liveWorker? }   Alto's own dialog; { connection: { id } }, or "denied"
        //   remove { id }           one this app added; { removed }
        const msg = event.data as { id?: unknown; op?: unknown; connection?: unknown; request?: unknown; url?: unknown; label?: unknown; liveWorker?: unknown };
        const reply = (body: Record<string, unknown>) => post({ type: `${data.type}:reply`, id: typeof msg.id === "string" ? msg.id : "", ...body });
        await started();
        const a = await currentApp();
        const declared = a.remote ? undefined : a.connections;
        const { op, connection: id } = msg;
        const provider = op === "fetch" && isProvider(id) ? id : undefined;
        const words = provider && PROVIDERS[provider];
        const releaseHold = hold?.();
        try {
          if (provider ? !declared?.[provider] : !declared) {
            throw new ConnectionError("not-declared", provider ? PROVIDER_REFUSALS[provider]["not-declared"] : "This app doesn't declare alto.connections in its manifest, so Alto keeps no connections for it.");
          }
          if ((await loadAccount()).status !== "signed-in") throw new ConnectionError("not-connected", words ? `Sign in to Alto and connect ${words.name} in Settings.` : "Sign in to Alto first.");
          if (op === "list") {
            reply({ connections: await connectionList(a.bundleId, declared) });
          } else if (op === "add") {
            if (!declared!.custom) throw new ConnectionError("not-declared", "This app doesn't declare alto.connections.custom in its manifest.");
            // A dialog, and before it the cloud's probe of the address the app chose: counted as a shell action.
            await showing(() => {}).catch((e: unknown) => {
              throw e instanceof CloudError ? new ConnectionError("rate-limited", e.message) : e;
            });
            if (!mayAdd(app.id)) throw new ConnectionError("rate-limited", ADD_PAUSED);
            if (typeof msg.url !== "string") throw new ConnectionError("bad-request", "add({ url }): the server's https address.");
            // For a file's LiveWorker to use it: the file this frame runs, or the one of this app's files the page names.
            const liveWorker = typeof msg.liveWorker === "string" ? msg.liveWorker : liveFile?.actor;
            const file = liveWorker ? await findOwnFile(a, (o) => o.file.liveWorker === liveWorker) : undefined;
            if (liveWorker && !file) throw new ConnectionError("no-file", "That isn't one of this app's files you can open.");
            const added = await requestConnection(a, { url: msg.url, ...(typeof msg.label === "string" ? { label: msg.label } : {}), ...(liveWorker ? { liveWorker } : {}) }, file?.title || a.name, () => mayAdd(app.id));
            if (added === null) throw new ConnectionError("rate-limited", ADD_PAUSED);
            if (!added) {
              addCancelled(app.id);
              throw new ConnectionError("denied", "The connection wasn't added.");
            }
            reply({ connection: added });
          } else if (op === "remove") {
            reply({ removed: typeof msg.connection === "string" && (await removeConnection(msg.connection, a.bundleId)) });
          } else if (op === "fetch" && typeof id === "string") {
            if (provider && words) {
              // Nothing to allow until it is connected: Connect first, the app's prompt after.
              let p = await loadCloudProvider(provider);
              if (!p?.connected) p = await loadCloudProvider(provider, true);
              if (!p && (await whose())) throw new ConnectionError("unavailable", UNREACHABLE);
              if (p && !p.configured) throw new ConnectionError("not-configured", PROVIDER_REFUSALS[provider]["not-configured"]);
              if (!p?.connected) throw new ConnectionError("not-connected", PROVIDER_REFUSALS[provider]["not-connected"]);
              const denied = new ConnectionError("denied", PROVIDER_REFUSALS[provider].denied);
              // A yes is for the scopes its prompt named (GitHub's write, the Atmosphere's kinds of records): an app
              // that now declares more is asked again, with the prompt that names them.
              // The answer is grantsOf's, which has a no that still waits to reach the account.
              const grant = (await grantsOf(a.bundleId))[provider];
              if (grant === "denied") throw denied;
              if (grant === "unread") throw new ConnectionError("unavailable", UNREACHABLE);
              const policy = p.apps[a.bundleId];
              if (grant !== "granted" || !declared![provider]!.scopes.every((s) => policy?.scopes.includes(s))) await seen;
              if (!(await requestPermission(a, provider))) throw denied;
            }
            reply({ answer: await connectionCall(a.bundleId, declared, id, msg.request) });
          } else {
            throw new ConnectionError("bad-request", "Unknown connections request.");
          }
        } catch (e) {
          const said = told(e);
          const err = e instanceof ConnectionError ? e : new ConnectionError(said.error === "unreachable" ? said.error : "unavailable", said.message);
          if (provider && (err.code === "not-connected" || err.code === "reconnect")) {
            const signedOut = (await loadAccount()).status !== "signed-in";
            void seen.then(() => askToConnect(a, provider, signedOut), () => {});
          }
          reply({ error: err.code, message: err.message });
        } finally {
          releaseHold?.();
        }
        break;
      }
      case "alto:permission": {
        // { cap, request }: the grant now, or (request) after asking.
        const msg = event.data as { id?: unknown; cap?: unknown; request?: unknown };
        const reply = (body: Record<string, unknown>) =>
          post({ type: "alto:permission:reply", id: typeof msg.id === "string" ? msg.id : "", ...body });
        // Notifications are Alto's to ask about (as the app opens, or from its notice in the avatar's menu), and agent
        // sessions alto.agents' to (cloudRequest): the frame can neither ask for them here nor read them.
        if (!isCapability(msg.cap) || msg.cap === "notifications" || msg.cap === "agents") {
          reply({ error: "bad-request", message: "Unknown capability." });
          break;
        }
        if (msg.request) await started();
        const a = await currentApp();
        // "ai" and "microphone" only for an app that lists them in alto.apis (or has none): a call to one it doesn't
        // list fails, as the API itself does.
        if (!mayAsk(a.apis, msg.cap)) {
          reply({ error: "not-declared", message: notDeclared(msg.cap as Api) });
          break;
        }
        // A provider only for an app whose signed manifest declares it, signed in to Alto.
        const noProvider = isProvider(msg.cap) && (!a.connections?.[msg.cap] || a.remote || (await loadAccount()).status !== "signed-in");
        // The clipboard only for an app whose manifest declares it, in a frame Alto can relaunch for it.
        const noClipboard = msg.cap === "clipboard" && (!a.permissions?.includes("clipboard-read") || !onRestart);
        // The local network only for an app whose manifest declares it, also asked about as it opens (AppView).
        const noNetwork = msg.cap === "local-network" && (!a.permissions?.includes("local-network") || !onRestart);
        const releaseHold = msg.request ? hold?.() : undefined;
        try {
          const state = noProvider || noClipboard || noNetwork
            ? "denied"
            : msg.request
              ? (await ask(a, msg.cap)) ? "granted" : "denied"
              : (await grantsOf(a.bundleId))[msg.cap];
          // An app hears one of three states (alto.permissions.query): an answer that couldn't be read is "prompt" to it,
          // and its request then answers without a question (askPermission).
          reply({ state: state === undefined || state === "unread" ? "prompt" : state });
        } finally {
          releaseHold?.();
        }
        break;
      }
      case "alto:restart":
        // No reply: the frame goes. Where nothing relaunches it (a page another app shows), the app hears so.
        if (onRestart) onRestart();
        else {
          const { id } = event.data as { id?: unknown };
          post({ type: "alto:restart:reply", id: typeof id === "string" ? id : "", error: "unavailable", message: "This frame can't be restarted." });
        }
        break;
      case "alto:error-report":
        // An error the app's page reports, filed with the host
        // of the file it has open, or the cloud's log (src/lib/error-filing.ts).
        fileAppErrorReport(app, liveFile?.actor, (data as { report?: unknown }).report);
        break;
      case "alto:perf-report":
        // The page's slow frames and web vitals (sandbox/src/slow-spots.ts), filed under this frame's app, as its errors.
        fileAppPerfReport(app, (data as { report?: unknown }).report);
        break;
      case "alto:embed":
      case "alto:embed-end":
      case "alto:selection":
        // Another app's page shown in this one, and what is selected here (src/lib/embeds.ts). One level only.
        // Which apps the person has, and which files they may open, show in what it answers.
        if (embed || app.remote) break;
        await started();
        if (disposed) break;
        if (!embeds) {
          const { selected } = (embeds = serveEmbeds(iframe, { did: app.bundleId, name: app.name }, post, embedShell(app, hold)));
          selected.subscribe(() => onSelection?.(selected.get()));
        }
        embeds.handle(data as Record<string, unknown>);
        break;
      case "alto:embed-size": {
        // A shown page's height (its body's), for the slot the app that shows it keeps.
        const height = (data as { height?: unknown }).height;
        if (embed && typeof height === "number" && Number.isFinite(height)) embed.onSize(Math.round(Math.min(100_000, Math.max(0, height))));
        break;
      }
      case "alto:keep":
        // What the app's page keeps on this device, kept here too (src/lib/kept.ts): WebKit keeps the storage of an
        // app's origin, another site than the shell's, only while Safari or the app runs. No reply.
        void keep(app.id, event.data as Record<string, unknown>);
        break;
      case "alto:keep-ask": {
        // What this shell kept for the app: its strings, or the values of the keys named. Refused when this device's
        // storage can't keep anything, so the page keeps nothing with the shell.
        const msg = event.data as { id?: unknown; keys?: unknown };
        const id = typeof msg.id === "string" ? msg.id : "";
        askKept(app.id, msg).then(
          (values) => post({ type: "alto:keep-ask:reply", id, values }),
          () => post({ type: "alto:keep-ask:reply", id, error: "unavailable", message: "This device's storage can't keep it." }),
        );
        break;
      }
      case "alto:keep-key": {
        // The page's device key (src/lib/kept.ts keepKey), for this app and the person signed in here: never used,
        // exported or sent anywhere by the shell. No reply.
        const msg = event.data as { key?: unknown };
        void keyOwner().then((user) => (user === null ? undefined : keepKey(app.id, user, msg)));
        break;
      }
      case "alto:keep-key-ask": {
        // That key, to this frame only (post answers the app's own origin), or null; refused while the sign-in
        // can't be read or storage can't be reached, so the page keeps its own and tells the shell nothing.
        const msg = event.data as { id?: unknown };
        const id = typeof msg.id === "string" ? msg.id : "";
        keyOwner()
          .then((user) => (user === null ? Promise.reject(new Error("The sign-in can't be read.")) : askKey(app.id, user)))
          .then(
            (key) => post({ type: "alto:keep-key-ask:reply", id, key }),
            () => post({ type: "alto:keep-key-ask:reply", id, error: "unavailable", message: "This device's storage can't keep it." }),
          );
        break;
      }
      case "alto:sign-in-redirect": {
        // liveWorker.oauth's signIn (host-owned sign-in, workers/cloud/oauth-signin.ts): the whole tab goes to the file's
        // host's /dbcr/<the app's DID>/start, and nowhere else (no relay). From
        // the person's tap in the app only, with the shell's part (src/lib/dbcr.ts): its client metadata, its
        // /dbcr/callback, and a state naming this window, which opens again there.
        const msg = event.data as { id?: unknown; url?: unknown };
        const id = typeof msg.id === "string" ? msg.id : "";
        if (!declares(app.apis, "sign-in")) {
          post({ type: "alto:sign-in-redirect:reply", id, error: "not-declared", message: notDeclared("sign-in") });
          break;
        }
        const refused = refusal(clickedIn(iframe) || Date.now() - tappedAt <= TAP_MS, NEEDS_REDIRECT_GESTURE);
        tappedAt = 0;
        if (refused) {
          post({ type: "alto:sign-in-redirect:reply", id, ...refused });
          break;
        }
        // The file's host's start of a sign-in for this app, which goes on to the provider: a cloud file's says which host (signInPage), for the question.
        // Only this Alto's own host or one the person saved: a link can name a file on any.
        const at = parseLiveWorkerId(liveFile?.actor)?.host;
        const url = !at || at === CLOUD || liveWorkerHost(at) ? hostSignIn(msg.url, app.bundleId, liveFile?.actor, location.origin) : undefined;
        if (!url) {
          post({ type: "alto:sign-in-redirect:reply", id, error: "bad-request", message: "A sign-in starts only at the file's own host, at /dbcr/<the app's DID>/start." });
          break;
        }
        // Alto's own question, in the shell's own dialog (PermissionPrompts), naming the app and the file the sign-in is
        // for, on its host, as the connection dialog names it. Continue's own click takes the tab there.
        const forFile = async () => {
          if (!liveFile) return undefined;
          const name = (await getLiveFile(liveFile.id))?.title || liveFile.title || app.name;
          const host = liveFile.actor ? parseLiveWorkerId(liveFile.actor)?.host : DEVICE;
          return host ? { name, host: host === DEVICE ? "this device" : hostLabel(host) } : undefined;
        };
        // Unseen and closed, it asks nothing: the frame that wanted the answer is gone.
        const page = fileHost(liveFile?.actor, location.origin) === location.origin ? signInPage(app.bundleId, url.searchParams.get("flow") ?? "") : Promise.resolve(undefined);
        page.catch(() => {});
        void seen.then(() => Promise.all([forFile().catch(() => undefined), page])).then(([file, to]) => askToLeave({
          did: app.bundleId,
          appName: app.name,
          icon: app.icon,
          appKey: app.key,
          publisher: authorLine(app),
          ...(file ? { file } : {}),
          ...(to ? { to } : {}),
          go: () => {
            // Back to this very address: the app's window on the same file.
            addShellPart(url, location.href);
            post({ type: "alto:sign-in-redirect:reply", id });
            location.assign(url.href);
          },
        })).then((went) => {
          if (!went) post({ type: "alto:sign-in-redirect:reply", id, error: "declined", message: "The person stayed." });
        }, () => post({ type: "alto:sign-in-redirect:reply", id, error: "unavailable", message: "Couldn't start that sign-in. Try again." }));
        break;
      }
      case "alto:open-settings": {
        const msg = event.data as { id?: unknown };
        const id = typeof msg.id === "string" ? msg.id : "";
        const refused = refusal(clickedIn(iframe), NEEDS_GESTURE);
        if (refused) {
          pushLog(app.id, { level: "warn", text: `alto.openSettings() was refused: ${refused.message}`, time: Date.now() });
          post({ type: "alto:open-settings:reply", id, ...refused });
          break;
        }
        openSettings();
        post({ type: "alto:open-settings:reply", id });
        break;
      }
    }
  };
  const handlers: SandboxFrameOptions = {
    // The shell's theme: a choice is the frame's; System, the device's, as color-scheme.ts takes "system".
    colorScheme: theme(),
    onBootReady: () => {
      const gen = ++bootGen;
      void answerReady(gen);
    },
    onNeedBundle: (post) => {
      path = "boot-transfer";
      // Copy, so the stored bundle is not detached by the transfer.
      const bundle = app.bundle.slice(0);
      post({ type: "alto:load", bundle, ...keyed(), path: startPath, trust: sandboxTrust(app) }, [bundle]);
    },
    onBootLoaded: handleBootLoaded,
    onBootError: (data) => void handleBootError(data),
    onEmpty: () => {
      // The direct URL found nothing stored; boot the long way (boot hides the empty page again if it showed).
      if (persist) void updateApp(app.id, { sandbox: undefined });
      boot();
    },
    onDocumentLoad: () => embeds?.reset(),
    onAppLoad,
    refuseOpen: () => refusal(clickedIn(iframe), NEEDS_OPEN_GESTURE),
    // What still waits for a press as the frame goes ends with it.
    onMessage: (type, data, event, post) => void onMessage(type, data, event, post).catch((e: unknown) => disposed || Promise.reject(e)),
  };
  const frame = early?.frame ?? createSandboxFrame(iframe, handlers);
  // A frame booted early (store-boot.ts) started on "system".
  frame.setColorScheme(theme());
  const offTheme = onThemeChanged(() => frame.setColorScheme(theme()));

  const open = (placed: InstalledApp, initialBootUrl?: string, initialKey?: string) => {
    if (disposed) return;
    app = placed;
    bootKey = initialKey;
    if (NO_APP_HOST) return void handleBootError({ code: "unavailable", message: NO_APP_HOST });
    origin = sandboxOrigin(runsOn(app));
    const sameOrigin = frame.origin === origin;
    frame.setOrigin(origin);
    const known = app.sandbox;
    const fresh = !!app.remote || canOpenCached(app.bundleId, app.trust?.identity);
    if (!fresh && app.trust?.identity && !navigator.onLine) {
      void handleBootError({ code: "publisher-unavailable", message: PUBLISHER_REQUIRED });
      return;
    }
    if (!app.remote) {
      const warmActors = !startPath?.includes("alto-actor=")
        ? liveFile?.actor
          ? [liveFile.actor]
          : (liveFile?.actors ?? [])
        : [];
      warmBackend(backendApp(app), warmActors);
    }
    if (
      fresh &&
      known?.bundleHash &&
      known.origin === origin &&
      known.hash === app.hash &&
      isPrivateOrigin(origin, runsOn(app))
    ) {
      path = "direct";
      // The service worker opens the page only if it serves the build the boot page last checked (sw.ts quickOpen), and
      // answers a page the bundle doesn't hold with its primary document, as the boot page's landing. No salt here: the
      // service worker serves the app the boot page bound this origin to, and the app never sees it.
      frame.openDirect(directOpenUrl(origin, known.bundleHash, startPath ?? known.primaryPath, app.trust?.identity?.keys));
      observe(app.trust, known.hash);
      if (app.followsUrl && app.bundleUrl && persist) {
        // Offline-first stale-while-revalidate: open immediately from cache, then check the URL's head in the background
        // so a newer build is picked up on the next open.
        const id = app.id;
        void checkHostedHead(app.bundleUrl, { did: app.bundleId, rangeHash: known.hash }, { signal: abort.signal }).then((res) => {
          if (!disposed && res.status === "changed") void updateApp(id, { sandbox: undefined });
        });
      }
    } else if (!early?.attach(handlers, sameOrigin)) {
      boot(false, initialBootUrl);
    }
  };
  // Placed first, as every boot of an installed app is (origins.ts bootTarget): after the cut, an app on an old label
  // opens on its new origin. An app this Alto is moving to another DID opens once that's done, as it then is
  // (did-moves.ts afterMove).
  void import("./did-moves")
    .then(({ afterMove }) => afterMove(app, getApp))
    .then((current) => bootTarget(current))
    .then(
    ({ app: placed, url, key }) => open(placed, url, key),
    (error: unknown) => !disposed && onError(error instanceof Error ? error.message : String(error)),
  );

  if (persist) noteOpen(app.id, abort.signal);
  const unmark = markRunning(app.id);
  const mine = appFrames.get(app.id) ?? new Set<HTMLIFrameElement>();
  appFrames.set(app.id, mine.add(iframe));
  return () => {
    disposed = true;
    offAccount();
    unseen(new CloudError("closed", "The app closed before it showed."));
    mine.delete(iframe);
    if (!mine.size && appFrames.get(app.id) === mine) appFrames.delete(app.id);
    abort.abort();
    stopMove?.();
    stopChecking?.();
    unmark();
    offApps();
    agentsWatch.unwatch();
    offSelection?.();
    offFront?.();
    for (const off of watches.values()) off();
    embeds?.dispose();
    clearInterval(tapWatch);
    presses.stop();
    clearInterval(unsure);
    clearTimeout(badgeTimer);
    stopCapPorts();
    clearTimeout(timer);
    clearTimeout(wait);
    offTheme();
    frame.dispose();
    const flushing = dataPorts.splice(0);
    if (flushing.length) {
      setTimeout(() => {
        for (const close of flushing) close();
      }, PAGEHIDE_FLUSH_MS);
    }
  };
}

/**
 * The LiveWorker an app's own call goes to, as its page names it (`to`, @alto-os/sdk's callTarget): a file id, or
 * "server" for the app's server, on this shell's own host (undefined here). A page that names none (an older client)
 * means its own file. The shell looks up and frames a broker only for its own host or one the person saved: any other
 * is refused ("bad-target"), the frame's own file's too, since a link can name a file on any host.
 */
export async function callActor(to: unknown, own: string | undefined): Promise<string | undefined> {
  if (to === "server") return undefined;
  const actor = to === undefined ? own : typeof to === "string" ? to : "";
  if (actor === undefined) return undefined;
  const p = parseLiveWorkerId(actor);
  if (!p) throw new CloudError("bad-target", "Name a file or the app's server.");
  // Read from what is saved: just after Alto starts, a saved host may not be registered yet.
  if (p.host === CLOUD || liveWorkerHost(p.host) || (await loadHosts()).hosts.some((h) => h.id === p.host)) return actor;
  throw new CloudError("bad-target", "This Alto doesn't know that file's host.");
}

// Chat's page: the person's conversations with the assistant, which makes apps for them. The conversations are the
// person's home file (backend/src/host.ts): the list is its state, and what was said in one is asked for as it opens.
// The page itself answers (assistant.ts), on the person's own model, and writes the answer to the file as it goes; an
// answer goes on while another conversation is open, and stops with the page.
//
// It runs in a tab of its own and beside another app (a narrow panel), so everything works at 320px. Drawn with the kit
// (alto-ui/kit, .claude/skills/alto-app/design.md).
import "./styles.css";
import { Add01Icon, AiMagicIcon, ArrowDown01Icon, ArrowExpand01Icon, ArrowUp02Icon, Attachment01Icon, AudioWave01Icon, BookOpen01Icon, Cancel01Icon, Clock01Icon, CloudUploadIcon, Copy01Icon, Delete02Icon, Download01Icon, File01Icon, Folder01Icon, LeftToRightListBulletIcon, PackageIcon, PencilEdit02Icon, RefreshIcon, SourceCodeIcon, StopIcon, Tick02Icon } from "@hugeicons/core-free-icons";
import { alto, CloudError, type AssistantContext, type EmbeddedSelection, type LiveWorker } from "@alto-os/sdk";
import { cloudTransport } from "@alto-os/sdk/statewire";
import { AppName } from "alto-ui/app-name";
import { copyText } from "alto-ui/clipboard";
import { keep, kept } from "alto-ui/kept";
import { type AnyIcon, Confirm, Icon, IconButton, Item, Line, Menu, Notice, ShimmerText, Sidebar, SidebarGroup, SidebarItem, Skeleton, Toasts, Trace, TraceStep, Waiting, type Toast } from "alto-ui/kit";
import { Panels, usePanels } from "alto-ui/kit/panels";
import { useCanWrite } from "alto-ui/live";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { ThreadMessage } from "@assistant-ui/react";
import { useStatewire } from "statewire";
import { someIdeas } from "../../../workers/dashboard/src/lib/dev-ideas.ts";
import { chatModel, CLAUDE_MODELS, DEFAULT_CHAT_MODEL, GPT_MODELS } from "../../../workers/dashboard/src/lib/dev-models.ts";
import type { Attached, Head, Message, Part, State, Stop } from "../backend/src/chat";
import type { Commands } from "../backend/src/host";
import { answer, isCut, type Progress } from "./assistant";
import { canDictate, dictate } from "./dictate";
import { ACCEPT, attach } from "./files";
import { dropOld, hereOld, idOf, listOld, mayDrop, moveOld, originalHere, readOld, type Compared, type Here, type OldChat } from "./old";
import { inAccount, keepOriginal, originalFile, originalHas, originalOf, placeFor, type Found } from "./original";

const errorText = (e: unknown) => (e instanceof CloudError || e instanceof Error ? e.message : String(e));
const newId = () => crypto.randomUUID();
type Answer = Extract<Message, { from: "assistant" }>;
type Step = Extract<Part, { type: "step" }>;

/** This device, so a page knows whether an answer is written here: then its lock says whether it still is. */
const DEVICE = (() => {
  const id = kept<string>("device") ?? newId();
  keep("device", id);
  return id;
})();
/** What the page that writes an answer in `chat` holds while it does. */
const lockOf = (chat: string) => `chat:${chat}`;

/** An answer written on another device is taken for stopped once nothing came of it for this long. */
const QUIET_MS = 4 * 60_000;

/** The conversation the address names (/c/<id>), so a link to one opens it. */
const named = () => /^\/c\/([A-Za-z0-9_-]+)$/.exec(location.pathname)?.[1];
/** The conversation that just made an app, for the panel Alto opens beside it, whose page may only start then. */
const justMade = () => {
  const made = kept<{ chat: string; at: number }>("made");
  return made && Date.now() - made.at < 60_000 ? made.chat : undefined;
};

function Live({ worker }: { worker: LiveWorker }) {
  const [transport] = useState(() => cloudTransport<State, Commands>(worker));
  const { state, commands, connection } = useStatewire<State | undefined, Commands>({ transport });
  const canEdit = useCanWrite(worker);
  if (!state) return <Waiting connection={connection} worker={worker} what="conversations" />;
  return <Chats state={state} commands={commands} connection={connection} canEdit={canEdit} worker={worker} />;
}

type Send = { [K in keyof Commands]: (...args: Parameters<Commands[K]>) => Promise<Awaited<ReturnType<Commands[K]>>> };

/** A conversation as this page has it: its messages at a revision of the file's, or why they couldn't be read. */
interface Held {
  messages: Message[];
  rev: number;
  failed?: string;
}
/** An answer being written, by this page or another here. */
interface Run {
  stop(): void;
  now: Progress;
}

/**
 * Chat's pages in this browser: the one in a tab and the one in the assistant's panel. The one that answers tells the
 * others how far it is, as another may be what the person looks at: the panel, once a new app is shown beside it.
 */
type Told = { chat: string; now: Progress | null } | { stop: string } | { look: string };
const pages = new BroadcastChannel("chat-pages");
const tellPages = (what: Told) => pages.postMessage(what);

async function readAll(worker: LiveWorker, chat: string): Promise<Message[]> {
  const all: Message[] = [];
  for (let after: number | undefined = 0; after !== undefined; ) {
    const got: { messages: Message[]; next?: number } = await worker.call("messages", chat, after);
    all.push(...got.messages);
    after = got.next;
  }
  return all;
}

function Chats({ state, commands, connection, canEdit, worker }: { state: State; commands: Send; connection: Parameters<typeof Toasts>[0]["connection"]; canEdit: boolean; worker: LiveWorker }) {
  const [open, setOpen] = useState(() => named() ?? justMade());
  const [held, setHeld] = useState<Record<string, Held>>({});
  const [runs, setRuns] = useState<Record<string, Run>>({});
  /** Answers other pages here are writing. */
  const [others, setOthers] = useState<Record<string, Progress>>({});
  // What the person has in front, while Alto shows this page beside it.
  const [front, setFront] = useState<AssistantContext | null>(null);
  const [selection, setSelection] = useState<EmbeddedSelection | null>(null);
  /** The selection that went along with a message, or was taken off: not offered again. */
  const [left, setLeft] = useState<EmbeddedSelection | null>(null);
  useEffect(() => alto.onAssistantContext(setFront), []);
  useEffect(() => alto.onSelection(setSelection), []);
  const [toasts, setToasts] = useState<(Toast & { busy?: true })[]>([]);
  const [deleting, setDeleting] = useState<Head>();
  // Good news goes by itself; a problem stays until it is closed, and what is under way until it is done.
  useEffect(() => {
    if (!toasts.length || toasts.some((t) => t.problem || t.busy)) return;
    const gone = setTimeout(() => setToasts([]), 6000);
    return () => clearTimeout(gone);
  }, [toasts]);
  const [model, setModel] = useState(() => chatModel(kept<string>("model") ?? DEFAULT_CHAT_MODEL).id);
  const problem = (e: unknown) => setToasts([{ id: Date.now(), text: errorText(e), problem: true }]);
  // As they are now, for what goes on after a render.
  const now = useRef({ state, runs, held, front });
  now.current = { state, runs, held, front };

  const head = state.chats.find((c) => c.id === open);
  const shown = open ? held[open] : undefined;
  // One deleted elsewhere, or an address of none, is a new conversation.
  const fresh = !head && !shown;
  const go = useCallback((id: string | undefined) => {
    setOpen(id);
    history.replaceState(null, "", id ? `/c/${id}` : "/");
  }, []);
  useEffect(() => {
    if (!open || head || runs[open]) return;
    // Its first message may be on its way to the file.
    const gone = setTimeout(() => {
      if (now.current.held[open]?.rev === 0) return;
      setHeld(({ [open]: _, ...rest }) => rest);
      go(undefined);
    }, 0);
    return () => clearTimeout(gone);
  }, [open, head, runs, go]);

  const running: Run | undefined = open ? (runs[open] ?? (others[open] && { now: others[open], stop: () => tellPages({ stop: open }) })) : undefined;
  useEffect(() => {
    const hear = ({ data }: MessageEvent<Told>) => {
      if ("stop" in data) now.current.runs[data.stop]?.stop();
      else if ("look" in data) go(data.look);
      else setOthers(({ [data.chat]: _, ...rest }) => (data.now ? { ...rest, [data.chat]: data.now } : rest));
    };
    pages.addEventListener("message", hear);
    return () => pages.removeEventListener("message", hear);
  }, [go]);

  // Read as it opens, and again when another page changed it. This page's own answer is newer than the file's.
  const stale = !!open && !!head && !runs[open] && shown?.rev !== head.rev;
  const [again, setAgain] = useState(0);
  useEffect(() => {
    if (!stale || !open || !head) return;
    let current = true;
    const rev = head.rev;
    readAll(worker, open).then(
      (messages) => current && !now.current.runs[open] && setHeld((all) => ({ ...all, [open]: { messages, rev } })),
      (e: unknown) => current && setHeld((all) => ({ ...all, [open]: { messages: all[open]?.messages ?? [], rev, failed: errorText(e) } })),
    );
    return () => void (current = false);
  }, [stale, open, head?.rev, worker, again]);

  /** A message of `chat` on this page, and in the file: the revision the file has then. */
  const put = (chat: string, message: Message) => setHeld((all) => {
    const messages = all[chat]?.messages ?? [];
    const next = messages.some((m) => m.id === message.id) ? messages.map((m) => (m.id === message.id ? message : m)) : [...messages, message];
    return { ...all, [chat]: { messages: next, rev: all[chat]?.rev ?? 0 } };
  });
  const save = async (chat: string, message: Message) => {
    const { rev } = await commands.write(chat, message);
    // Up to date still only if this was the one change since: with another's in between, it is read again.
    setHeld((all) => (all[chat]?.rev === rev - 1 ? { ...all, [chat]: { ...all[chat], rev } } : all));
    return rev;
  };
  /** Everything said in `chat` as the file has it now, which has at least revision `rev`. */
  const read = async (chat: string, rev: number): Promise<Held> => {
    const held = { messages: await readAll(worker, chat), rev };
    setHeld((all) => ({ ...all, [chat]: held }));
    return held;
  };

  /** Asks the model about `messages`, and keeps what it answers under `id`. */
  async function run(chat: string, messages: Message[], id: string, about?: Head["made"], again?: true) {
    if (now.current.runs[chat]) return;
    const stop = new AbortController();
    let progress: Progress = { parts: [] };
    const show = () => {
      setRuns((all) => ({ ...all, [chat]: { stop: () => stop.abort(), now: progress } }));
      tellPages({ chat, now: progress });
    };
    const message = (extra: Partial<Answer>): Answer => ({ id, from: "assistant", parts: progress.parts, ...(again && { again }), ...(progress.model && !sameModel(model, progress.model) && { model: progress.model }), ...extra });
    // One write at a time, the newest last; a failed one is made up for by the next, and the last one says so.
    let writing: Promise<unknown> = Promise.resolve();
    const write = (extra: Partial<Answer>) => (writing = writing.catch(() => {}).then(() => save(chat, message(extra))));
    show();
    // Held as long as this page is there and answers, so another one here knows.
    let done = () => {};
    void navigator.locks.request(lockOf(chat), () => new Promise<void>((resolve) => (done = resolve)));
    void write({ going: DEVICE }).catch(() => {});
    const work = {
      made: about ?? now.current.state.chats.find((c) => c.id === chat)?.made,
      make(made: { id: string; name: string }) {
        work.made = made;
        // Alto shows it, with the assistant's panel beside it: that page goes to this conversation.
        keep("made", { chat, at: Date.now() });
        tellPages({ look: chat });
        void commands.about(chat, made).catch(problem);
      },
    };
    let ended: Stop | undefined;
    try {
      await answer({
        messages, model, work, front: inFront(now.current.front), signal: stop.signal,
        tell: (next) => {
          progress = next;
          show();
          if (next.stepped) void write({ going: DEVICE }).catch(() => {});
        },
      });
    } catch (e) {
      ended = stop.signal.aborted ? { code: "stopped", message: "Stopped." } : { code: e instanceof CloudError ? e.code : "error", message: errorText(e) };
    }
    const last = message(ended ? { stop: ended } : {});
    put(chat, last);
    await writing.catch(() => {});
    await save(chat, last).catch((e: unknown) => !(e as { code?: string })?.code?.includes("gone") && problem(e));
    done();
    tellPages({ chat, now: null });
    setRuns(({ [chat]: _, ...rest }) => rest);
  }

  async function ask(text: string, files: Attached[]): Promise<boolean> {
    const chat = !fresh && open ? open : newId();
    const message: Message = { id: newId(), from: "person", text, ...(files.length && { files }) };
    // What was said before, as far as this page knows: read again if it couldn't be, or changed since.
    let before = fresh ? { messages: [], rev: 0 } : held[chat]!;
    const known = head?.rev ?? 0;
    try {
      if (before.failed || before.rev < known) before = await read(chat, known);
    } catch (e) {
      setToasts([{ id: Date.now(), text: `Not sent: what was said before can't be read now. ${errorText(e)}`, problem: true }]);
      return false;
    }
    let messages = [...before.messages, message];
    put(chat, message);
    go(chat);
    let rev: number;
    try {
      rev = await save(chat, message);
    } catch (e) {
      // Not kept: the words go back to the box.
      setHeld((all) => ({ ...all, [chat]: { ...all[chat]!, messages: all[chat]!.messages.filter((m) => m.id !== message.id) } }));
      if (chat !== open) go(undefined);
      problem(e);
      return false;
    }
    // A new conversation beside a draft Chat may change is about that draft.
    const made = fresh && front?.draft ? { id: front.draft, name: front.app.name } : undefined;
    if (made) await commands.about(chat, made).catch(problem);
    // This page may not have heard yet of what another device added: the file's revision tells. Never answered on a part.
    if (rev !== before.rev + 1)
      try {
        ({ messages } = await read(chat, rev));
      } catch (e) {
        setToasts([{ id: Date.now(), text: `Kept, but not answered yet: what was said on another device can't be read now. ${errorText(e)}`, problem: true }]);
        return true;
      }
    void run(chat, messages, newId(), made);
    return true;
  }
  /** The last answer again, in its place; or one where a page closed before there was any. */
  const retry = async () => {
    const was = JSON.stringify(shown!.messages.at(-1));
    const all = (await read(open!, head?.rev ?? 0).catch(problem))?.messages;
    const last = all?.at(-1);
    // Another device went on with it meanwhile, or finished that answer: now it shows, and nothing is written over it.
    if (!all || !last || JSON.stringify(last) !== was) return;
    const before = last.from === "assistant" ? all.slice(0, -1) : all;
    if (last.from === "assistant") setHeld((h) => ({ ...h, [open!]: { ...h[open!]!, messages: before } }));
    if (last.from === "assistant") void run(open!, before, last.id, undefined, true);
    else void run(open!, before, newId());
  };

  async function remove(chat: Head) {
    runs[chat.id]?.stop();
    try {
      await commands.remove(chat.id);
      setHeld(({ [chat.id]: _, ...rest }) => rest);
      if (chat.id === open) go(undefined);
    } catch (e) {
      problem(e);
    }
  }

  // Alto starts the page again for a new build only while no answer is being written.
  const busy = Object.keys(runs).length > 0;
  useEffect(() => alto.onRestart(() => (busy ? false : undefined)), [busy]);

  // Conversations of Alto's own chat in this browser. Asked about once; after that they are in the list, to read, move or
  // delete, as long as there are any: nothing else shows them. What the account has of each is in the list's own heads.
  const [old, setOld] = useState<{ here: Here[]; asked: boolean; chats?: OldChat[]; moving?: { done: number; all: number } }>();
  const [reading, setReading] = useState<{ chat: OldChat; messages?: Message[]; failed?: string }>();
  /** Which messages the open one's original has, once it is known. */
  const [covers, setCovers] = useState<{ of: string; messages: ReadonlySet<string> }>();
  const moved = head?.original !== undefined ? head.id : undefined;
  useEffect(() => {
    if (!moved) return;
    let current = true;
    originalHas(worker, moved).then((messages) => current && setCovers({ of: `${moved} ${head!.original}`, messages }), () => {});
    return () => void (current = false);
  }, [worker, moved, head?.original]);
  /** What this browser's copies were compared to be, as they were then and with the original the account had then. */
  const [compared, setCompared] = useState(() => kept<Record<string, Compared>>("compared") ?? {});
  const compare = (id: string, as: Compared) =>
    setCompared((all) => {
      const now = { ...all, [id]: as };
      keep("compared", now);
      return now;
    });
  const kind = ({ id, at }: Here): Kept => {
    const there = state.chats.find((c) => c.id === idOf(id));
    if (!there) return "here";
    const { original } = there;
    if (original === undefined) return "part";
    // It holds as long as neither changed. A new title leaves the time as it was, so the list's is looked at too.
    const as = compared[id];
    const title = old?.chats?.find((c) => c.id === id)?.title;
    const same = as?.at === at && as.original === original;
    if (same && (title === undefined || title === as.title)) return as.found === "all" ? "whole" : as.found === "missing" ? "older" : as.found;
    // Safari forgets what was compared when it quits. One of the same time is the one that moved from here; a later one may
    // be another browser's. A delete asks the account in any case.
    return original < at ? "older" : original === at && !same ? "whole" : "unknown";
  };
  const isIn = (c: Here) => ["whole", "more"].includes(kind(c));
  const toMove = old?.here.filter((c) => !isIn(c) && !["title", "apart"].includes(kind(c))) ?? [];
  /** Those that are only in this browser: what Chat offers to move by itself. */
  const onlyHere = old?.here.filter((c) => kind(c) === "here") ?? [];
  // Once some have moved, those the account has whole; before, all of them.
  const whole = old?.here.filter(isIn) ?? [];
  const toDrop = whole.length ? whole : (old?.here ?? []);
  useEffect(() => {
    if (canEdit) void hereOld().then((here) => here.length && setOld({ here, asked: !!kept("old-chats") }), () => {});
  }, [canEdit]);
  const dropping = useRef(false);
  // An old tab of Alto may have gone on with one: read again when the person comes back here.
  const look = useRef(() => {});
  /** Counts the lists the person asked for: a press brings the focus too, and what is read for that never takes the place of one. */
  const reads = useRef(0);
  look.current = () => {
    if (!canEdit || old?.moving || dropping.current) return;
    const turn = reads.current;
    void (async () => {
      const chats = old?.chats && (await listOld(false));
      const here = chats?.map(({ id, at }) => ({ id, at })) ?? (await hereOld());
      setOld((o) => (o?.moving || dropping.current || turn !== reads.current ? o : here.length ? { here, asked: o?.asked ?? !!kept("old-chats"), ...(chats && { chats }) } : undefined));
    })().catch(() => {});
  };
  useEffect(() => {
    const back = () => document.visibilityState === "visible" && look.current();
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => (window.removeEventListener("focus", back), document.removeEventListener("visibilitychange", back));
  }, []);
  useEffect(() => void (open && setReading(undefined)), [open]);
  const oldAgain = async (listed: boolean) => {
    const chats = listed ? await listOld() : undefined;
    const here = chats?.map(({ id, at }) => ({ id, at })) ?? (await hereOld());
    reads.current++;
    setOld(here.length ? { here, asked: true, ...(chats && { chats }) } : undefined);
    return chats;
  };
  const readOne = (chat: OldChat) => {
    go(undefined);
    setReading({ chat });
    readOld(chat.id).then((messages) => setReading((r) => (r?.chat === chat ? { chat, messages } : r)), (e: unknown) => setReading((r) => (r?.chat === chat ? { chat, failed: errorText(e) } : r)));
  };
  async function move(chats: Here[]) {
    keep("old-chats", "asked");
    const tell = (done: number) => setOld((o) => o && { ...o, asked: true, moving: { done, all: chats.length } });
    tell(0);
    const not = await moveOld(chats, { place: (chat, at, lines) => placeFor(worker, chat, at, lines, Object.entries(compared).some(([id, as]) => idOf(id) === chat && as.found === "missing")), bring: commands.bring, keep: (chat, at, lines) => keepOriginal(worker, chat, at, lines), whole: commands.whole, compared: compare }, tell);
    if (!not.length) setToasts([{ id: Date.now(), text: `Your account has ${chats.length === 1 ? "it" : `all ${chats.length}`} now, whole.` }]);
    else {
      const names = not.flatMap(({ title }) => (title ? [`“${title}”`] : []));
      const which = names.length ? ` ${names.slice(0, 3).join(", ")}${not.length > Math.min(3, names.length) ? ` and ${not.length - Math.min(3, names.length)} more` : ""} ${not.length === 1 ? "isn't" : "aren't"} there whole yet:` : " Not all is there whole yet:";
      setToasts([{ id: Date.now(), text: `Your account has ${chats.length - not.length} of ${chats.length} now, whole.${which} ${errorText(not[0]!.why).replace(/\.?$/, ".")} Nothing was deleted here.`, problem: true }]);
    }
    await oldAgain(!!old?.chats).catch(problem);
  }
  /** Deletes these here, once the person said yes to Alto, one by one. What the list said the account has, the account is asked for again first. */
  async function drop(chats: Here[]) {
    dropping.current = true;
    await dropThese(chats).finally(() => (dropping.current = false));
  }
  async function dropThese(chats: Here[]) {
    const may = await mayDrop(chats).catch((e: unknown) => (problem(e), "no" as const));
    if (may === "reload") return setToasts([{ id: Date.now(), text: "Nothing was deleted: this Alto page is from before an update. Reload it, then delete them.", problem: true }]);
    if (may === "gone") {
      setToasts([{ id: Date.now(), text: `Nothing was deleted: ${chats.length === 1 ? "it" : "they"} changed or went away in another tab.`, problem: true }]);
      const open = chats.find((c) => c.id === reading?.chat.id);
      const now = await oldAgain(!!open || !!old?.chats).catch(problem);
      // The open one as it is now, so Delete is for that.
      const again = open && now?.find((c) => c.id === open.id);
      return again ? readOne(again) : open && setReading(undefined);
    }
    if (may === "no") return void (await oldAgain(!!old?.chats).catch(problem));
    keep("old-chats", "asked");
    // Reading a long one takes seconds.
    setToasts(chats.some((c) => kind(c) !== "here") ? [{ id: Date.now(), text: "Checking what your account has before anything is deleted…", busy: true }] : []);
    const left = { missing: 0, title: 0, added: 0, silent: 0 };
    for (const c of chats) {
      const said = kind(c);
      try {
        const check = ["whole", "more", "title", "unknown"].includes(said);
        const now = check ? await originalHere(c.id) : undefined;
        // Gone already, in another tab.
        if (check && !now) continue;
        let found: Found = "all";
        if (now) {
          const is = await inAccount(worker, idOf(c.id), now.lines, true);
          compare(c.id, { at: now.at, title: now.title, original: is.at, found: is.found });
          found = is.found;
        } else if (said !== "here" && !(await readAll(worker, idOf(c.id))).length) found = "missing";
        if (found === "missing") left.missing++;
        else if (found === "title" && said !== "title") left.title++;
        else if (!(await dropOld(c))) left.added++;
        else if (reading?.chat.id === c.id) setReading(undefined);
      } catch {
        left.silent++;
      }
    }
    const kept = left.missing + left.title + left.added + left.silent;
    const why = left.silent ? "your account didn't answer, so it isn't sure what it has" : left.missing ? "something in this browser isn't in your account" : left.title ? "its title, or the app it is about, is different in your account" : "something was added since you were asked";
    setToasts([{ id: Date.now(), ...(kept ? { text: `${chats.length === 1 ? "It wasn't" : `${conversations(kept)} ${kept === 1 ? "wasn't" : "weren't"}`} deleted: ${why}.`, problem: true } : { text: "Deleted from this browser." }) }]);
    await oldAgain(!!old?.chats).catch(problem);
  }

  const pick = (id: string) => {
    keep("model", id);
    setModel(id);
  };
  return (
    <>
      <Panels
        glassHeader
        headers={{ left: <span className="chat-name"><AppName /></span>, main: <Bar head={head} other={!!reading} here={!!head?.made && front?.draft === head.made.id} canEdit={canEdit} onNew={() => (setReading(undefined), go(undefined))} onSave={(h) => void originalFile(worker, h.id).then((file) => { const url = URL.createObjectURL(file); saveFile(url, `${h.title.replace(/[^\p{L}\p{N} ]+/gu, " ").trim().slice(0, 60) || "Conversation"}.jsonl`); setTimeout(() => URL.revokeObjectURL(url), 60_000); }).catch(problem)} onDelete={setDeleting} onProblem={problem} /> }}
        left={<List old={old && (old.asked || !onlyHere.length) ? { ...old, toMove: toMove.length, rest: toMove.every((c) => kind(c) !== "here"), kind, reading: reading?.chat.id, onShow: () => void oldAgain(true).catch(problem), onRead: readOne, onMove: () => void move(toMove), toDrop, onDrop: () => void drop(toDrop) } : undefined} chats={state.chats} open={open} running={{ ...others, ...runs }} onOpen={(id) => (setReading(undefined), go(id))} />}
      >
        <section className="chat" aria-label={reading?.chat.title ?? head?.title ?? "New conversation"}>
          {reading ? (
            <>
              <Thread
                key={reading.chat.id}
                chat={reading.chat.id}
                held={reading.messages || reading.failed ? { messages: reading.messages ?? [], rev: 0, failed: reading.failed } : undefined}
                at={reading.chat.at}
                past
                canEdit={false}
                onRetry={() => {}}
                onReload={() => readOne(reading.chat)}
              />
              <Past
                kind={kind(reading.chat)}
                busy={!!old?.moving}
                onMove={() => void move([reading.chat])}
                onOpen={() => (setReading(undefined), go(idOf(reading.chat.id)))}
                onDrop={() => void drop([{ id: reading.chat.id, at: reading.chat.at }])}
              />
            </>
          ) : fresh ? (
            <Hello canEdit={canEdit} onPick={(text) => void ask(text, [])}>
              {old && !old.asked && onlyHere.length > 0 && (
                <Notice icon={Clock01Icon} title={`Move your ${conversations(onlyHere.length)} from Alto's earlier chat here?`}>
                  <p>They are only in this browser. Moved to your account, they are on all your devices, with every step and picture. This browser keeps its copy until you delete it.</p>
                  <p className="chat-ways">
                    <button type="button" className="outline-btn" onClick={() => void move(onlyHere)}>Move them</button>
                    <button type="button" className="muted-btn" onClick={() => (keep("old-chats", "asked"), setOld({ ...old, asked: true }))}>Not now</button>
                  </p>
                </Notice>
              )}
            </Hello>
          ) : (
            <Thread
              key={open}
              chat={open!}
              held={shown}
              original={head?.original !== undefined && covers?.of === `${head.id} ${head.original}` ? { has: covers.messages, of: (id) => originalOf(worker, open!, id), onProblem: problem } : undefined}
              running={running}
              at={head?.at ?? Date.now()}
              canEdit={canEdit}
              onRetry={() => void retry()}
              onReload={() => (setHeld((all) => ({ ...all, [open!]: { ...all[open!]!, rev: -1, failed: undefined } })), setAgain((n) => n + 1))}
            />
          )}
          {canEdit && !reading && <Composer key={fresh ? "to-new" : `to-${open}`} chat={fresh ? "new" : open!} empty={fresh} running={running} waiting={!fresh && !shown} model={model} onModel={pick} onSend={ask} onStop={() => running?.stop()} quote={selection !== left ? selection : null} onQuoted={(gone) => setLeft(gone ? selection : null)} about={fresh && front?.draft ? front.app.name : undefined} onProblem={problem} mayRestart={() => !Object.keys(now.current.runs).length} />}
        </section>
      </Panels>
      <Confirm open={!!deleting} onOpenChange={(on) => !on && setDeleting(undefined)} title="Delete this conversation?" action="Delete" onAction={() => remove(deleting!)}>
        It is gone on all your devices{deleting?.original !== undefined ? ", its original too" : ""}.{deleting?.made ? ` The draft of ${deleting.made.name} stays in your Library.` : ""}{old?.here.some(({ id }) => idOf(id) === deleting?.id) ? " This browser keeps its copy from Alto's earlier chat, in the list." : ""}
      </Confirm>
      <Toasts connection={connection} canEdit={canEdit} toasts={toasts} onClose={(id) => setToasts((all) => all.filter((t) => t.id !== id))} />
    </>
  );
}

/** Whether `answered`, a provider's own id, is the model that was asked for. */
const sameModel = (asked: string, answered: string) => {
  const plain = (id: string) => id.replace(/^.*\//, "").replace(/\./g, "-");
  return plain(answered).startsWith(plain(asked)) || plain(asked).startsWith(plain(answered));
};

const conversations = (n: number) => `${n} ${n === 1 ? "conversation" : "conversations"}`;

/** "Today", "Yesterday", or the day: how the sidebar groups conversations. */
function dayOf(at: number): string {
  const day = new Date(at).setHours(0, 0, 0, 0);
  const today = new Date().setHours(0, 0, 0, 0);
  if (day === today) return "Today";
  if (day >= today - 90_000_000) return "Yesterday";
  return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** Where a conversation of Alto's earlier chat is, besides in this browser: nowhere, in the account with long steps cut and big pictures smaller, there but not as it is here now, there in a version that differs both ways, there but for its title or draft, there in one that nobody compared with this, whole with more besides, or whole. */
type Kept = "here" | "part" | "older" | "apart" | "title" | "unknown" | "more" | "whole";

/** What deleting these from this browser takes away for good. */
function lost(kinds: Kept[]): string {
  const n = kinds.length;
  const of = (kind: Kept) => kinds.filter((k) => k === kind).length;
  const say = (kind: Kept, one: string, some: (which: string, all: boolean) => string) => (of(kind) ? (n === 1 ? one : some(of(kind) === n ? "They" : of(kind) === 1 ? "One" : `${of(kind)}`, of(kind) === n)) : "");
  const are = (which: string) => (which === "One" ? "is" : "are");
  const said = [
    say("here", "It is nowhere else, so it is gone for good.", (which) => `${which} ${are(which)} nowhere else, and gone for good.`),
    say("part", "Your account has it with long steps cut and big pictures made smaller. What is missing there is only here, and gone for good.", (which) => `${which} ${are(which)} in your account with long steps cut and big pictures made smaller: what is missing there is gone for good.`),
    say("older", "Your account doesn't have it as it is here now. What is missing there is only here, and gone for good.", (which) => `${which} ${are(which)} in your account, but not as here now: what is missing there is gone for good.`),
    say("apart", "Your account has a different version of it. What is different here is only here, and gone for good.", (which) => `${which} ${are(which)} in your account in a different version: what is different here is gone for good.`),
    say("title", "Your account has every message of it. Only its title, or the app it is about, is different there.", (which) => `${which} ${are(which)} in your account with every message: only the title, or the app it is about, is different there.`),
    say("unknown", "Your account has a version of it that wasn't compared with this one yet. If something is missing there, it isn't deleted.", (which) => `${which} ${are(which)} in your account in a version that wasn't compared yet: if something is missing there, it isn't deleted.`),
  ].filter(Boolean);
  return said.length ? said.join(" ") : n === 1 ? `Your account has all of it${kinds[0] === "more" ? " and more" : ""}.` : "Your account has all of them, whole.";
}

/** The same, to read before Delete is pressed: Alto's own question can't know it. */
const lostIf = (kinds: Kept[]) => (kinds.every((k) => k === "whole" || k === "more") ? lost(kinds) : `If you delete ${kinds.length === 1 ? "it" : "them"}: ${lost(kinds).replace(/^(They|One|It|Your)\b/, (w) => w.toLowerCase())}`);

/** Under a conversation of Alto's earlier chat, where the box would be: where it is, and what can be done with it. */
function Past({ kind, busy, onMove, onOpen, onDrop }: { kind: Kept; busy: boolean; onMove: () => void; onOpen: () => void; onDrop: () => void }) {
  return (
    <div className="chat-past">
      <p>
        {kind === "here"
          ? "From Alto's earlier chat, only in this browser. Move it to your account to go on with it."
          : kind === "part"
            ? "Your account has this one with long steps cut and big pictures made smaller. All of it is only here."
            : kind === "older"
              ? "Your account doesn't have this one as it is here now. What is missing there is only here."
              : kind === "apart"
                ? "Your account has a different version of this one, so both stay as they are."
                : kind === "title"
                  ? "Your account has every message of this one. Only its title, or the app it is about, is different there."
                  : kind === "unknown"
                    ? "Your account has a version of this one. Bring this copy over to compare them, so that nothing in it is missing there."
                    : `Your account has all of this${kind === "more" ? " and more" : " one"}. This is the copy in this browser.`}
      </p>
      {kind !== "whole" && kind !== "more" && <p>{lostIf([kind])}</p>}
      <p className="chat-ways">
        {["whole", "more", "title", "apart"].includes(kind) ? (
          <button type="button" className="solid-btn" onClick={onOpen}>Go on with it</button>
        ) : (
          <button type="button" className="solid-btn" disabled={busy} onClick={onMove}>{kind === "here" ? "Move it" : "Bring the rest over"}</button>
        )}
        <button type="button" className="outline-btn" disabled={busy} onClick={onDrop}>Delete here</button>
      </p>
    </div>
  );
}

/** What is left in Alto's earlier chat in this browser, and what the list offers for it. */
interface OldList {
  here: Here[];
  chats?: OldChat[];
  moving?: { done: number; all: number };
  /** How many the account doesn't have whole; `rest`: it has a part of each of those. */
  toMove: number;
  rest: boolean;
  kind: (chat: Here) => Kept;
  reading?: string;
  /** Those that Delete is for. */
  toDrop: Here[];
  onShow: () => void;
  onRead: (chat: OldChat) => void;
  onMove: () => void;
  onDrop: () => void;
}

function List({ old, chats, open, running, onOpen }: { old?: OldList; chats: Head[]; open?: string; running: Record<string, unknown>; onOpen: (id: string) => void }) {
  const { closeSheet } = usePanels();
  const days = new Map<string, Head[]>();
  for (const c of [...chats].sort((a, b) => b.at - a.at)) days.set(dayOf(c.at), [...(days.get(dayOf(c.at)) ?? []), c]);
  return (
    <Sidebar label="Conversations">
      {!chats.length && !old && <p className="chat-none">No conversations yet.</p>}
      {[...days].map(([day, some]) => (
        <SidebarGroup key={day} label={day}>
          {some.map((c) => (
            <SidebarItem key={c.id} selected={c.id === open} note={running[c.id] ? "…" : undefined} onClick={() => (onOpen(c.id), closeSheet())}>
              {c.title}
            </SidebarItem>
          ))}
        </SidebarGroup>
      ))}
      {old && (
        <SidebarGroup label="Alto's earlier chat, in this browser">
          {old.moving ? (
            <p className="chat-none" role="status">Moving {old.moving.done} of {old.moving.all}</p>
          ) : (
            <>
              {old.chats?.map((c) => (
                <SidebarItem key={c.id} selected={c.id === old.reading} note={{ here: undefined, part: "In part", older: "In part", apart: "Different", title: "Details differ", unknown: "Not compared", more: "Moved", whole: "Moved" }[old.kind(c)]} onClick={() => (old.onRead(c), closeSheet())}>
                  {c.title}
                </SidebarItem>
              ))}
              {!old.chats && <SidebarItem icon={Clock01Icon} onClick={old.onShow}>Show {conversations(old.here.length)}</SidebarItem>}
              {old.toMove > 0 && <SidebarItem icon={CloudUploadIcon} onClick={old.onMove}>{old.rest ? `Bring the rest of ${old.toMove} over` : `Move ${old.toMove} to your account`}</SidebarItem>}
              <SidebarItem icon={Delete02Icon} onClick={old.onDrop}>
                {old.toDrop.length < old.here.length ? `Delete the ${old.toDrop.length} that moved` : `Delete ${old.here.length === 1 ? "it" : `all ${old.here.length}`} here`}
              </SidebarItem>
              <p className="chat-none">{lostIf(old.toDrop.map(old.kind))} Apps you made stay in your Library.</p>
            </>
          )}
        </SidebarGroup>
      )}
    </Sidebar>
  );
}

/** Over the conversation: a new one, this one's name with what can be done to it, and across from them its app. */
function Bar({ head, other, here, canEdit, onNew, onSave, onDelete, onProblem }: { /** Saves a moved conversation as it was, in a file. */ onSave: (head: Head) => void; head?: Head; /** Something else shows, which a new conversation leaves. */ other: boolean; /** Its app is what Alto shows beside this. */ here: boolean; canEdit: boolean; onNew: () => void; onDelete: (head: Head) => void; onProblem: (e: unknown) => void }) {
  const show = () => alto.drafts.open(head!.made!.id).catch((e: unknown) => onProblem(e instanceof CloudError && e.code === "no-draft" ? new Error(`${head!.made!.name} isn't in this browser: it was deleted, or made in another one.`) : e));
  return (
    <div className="chat-bar">
      <div className="bar-side">
        {canEdit && (head || other) && (
          <div className="pill">
            <IconButton icon={Add01Icon} label="New conversation" onClick={onNew} />
          </div>
        )}
        {head &&
          (canEdit ? (
            <Menu label="Conversation" trigger={<button type="button" className="pill is-words chat-title"><span>{head.title}</span></button>}>
              {head.original !== undefined && <Item icon={Download01Icon} onSelect={() => onSave(head)}>Save the original</Item>}
              <Item icon={Delete02Icon} danger onSelect={() => onDelete(head)}>Delete conversation</Item>
            </Menu>
          ) : (
            <p className="pill is-words chat-title"><span>{head.title}</span></p>
          ))}
      </div>
      <div className="bar-side">
        {!canEdit && <p className="pill is-words"><span>View only</span></p>}
        {head?.made && !here && (
          <button type="button" className="pill is-words chat-app" onClick={() => void show()}>
            <Icon name={PackageIcon} />
            <span>Open {head.made.name}</span>
          </button>
        )}
      </div>
    </div>
  );
}

/** A new conversation: the assistant's face, and a few apps to ask for, or what it asks first (`children`). */
function Hello({ canEdit, onPick, children }: { canEdit: boolean; onPick: (text: string) => void; children?: ReactNode }) {
  const [ideas] = useState(() => someIdeas(4));
  return (
    <div className="chat-hello">
      <img src="/icon.svg" alt="" width={56} height={56} />
      <h1>What do you want to make?</h1>
      {children}
      {canEdit && !children && (
        <ul>
          {ideas.map((idea) => (
            <li key={idea.label}>
              <button type="button" className="pill is-words" onClick={() => onPick(idea.ask)}><span>{idea.label}</span></button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Thread({ chat, held, original, running, at, past, canEdit, onRetry, onReload }: { /** It moved here, and what was cut can be had whole. */ original?: Original; /** It is only read: nothing is being answered in it. */ past?: boolean; chat: string; held?: Held; running?: Run; at: number; canEdit: boolean; onRetry: () => void; onReload: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  // The newest words stay in view until the person scrolls away from them.
  const follow = useRef(true);
  /** Where this put it last: above that, the person scrolled, whether the browser has said so yet or not. */
  const put = useRef(0);
  useLayoutEffect(() => {
    const el = box.current!;
    if (el.scrollTop < put.current - 4) follow.current = false;
    if (follow.current) el.scrollTop = el.scrollHeight;
    put.current = el.scrollTop;
  });
  const messages = held?.messages ?? [];
  const last = messages[messages.length - 1];
  // Being written by another page: one here holds its lock, and one on another device goes on writing.
  const going = !running && last?.from === "assistant" ? last.going : undefined;
  const [quiet, setQuiet] = useState(false);
  useEffect(() => {
    if (!going) return;
    let gone = false;
    const look = async () => {
      const over = going === DEVICE ? !(await navigator.locks.query()).held?.some((l) => l.name === lockOf(chat)) : Date.now() - at > QUIET_MS;
      if (!gone) setQuiet(over);
    };
    void look();
    const timer = setInterval(() => void look(), 3000);
    return () => ((gone = true), clearInterval(timer));
  }, [going, chat, at]);
  return (
    <div
      className="chat-scroll"
      ref={box}
      onScroll={(e) => {
        const el = e.currentTarget;
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
      }}
    >
      {!held ? (
        <div className="chat-messages" role="status" aria-label="Opening the conversation">
          <Skeleton width="60%" height={16} />
          <Skeleton width="80%" height={16} />
          <Skeleton width="45%" height={16} />
        </div>
      ) : (
        <ol className="chat-messages" aria-label="Messages">
          {held.failed && <li><Notice tone="problem" title="This conversation can't be read" action={{ label: "Try again", run: onReload }}>{held.failed}</Notice></li>}
          {messages.map((m) => (m.from === "person" ? <Asked key={m.id} message={m} original={original?.has.has(m.id) ? original : undefined} /> : running && m.id === last?.id && m.going ? null : <Answered key={m.id} parts={m.parts} whole={original?.has.has(m.id) && !m.again ? () => original.of(m.id) : undefined} model={m.model} onAgain={canEdit && !running && m.id === last?.id && !m.going && !m.stop ? onRetry : undefined} />))}
          {running && <Answered parts={running.now.parts} doing={running.now.doing} live />}
          {going && !quiet && <li><ShimmerText>{going === DEVICE ? "Answering in another window" : "Answering on another device"}</ShimmerText></li>}
          {!running && last?.from === "assistant" && last.stop && <li><Why stop={last.stop} onRetry={canEdit ? onRetry : undefined} /></li>}
          {!running && !past && (going ? quiet : last?.from === "person") && <li><Why stop={{ code: "closed", message: "Chat closed before this was answered." }} onRetry={canEdit ? onRetry : undefined} /></li>}
        </ol>
      )}
    </div>
  );
}

/** A moved conversation's messages as they were. */
interface Original {
  /** The messages it has: what was said since the move has no other form than the one shown. */
  has: ReadonlySet<string>;
  of: (message: string) => Promise<ThreadMessage>;
  onProblem: (e: unknown) => void;
}

function Asked({ message, original }: { message: Extract<Message, { from: "person" }>; original?: Original }) {
  /** What was attached, as it was: a picture in its full size in a page of its own, anything else saved. */
  const open = (i: number) => {
    const page = window.open("", "_blank");
    original!.of(message.id).then(async (m) => {
      const part = (m.attachments ?? []).flatMap((a) => (a.content ?? []).filter((p) => (p.type === "image" && p.image.startsWith("data:")) || (p.type === "text" && p.text)))[i];
      const blob = part?.type === "image" ? await (await fetch(part.image)).blob() : new Blob([part?.type === "text" ? part.text : ""], { type: "text/plain" });
      const url = URL.createObjectURL(blob);
      if (page) page.location.href = url;
      else saveFile(url, message.files![i]!.name);
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }).catch((e: unknown) => (page?.close(), original!.onProblem(e)));
  };
  return (
    <li className="chat-asked">
      {message.files && <Files files={message.files} onOpen={original && open} />}
      {message.text && <p>{message.text}</p>}
    </li>
  );
}

/** Saves what is at `url` as `name`. */
function saveFile(url: string, name: string) {
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  link.click();
}

const Files = ({ files, onRemove, onOpen }: { files: Attached[]; onRemove?: (i: number) => void; /** Shows one as it was before it moved here. */ onOpen?: (i: number) => void }) => (
  <ul className="chat-files" aria-label="Attached">
    {files.map((f, i) => (
      <li key={i}>
        {f.type === "image" ? <img src={f.data} alt="" /> : <Icon name={File01Icon} />}
        <span>{f.name}</span>
        {onOpen && <IconButton icon={ArrowExpand01Icon} label={`Open ${f.name} as it was`} onClick={() => onOpen(i)} />}
        {onRemove && <IconButton icon={Cancel01Icon} label={`Remove ${f.name}`} onClick={() => onRemove(i)} />}
      </li>
    ))}
  </ul>
);

/** A tool as a line of the trace: while it runs, once it ran, when it couldn't. */
const TOOLS: Record<string, [icon: AnyIcon, doing: string, done: string, failed: string]> = {
  create_dev_app: [PackageIcon, "Making", "Made", "Couldn't make"],
  write_file: [PencilEdit02Icon, "Writing", "Wrote", "Couldn't write"],
  read_file: [File01Icon, "Reading", "Read", "Couldn't read"],
  delete_file: [Delete02Icon, "Deleting", "Deleted", "Couldn't delete"],
  list_files: [Folder01Icon, "Listing the files", "Listed the files", "Couldn't list the files"],
  get_app_logs: [SourceCodeIcon, "Reading the logs", "Read the logs", "Couldn't read the logs"],
  skill: [BookOpen01Icon, "Reading how to do it", "Read how to do it", "Couldn't read how to do it"],
  plan: [LeftToRightListBulletIcon, "Planning", "Planned", "Couldn't plan"],
};
const tool = (name: string) => TOOLS[name] ?? [AiMagicIcon, "Working", "Did a step", "Couldn't do a step"];
const what = ({ name, input }: Step) => {
  if (name === "create_dev_app") return String(input.name ?? "the app");
  if (name === "plan" && Array.isArray(input.steps)) return `${input.steps.length} ${input.steps.length === 1 ? "step" : "steps"}`;
  return ["write_file", "read_file", "delete_file"].includes(name) ? String(input.path ?? "a file") : "";
};

/** What came back from a step, or what was sent where that says more. */
function detail({ name, input, output }: Step): ReactNode {
  if (name === "plan" && Array.isArray(input.steps)) return <ol>{input.steps.map((s, i) => <li key={i}>{String(s)}</li>)}</ol>;
  const text = name === "write_file" ? String(input.content ?? "") : typeof output === "string" ? output : JSON.stringify(output, null, 2);
  return text && <pre tabIndex={0}>{text}</pre>;
}

/** One thing the assistant did; one that failed starts open, on why. */
function Did({ step: kept, whole }: { step: Step; /** The step as it was, where this one is cut. */ whole?: () => Promise<Step> }) {
  const [all, setAll] = useState<Step>();
  const [problem, setProblem] = useState<string>();
  const step = all ?? kept;
  const more = whole && !all && isCut([kept.input, kept.output, kept.error]) && (
    <p>
      <button type="button" className="muted-btn" onClick={() => whole().then(setAll, (e: unknown) => setProblem(errorText(e)))}>Show all of it</button> {problem}
    </p>
  );
  const [icon, , done, failed] = tool(step.name);
  const bad = step.error !== undefined;
  return <TraceStep icon={icon} title={`${bad ? failed : done} ${what(step)}`.trim()} status={bad ? "failed" : undefined} defaultOpen={bad}>{((bad ? <p>{step.error}</p> : detail(step)) || more) && <>{bad ? <p>{step.error}</p> : detail(step)}{more}</>}</TraceStep>;
}

/** Under an answer: its words copied, and the newest one written again. */
function Under({ parts, onAgain }: { parts: Part[]; onAgain?: () => void }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const back = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(back);
  }, [copied]);
  const words = parts.flatMap((p) => (p.type === "text" ? [p.text.trim()] : [])).join("\n\n");
  if (!words && !onAgain) return null;
  return (
    <div className="chat-under" data-newest={onAgain ? "" : undefined}>
      {words && <IconButton swap size={14} icon={copied ? Tick02Icon : Copy01Icon} label={copied ? "Copied" : "Copy"} onClick={() => void copyText(words).then(() => setCopied(true), () => {})} />}
      {onAgain && <IconButton size={14} icon={RefreshIcon} label="Regenerate" onClick={onAgain} />}
    </div>
  );
}

/** The step at `at` of an answer of Alto's earlier chat, all of it. */
function stepOf(m: ThreadMessage, at: number): Step {
  const call = m.content.filter((p) => p.type === "tool-call")[at];
  if (!call) throw new Error("The original doesn't have this step.");
  return { type: "step", name: call.toolName, input: call.args as Record<string, unknown>, ...(call.isError ? { error: String(call.result) } : { output: call.result }) };
}

function Answered({ parts, whole, doing, model, live, onAgain }: { parts: Part[]; /** The answer as it was, for one that moved here with something cut. */ whole?: () => Promise<ThreadMessage>; doing?: string; model?: string; live?: boolean; onAgain?: () => void }) {
  // Steps in a row are one trace.
  const groups: Part[][] = [];
  for (const p of parts) {
    const group = groups[groups.length - 1];
    if (p.type === "step" && group?.[0]?.type === "step") group.push(p);
    else groups.push([p]);
  }
  const lastText = parts[parts.length - 1]?.type === "text";
  return (
    <li className="chat-answer">
      {groups.map((group, i) => {
        const [first] = group;
        if (first!.type === "text") return <p key={i}>{first!.text}</p>;
        const steps = (group as Step[]).map((s, j) => <Did key={j} step={s} whole={whole && (async () => stepOf(await whole(), parts.filter((p) => p.type === "step").indexOf(s)))} />);
        // Several are one line once the answer went on.
        const over = !live || i < groups.length - 1;
        return <Trace key={i}>{over && steps.length > 2 ? <TraceStep icon={AiMagicIcon} title={`Took ${steps.length} steps`}><Trace>{steps}</Trace></TraceStep> : steps}</Trace>;
      })}
      {live && (doing ? <Trace><TraceStep icon={tool(doing)[0]} title={tool(doing)[1]} status="running" /></Trace> : !lastText && <span role="status"><ShimmerText>Thinking</ShimmerText></span>)}
      {model && <small>Answered by {model}, not the model you picked.{!/claude/.test(model) ? "" : " ChatGPT's models need the AI Gateway app."}</small>}
      {!live && <Under parts={parts} onAgain={onAgain} />}
    </li>
  );
}

/** Why there is no answer, or not the whole of one, and what to do about it. */
function Why({ stop, onRetry }: { stop: Stop; onRetry?: () => void }) {
  const again = onRetry && { label: "Try again", run: onRetry };
  if (stop.code === "stopped") return <Notice title="Stopped" action={again} />;
  const has = /refused|gateway/i.test(stop.message);
  if (stop.code === "not-configured")
    return (
      // There is a key, but the company refused it, or the person's AI Gateway has none: Alto's words say which.
      <Notice tone="warning" title={has ? "Chat can't use your AI key" : "Chat needs an AI key"} action={again}>
        <p>{has ? stop.message : "It answers with your own key, so you pay the AI company and nobody else. Add one in Settings, then try again."}</p>
        <p className="chat-ways">
          <button type="button" className="outline-btn" onClick={() => void alto.openSettings().catch(() => {})}>Open Settings</button>
          <button type="button" className="muted-btn" onClick={() => void alto.openExternal("https://platform.claude.com/settings/keys").catch(() => {})}>Get a key from Anthropic</button>
        </p>
      </Notice>
    );
  if (stop.code === "denied")
    return (
      <Notice tone="warning" title="Chat isn't allowed to use AI" action={again}>
        <p>Allow it in Settings, under App permissions, then try again.</p>
        <p className="chat-ways"><button type="button" className="outline-btn" onClick={() => void alto.openSettings().catch(() => {})}>Open Settings</button></p>
      </Notice>
    );
  return <Notice tone={stop.code === "closed" ? undefined : "problem"} title={stop.code === "closed" ? "No answer yet" : "Chat couldn't answer"} action={again}>{stop.message}</Notice>;
}

/** What is in front, for the model: other people's words, and said so. */
function inFront(front: AssistantContext | null): string | undefined {
  if (!front || front.draft) return undefined;
  const names = JSON.stringify({ app: front.app.name, ...(front.file && { file: front.file.name }) });
  return `In Alto the person has this open beside you, by the names others gave it: ${names}. You can't read it or change it; if they ask about it, have them select or paste what they mean.`;
}

function Composer({ chat, empty, running, waiting, model, onModel, onSend, onStop, onProblem, mayRestart, quote, onQuoted, about }: {
  chat: string;
  empty: boolean;
  running?: Run;
  /** The conversation isn't read yet. */
  waiting: boolean;
  model: string;
  onModel: (id: string) => void;
  onSend: (text: string, files: Attached[]) => Promise<boolean>;
  onStop: () => void;
  onProblem: (e: unknown) => void;
  /** Whether the page may start again now: no answer is being written. */
  mayRestart: () => boolean;
  /** What is selected in the app in front; it goes along with a message, unless the person takes it off. */
  quote: EmbeddedSelection | null;
  /** It went along or was taken off, or is back as the message couldn't be kept. */
  onQuoted: (gone: boolean) => void;
  /** The draft a new conversation would be about. */
  about?: string;
}) {
  // Words not sent yet come back with the conversation, after a restart of the page too.
  const [text, setText] = useState(() => kept<string>(`text:${chat}`) ?? "");
  const type = (next: string) => (setText(next), keep(`text:${chat}`, next || undefined));
  const [files, setFiles] = useState<Attached[]>([]);
  const [sending, setSending] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = box.current!;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  // Ready to type, where the page has the focus already: a frame may not take it.
  useEffect(() => {
    if (document.hasFocus()) box.current!.focus();
  }, []);

  const add = async (list: Iterable<File>) => {
    for (const file of list) {
      try {
        const one = await attach(file);
        setFiles((all) => [...all, one]);
      } catch (e) {
        onProblem(e);
      }
    }
  };
  // Dictation: what is said goes after what the box had.
  const [listening, setListening] = useState<{ stop(): void }>();
  const speak = () => {
    const before = text.trim();
    setListening(
      dictate({
        heard: (said) => type([before, said].filter(Boolean).join(" ")),
        ended: (problem) => {
          setListening(undefined);
          if (problem) onProblem(new Error(problem));
        },
        mayRestart,
      }),
    );
  };
  useEffect(() => () => listening?.stop(), [listening]);
  const ready = !!(text.trim() || files.length) && !sending && !waiting && !running;
  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!ready) return;
    listening?.stop();
    setSending(true);
    const quoted: Attached[] = quote ? [{ name: quote.label, type: "text", data: `Selected in ${quote.app.name}${quote.lines ? `, lines ${quote.lines.join(" to ")}` : ""}: ${quote.text ?? quote.label}` }] : [];
    const sent = { text: text.trim(), files: [...files, ...quoted] };
    type("");
    setFiles([]);
    onQuoted(true);
    if (!(await onSend(sent.text, sent.files))) {
      setText((now) => now || sent.text);
      setFiles((now) => (now.length ? now : files));
      onQuoted(false);
    }
    setSending(false);
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) void submit(e as unknown as FormEvent);
  };
  const onPaste = (e: ClipboardEvent) => {
    if (!e.clipboardData.files.length) return;
    e.preventDefault();
    void add(e.clipboardData.files);
  };
  return (
    <form className="field chat-composer" aria-label="Write" onSubmit={submit} onDragOver={(e) => e.preventDefault()} onDrop={(e) => (e.preventDefault(), void add(e.dataTransfer.files))}>
      {files.length > 0 && <Files files={files} onRemove={(i) => setFiles((all) => all.filter((_, j) => j !== i))} />}
      {quote && <Files files={[{ name: `${quote.label} in ${quote.app.name}`, type: "text", data: "" }]} onRemove={() => onQuoted(true)} />}
      <textarea ref={box} aria-label="Message" rows={1} placeholder={about ? `Ask for a change to ${about}` : empty ? "Describe an app" : "Ask for a change"} value={text} onChange={(e) => type(e.target.value)} onKeyDown={onKey} onPaste={onPaste} />
      <div className="chat-tools">
        <input ref={picker} type="file" hidden multiple accept={ACCEPT} onChange={(e) => (void add([...e.target.files!]), (e.target.value = ""))} />
        <IconButton icon={Attachment01Icon} label="Attach" onClick={() => picker.current!.click()} />
        <Menu label="Model" side="top" align="end" width={280} trigger={<button type="button" className="tb chat-model">{chatModel(model).name}<Icon name={ArrowDown01Icon} size={14} /></button>}>
          {CLAUDE_MODELS.map((m) => <Item key={m.id} checked={m.id === model} end={m.description} onSelect={() => onModel(m.id)}>{m.name}</Item>)}
          <Line />
          {GPT_MODELS.map((m) => <Item key={m.id} checked={m.id === model} end="With AI Gateway" onSelect={() => onModel(m.id)}>{m.name}</Item>)}
        </Menu>
        {canDictate && (listening ? <IconButton icon={StopIcon} label="Stop dictating" className="send is-stop" onClick={() => listening.stop()} /> : <IconButton icon={AudioWave01Icon} label="Dictate" onClick={speak} />)}
        {running ? <IconButton icon={StopIcon} label="Stop" className="send is-stop" onClick={onStop} /> : <IconButton type="submit" icon={ArrowUp02Icon} label="Send" className="send" disabled={!ready} />}
      </div>
    </form>
  );
}

/** The person's conversations, their home file; signed out there is none. */
async function start(): Promise<{ worker?: LiveWorker; problem?: string }> {
  try {
    const id = (await alto.liveFile())?.actor;
    if (!id) return { problem: "Sign in to chat: your conversations are kept in your account." };
    return { worker: await alto.liveWorkers.open(id) };
  } catch (e) {
    return { problem: e instanceof CloudError && e.code === "signed-out" ? "Sign in to chat: your conversations are kept in your account." : errorText(e) };
  }
}

void start().then(({ worker, problem }) => createRoot(document.getElementById("root")!).render(worker ? <Live worker={worker} /> : <div className="alone" role="alert"><p>{problem}</p></div>));

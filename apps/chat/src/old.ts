// The conversations of Alto's own chat, from before this app: they are in this browser, in Alto's database. Alto gives
// them to this app alone, once the person pressed (workers/dashboard/src/lib/old-chats.ts). Here they can be read as they
// are, moved into the person's account, each under the id it had, so moving one again adds nothing twice, or deleted.
//
// Moved, a conversation is one of Chat's, where a message has a limit: long steps are cut and big pictures made smaller.
// Its original goes along beside it, every message as it was (original.ts), and only then has the account all of it. A
// move deletes nothing in this browser: that is the person's, and Chat says what they would lose.
import { StatewireSendError } from "statewire";
import type { ThreadMessage } from "@assistant-ui/react";
import { CloudError } from "@alto-os/sdk";
import { MAX_MESSAGE, type Attached, type Made, type Message, type Part } from "../backend/src/chat";
import type { Brought } from "../backend/src/host";
import { cut, cutAll, cutOutput, cutTo } from "./assistant";
import { attach } from "./files";
import type { OldChatHere, OldChatsAsk, OldChatsHere } from "../../../workers/dashboard/src/lib/old-chats.ts";
import { NotReached, type Found, type Line } from "./original";

/** One as Alto keeps it: each message with the one it follows. */
interface Old {
  id: string;
  title?: string;
  custom?: Record<string, unknown>;
  at: number;
  made?: Made;
  messages: { message: ThreadMessage; parentId: string | null }[];
}

/** How long a question of Alto's to the person may stand: before a delete, and in Safari and Firefox before Chat first reads one. */
const PERSON_MS = 24 * 3600_000;

/** Asks Alto: this message is Chat's own, not the SDK's. Nothing where no Alto answers, or one from before it. */
function ask<T>(what: OldChatsAsk, wait = 30_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const end = () => (clearTimeout(late), removeEventListener("message", hear));
    const hear = (e: MessageEvent) => {
      if (e.source !== window.parent || e.data?.type !== "alto:old-chats:reply" || e.data.id !== id) return;
      end();
      if (e.data.error) reject(new CloudError(e.data.error, e.data.message));
      else resolve(e.data as T);
    };
    const late = setTimeout(() => (end(), reject(new Error("Alto didn't answer."))), wait);
    addEventListener("message", hear);
    window.parent.postMessage({ type: "alto:old-chats", id, ...what }, "*");
  });
}

/** One in this browser, and when it was last added to here: an Alto from before Chat still open in a tab may go on with it. */
export type Here = OldChatHere;
/** Those in this browser. */
export const hereOld = async (): Promise<Here[]> => (window.parent === window ? [] : ((await ask<Partial<OldChatsHere>>({}, 10_000)).here ?? []));

/** An id as Chat's file takes one. */
export const idOf = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || crypto.randomUUID();

/** A picture or text file that went with a question. One that can't be kept leaves its name. */
async function attached(name: string, part: { type: string; image?: string; text?: string }): Promise<Attached | undefined> {
  if (part.type === "text" && part.text) return { name, type: "text", data: part.text };
  if (part.type !== "image" || !part.image?.startsWith("data:")) return undefined;
  try {
    return await attach(new File([await (await fetch(part.image)).blob()], name, { type: /^data:([^;,]+)/.exec(part.image)![1] }));
  } catch {
    return { name, type: "text", data: LOST };
  }
}

/** The conversation's messages as it stood last: an answer written again, or a question asked otherwise, leaves the older one out. */
function line({ messages }: Old): ThreadMessage[] {
  const by = new Map(messages.map((m) => [m.message.id, m]));
  const last: ThreadMessage[] = [];
  for (let m: Old["messages"][number] | undefined = messages[messages.length - 1]; m; m = m.parentId ? by.get(m.parentId) : undefined) {
    by.delete(m.message.id);
    last.unshift(m.message);
  }
  return last;
}

/** The longest text of one message that goes along. */
const MAX_WORDS = MAX_MESSAGE / 4;
const LOST = "[This picture is only in the original.]";

async function messageOf(m: ThreadMessage): Promise<Message | undefined> {
  const id = idOf(m.id);
  if (m.role === "user") {
    const text = m.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
    const files: Attached[] = [];
    for (const a of m.attachments ?? []) for (const p of a.content ?? []) files.push(...[await attached(a.name, p as { type: string })].filter((f) => !!f));
    // What doesn't fit in one message stays in the original, from its end. Its name stays here.
    for (let i = files.length - 1; i >= 0 && JSON.stringify(files).length + text.length > MAX_MESSAGE - 10_000; i--) files[i] = { name: files[i]!.name, type: "text", data: LOST };
    return text || files.length ? { id, from: "person", text: cutTo(text, MAX_WORDS), ...(files.length && { files }) } : undefined;
  }
  if (m.role !== "assistant") return undefined;
  const parts = m.content.flatMap((p): Part[] => {
    if (p.type === "text") return p.text ? [{ type: "text", text: cutTo(p.text, MAX_WORDS) }] : [];
    if (p.type !== "tool-call") return [];
    const input = cutAll((p.args ?? {}) as Record<string, unknown>);
    return [{ type: "step", name: p.toolName, input, ...(p.isError ? { error: cut(String(p.result)) } : p.result === undefined ? {} : { output: cutOutput(p.result) }) }];
  });
  return parts.length ? { id, from: "assistant", parts } : undefined;
}

/** One as this page shows it. */
export interface OldChat {
  id: string;
  title: string;
  at: number;
}
const UNTITLED = "A conversation";
/** What they are, the newest first: from the person's press, or without `waits` when they were read before in this page, which no question comes before. */
export const listOld = async (waits = true): Promise<OldChat[]> => (await ask<{ chats: (Omit<OldChat, "title"> & { title?: string })[] }>({ take: true }, waits ? PERSON_MS : undefined)).chats.map((c) => ({ ...c, title: c.title || UNTITLED }));
/**
 * Asks whether these may be deleted from this browser: Alto does, by its own list of them, and only what they say yes to can
 * be. "gone": none of them is here as it was any more, so they weren't asked. "reload": Alto's page is from before it asked.
 */
export async function mayDrop(chats: Here[]): Promise<"yes" | "no" | "gone" | "reload"> {
  const { may, here } = await ask<OldChatsHere>({ drop: chats }, PERSON_MS);
  if (may === undefined) return "reload";
  return may ? "yes" : chats.some((c) => here.some((h) => h.id === c.id && h.at === c.at)) ? "no" : "gone";
}
/** Deletes one of those from this browser, as it was when they said yes: one added to since stays. Whether it is gone, here or in another tab. */
export const dropOld = async ({ id, at }: Here): Promise<boolean> => !(await ask<OldChatsHere>({ drop: { id, at } })).here.some((c) => c.id === id);

/** `title`: as the list has it. */
async function chatOf(id: string, move?: true): Promise<{ head: Brought; title: string; messages: Message[]; lines: Line[] } | undefined> {
  const { chat } = await ask<{ chat?: Old }>({ take: id, ...(move && { move }) }, PERSON_MS);
  if (!chat) return undefined;
  const messages: Message[] = [];
  for (const m of line(chat)) messages.push(...[await messageOf(m)].filter((m) => !!m));
  const first = messages.find((m) => m.from === "person");
  return {
    head: { id: idOf(chat.id), title: chat.title || (first?.from === "person" && first.text) || "", at: chat.at, ...(chat.made && { made: chat.made }) },
    title: chat.title || UNTITLED,
    messages,
    lines: [{ message: "", value: { id: chat.id, title: chat.title, custom: chat.custom, at: chat.at } }, ...chat.messages.map((m) => ({ message: idOf(m.message.id), value: m }))],
  };
}
/** One as it is in this browser now, line by line, of when, and its title in the list. */
export const originalHere = async (id: string): Promise<{ at: number; title: string; lines: Line[] } | undefined> => {
  const old = await chatOf(id);
  return old && { at: old.head.at, title: old.title, lines: old.lines };
};
/** What was said in one, to read it here. */
export const readOld = async (id: string): Promise<Message[]> => (await chatOf(id))?.messages ?? [];

/** What is sent in one call. */
const BATCH = 700_000;

/** One that isn't in the account whole, and why. */
export type NotMoved = { id: string; title: string; why: unknown };

/** What a copy here was found to be, as it was `at` and with this `title`, against the account's original of `original`: as inAccount says, or "apart", with neither having all of the other. */
export type Compared = { at: number; title: string; original: number; found: Found | "apart" };

interface To {
  place: (chat: string, at: number, lines: Line[]) => Promise<{ at: number; send: boolean; found: Found }>;
  bring: (chat: Brought, messages: Message[], last: boolean) => Promise<{ had: boolean }>;
  keep: (chat: string, at: number, lines: Line[]) => Promise<{ at: number; sums: string[] }>;
  whole: (chat: string, at: number, sums: string[]) => Promise<void>;
  /** Hears what each was compared to be. */
  compared: (id: string, as: Compared) => void;
}

/**
 * Moves these; `tell` hears how many were tried. Each is there twice then: as Chat goes on with it, and its original, which
 * the account has whole before `whole` says so. One that can't be moved doesn't keep the others back, but where nothing
 * gets through any more the rest isn't tried. Answers those that aren't there whole.
 */
export async function moveOld(chats: Here[], to: To, tell: (done: number) => void): Promise<NotMoved[]> {
  const not: NotMoved[] = [];
  for (const [i, { id }] of chats.entries()) {
    let old: Awaited<ReturnType<typeof chatOf>>;
    try {
      old = await chatOf(id, true);
      // Deleted meanwhile.
      if (!old) continue;
      const { original, found } = await moveOne(old, to);
      to.compared(id, { at: old.head.at, title: old.title, original, found });
      if (found === "title") throw new CloudError("title", "Your account has every message of it. Only its title, or the app it is about, is different there.");
    } catch (why) {
      not.push({ id, title: old?.head.title ?? "", why });
      if (old && why instanceof CloudError && why.code === "differs" && typeof why.details.at === "number") to.compared(id, { at: old.head.at, title: old.title, original: why.details.at, found: "apart" });
      if (unreached(why)) return [...not, ...chats.slice(i + 1).map(({ id }) => ({ id, title: "", why }))];
    } finally {
      tell(i + 1);
    }
  }
  return not;
}

/** Whether nothing gets through to the account: a request never got there, or a command was lost with its connection. */
const unreached = (e: unknown) => e instanceof NotReached || (e instanceof StatewireSendError && ["lost", "aborted", "expired"].includes(e.failure.fate));

/** Of when the account's original is then, and what it has of this one. */
async function moveOne({ head, messages, lines }: NonNullable<Awaited<ReturnType<typeof chatOf>>>, to: To): Promise<{ original: number; found: Found }> {
  const place = await to.place(head.id, head.at, lines);
  if (!place.send) return { original: place.at, found: place.found };
  let some: Message[] = [];
  let size = 0;
  for (const m of messages) {
    const n = JSON.stringify(m).length;
    if (some.length && size + n > BATCH) {
      await to.bring(head, some, false);
      [some, size] = [[], 0];
    }
    some.push(m);
    size += n;
  }
  await to.bring(head, some, true);
  const { at, sums } = await to.keep(head.id, place.at, lines);
  await to.whole(head.id, at, sums);
  return { original: at, found: "all" };
}

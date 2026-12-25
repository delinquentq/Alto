// A conversation's original from Alto's earlier chat, message by message, as the account keeps it (../backend/src/originals.ts):
// how a message is written down so that nothing of it is lost, sent, and read again.
import { CloudError, type LiveWorker } from "@alto-os/sdk";
import type { ThreadMessage } from "@assistant-ui/react";
import { DIFFERS } from "../backend/src/chat";
import { PART } from "../backend/src/originals";

/** One line: the conversation itself (its message is ""), or one of its messages. */
export interface Line {
  message: string;
  value: unknown;
}

const base64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^[^,]*,/, ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(v));

/** What the browser's database can hold and JSON can't, as an object with one key that says what it is. */
async function tag(v: unknown): Promise<unknown> {
  if (v instanceof Date) return { $date: v.getTime() };
  if (v instanceof Blob) return { $blob: { type: v.type, data: await base64(v), ...(v instanceof File && { name: v.name, at: v.lastModified }) } };
  if (v === undefined) return { $undefined: true };
  if (typeof v === "number" && !Number.isFinite(v)) return { $number: String(v) };
  if (Array.isArray(v)) return Promise.all(v.map(tag));
  if (plain(v)) return Object.fromEntries(await Promise.all(Object.entries(v).map(async ([k, x]) => [k.startsWith("$") ? `$${k}` : k, await tag(x)])));
  if (v !== null && typeof v === "object") throw new Error(`Chat can't keep a ${Object.prototype.toString.call(v).slice(8, -1)}.`);
  return v;
}
function untag(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(untag);
  if (!plain(v)) return v;
  if ("$date" in v) return new Date(v.$date as number);
  if ("$undefined" in v) return undefined;
  if ("$number" in v) return Number(v.$number);
  if ("$blob" in v) {
    const { type, data, name, at } = v.$blob as { type: string; data: string; name?: string; at?: number };
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    return name === undefined ? new Blob([bytes], { type }) : new File([bytes], name, { type, lastModified: at });
  }
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k.startsWith("$$") ? k.slice(1) : k, untag(x)]));
}
/** Whether two are the same, to the last byte of a file in them. */
async function same(a: unknown, b: unknown): Promise<boolean> {
  if (Object.is(a, b)) return true;
  if (a instanceof Date && b instanceof Date) return Object.is(a.getTime(), b.getTime());
  if (a instanceof Blob && b instanceof Blob) {
    if (a.type !== b.type || a.size !== b.size || (a instanceof File ? a.name : undefined) !== (b instanceof File ? b.name : undefined)) return false;
    const [x, y] = [new Uint8Array(await a.arrayBuffer()), new Uint8Array(await b.arrayBuffer())];
    return x.every((v, i) => v === y[i]);
  }
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && (await all(a.map((v, i) => () => same(v, b[i]))));
  if (!plain(a) || !plain(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && (await all(keys.map((k) => () => (Object.hasOwn(b, k) ? same(a[k], b[k]) : Promise.resolve(false)))));
}
async function all(checks: (() => Promise<boolean>)[]): Promise<boolean> {
  for (const check of checks) if (!(await check())) return false;
  return true;
}

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
/** A line's bytes: read again they are the same, or it can't be kept. */
async function written(value: unknown): Promise<Uint8Array<ArrayBuffer>> {
  const text = JSON.stringify(await tag(value));
  if (!(await same(untag(JSON.parse(text)), value))) throw new Error("Something in this conversation can't be written down as it is.");
  return new TextEncoder().encode(text);
}

/** A request never got to the account: offline, signed out. So no other gets there now either, whatever it is about. */
export class NotReached extends CloudError {}
/** The account's answer. Without one, why: the SDK's own words where it has some. */
const reach = (worker: LiveWorker, path: string, init?: RequestInit) =>
  worker.fetch(path, init).catch((e: unknown): never => {
    throw e instanceof CloudError ? new NotReached(e.code, e.message, e.status) : new NotReached("no-answer", "Your account didn't answer.");
  });

/** How often a part is sent again when it doesn't get through. */
const TRIES = 4;
async function put(worker: LiveWorker, path: string, body: Uint8Array<ArrayBuffer>): Promise<{ size: number; whole: boolean }> {
  for (let tried = 1; ; tried++) {
    const res = await reach(worker, path, { method: "PUT", body }).catch((e: unknown) => e as Error);
    if (res instanceof Response && res.ok) return res.json();
    const said = res instanceof Response ? ((await res.json().catch(() => null)) as { error?: string; message?: string } | null) : null;
    const again = !(res instanceof Response) || res.status >= 500 ? said?.error !== "full" && said?.error !== "no-blobs" : said?.error === "cut-short";
    if (!again || tried === TRIES) throw res instanceof Response ? new CloudError(said?.error ?? "error", said?.message ?? `The account answered ${res.status}.`, res.status) : res;
    await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** tried));
  }
}

/** Sends one line, in parts: it is there whole then. */
async function putLine(worker: LiveWorker, path: string, bytes: Uint8Array<ArrayBuffer>): Promise<void> {
  for (let part = 0; part * PART < bytes.length; part++) {
    const got = await put(worker, `${path}&part=${part}`, bytes.slice(part * PART, (part + 1) * PART));
    if (got.whole) return;
    // Parts of an earlier try are there already.
    part = Math.max(part, Math.floor(got.size / PART) - 1);
  }
  throw new CloudError("missing", "A message didn't arrive whole.");
}

/**
 * What the account's original has of the lines here: every message as it is here, and either nothing else ("all"), more
 * messages too ("more"), or another title or draft ("title"); or not every message ("missing").
 */
export type Found = "all" | "more" | "title" | "missing";

/**
 * Is everything here in the account? What a delete asks. `stored`: by what is stored now, worked out anew, not by what was
 * noted when it moved. `at`: of when the account's is, -1 for none. Throws when it doesn't answer.
 */
export async function inAccount(worker: LiveWorker, chat: string, lines: Line[], stored: boolean): Promise<{ at: number; found: Found }> {
  const { at, lines: there } = await listed(worker, stored ? `${chat}?check` : chat);
  const [head, ...messages] = lines;
  const sums = new Map(there.slice(1).map((l) => [l.message, l.sum]));
  if (!head || !there.length) return { at, found: "missing" };
  for (const { message, value } of messages) if (sums.get(message) !== (await sumOf(value))) return { at, found: "missing" };
  // The first line also says when the conversation was last added to, which nobody loses.
  if (there[0]!.sum !== (await sumOf(head.value))) {
    const named = (value: unknown) => ({ title: (value as Named).title, custom: (value as Named).custom });
    if (!(await same(named(untag(await (await get(worker, `/old/${chat}/0`)).json())), named(head.value)))) return { at, found: "title" };
  }
  return { at, found: sums.size > messages.length ? "more" : "all" };
}
type Named = { title?: unknown; custom?: unknown };

/** May what is here take the place of the account's? What a move asks. Only with every message that one has, each as it was noted there: another browser's copy may be older, or have gone on otherwise. */
async function mayReplace(there: Listed["lines"], lines: Line[]): Promise<boolean> {
  const here = new Map(lines.map((l) => [l.message, l.value]));
  for (const { message, sum } of there.slice(1)) if (!here.has(message) || (await sumOf(here.get(message))) !== sum) return false;
  return true;
}

/**
 * Where these lines go, which this browser has of `at`: nothing is sent yet. Not `send`: the account's original of `at`
 * has all of them already. Else they are sent as of `at`, which is later than this browser's where the account has an
 * original of that time or a later one.
 *
 * `refused`: a delete here was, as what the account has stored isn't these lines. Then what it noted at the move isn't
 * believed: where that is right and what is stored isn't, a picture there is damaged or gone, and all of it is sent again.
 */
export async function placeFor(worker: LiveWorker, chat: string, at: number, lines: Line[], refused: boolean): Promise<{ at: number; send: boolean; found: Found }> {
  const had = await inAccount(worker, chat, lines, refused);
  if (had.at < 0) return { at, send: true, found: "missing" };
  if (had.found === "all" || had.found === "more") return { ...had, send: false };
  if (await mayReplace((await listed(worker, chat)).lines, lines)) return { at: Math.max(at, had.at + 1), send: true, found: had.found };
  if (had.found === "title") return { ...had, send: false };
  throw new CloudError("differs", DIFFERS, 0, { at: had.at });
}

/** Sends the lines, and answers their sums and of when they are: the account has each whole then, as it worked out itself. */
export async function keepOriginal(worker: LiveWorker, chat: string, at: number, lines: Line[]): Promise<{ at: number; sums: string[] }> {
  for (;; at++) {
    try {
      return { at, sums: await keepLines(worker, chat, at, lines) };
    } catch (e) {
      // One of that time was on its way already, and was cut off.
      if (!(e instanceof CloudError && e.code === "other")) throw e;
    }
  }
}

async function keepLines(worker: LiveWorker, chat: string, at: number, lines: Line[]): Promise<string[]> {
  const there = new Map((await listed(worker, `${chat}?at=${at}`)).lines.map((l) => [l.n, l.sum]));
  const sums: string[] = [];
  for (const [n, { message, value }] of lines.entries()) {
    const bytes = await written(value);
    const sum = hex(await crypto.subtle.digest("SHA-256", bytes));
    sums.push(sum);
    if (there.get(n) === sum) continue;
    const path = `/old/${chat}/${n}?${new URLSearchParams({ at: String(at), message, size: String(bytes.length), sum })}`;
    for (let tried = 1; ; tried++) {
      try {
        await putLine(worker, path, bytes);
        break;
      } catch (e) {
        // It arrived otherwise than it was sent, and the account threw it away: from its start again.
        if (!(e instanceof CloudError && (e.code === "changed" || e.code === "missing")) || tried === TRIES) throw e;
      }
    }
  }
  return sums;
}

const sumOf = async (value: unknown) => hex(await crypto.subtle.digest("SHA-256", await written(value)));

async function get(worker: LiveWorker, path: string): Promise<Response> {
  const res = await reach(worker, path);
  if (res.ok) return res;
  const said = (await res.json().catch(() => null)) as { error?: string; message?: string } | null;
  throw new CloudError(said?.error ?? "error", said?.message ?? `The account answered ${res.status}.`, res.status);
}
/** What the account has of one: of when, -1 for none, and its lines. */
type Listed = { at: number; lines: { n: number; message: string; size: number; sum: string }[] };
const listed = async (worker: LiveWorker, chat: string) => (await get(worker, `/old/${chat}`)).json() as Promise<Listed>;

/** The messages the original of a conversation has. */
export const originalHas = async (worker: LiveWorker, chat: string): Promise<ReadonlySet<string>> => new Set((await listed(worker, chat)).lines.slice(1).map((l) => l.message));
/** One message as it was. */
export const originalOf = async (worker: LiveWorker, chat: string, message: string): Promise<ThreadMessage> => (untag(await (await get(worker, `/old/${chat}/m/${message}`)).json()) as { message: ThreadMessage }).message;

/** All of it in one file, a line of JSON for the conversation and for each of its messages. */
export async function originalFile(worker: LiveWorker, chat: string): Promise<Blob> {
  const pieces: BlobPart[] = [];
  for (const { n } of (await listed(worker, chat)).lines) pieces.push(await (await get(worker, `/old/${chat}/${n}`)).blob(), "\n");
  return new Blob(pieces, { type: "application/x-ndjson" });
}

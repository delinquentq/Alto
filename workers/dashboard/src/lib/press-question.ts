// What Alto asks where a press decides something and it can't tell that the person's was in the app (first-open.ts
// framePresses: Safari and Firefox don't say), instead of going by a guess; and before Chat deletes old conversations,
// whatever was pressed (old-chats.ts). Its own dialog, in its own words: of the app, its name alone shows.
import { type InstalledApp } from "./apps";
import { authorLine } from "./publisher";
import { promptQueue } from "./prompt-queue";
import { shownName } from "./shown-name";

export interface PressPrompt {
  id: number;
  /** The app, as Alto shows it, and who made it. */
  name: string;
  icon?: string;
  appKey: string;
  by: string;
  /** `list`: what it is about, by names Alto itself has for them. */
  ask: { heading: string; text: string; list?: string[]; yes: string };
  answer: (yes: boolean) => void;
}

const prompts = promptQueue<PressPrompt>();
export const currentPressPrompt = prompts.current;
export const onPressPrompts = prompts.on;
/** The dialog's answer; dismissed is a no. */
export const answerPressPrompt = prompts.answer;

/** Asks about `app`, by the name Alto shows it by; whether they said yes. */
async function askAbout(app: InstalledApp, ask: (name: string) => PressPrompt["ask"]): Promise<boolean> {
  const name = shownName(app.name, app.bundleId);
  const [yes] = await prompts.ask({ name, icon: app.icon, appKey: app.key, by: authorLine(app), ask: ask(name) });
  return yes;
}

/** "Start Snake?", for an app a link or another app opened. */
export const askStart = (app: InstalledApp): Promise<boolean> =>
  askAbout(app, (name) => {
    const by = app.brought?.by;
    const opened = by ? `${shownName(by.name, by.did)} opened it.` : "You opened it from a link.";
    return { heading: `Start ${name}?`, text: `${opened} After you start it, it can connect to its server and ask you for access to things.`, yes: "Start" };
  });

/** Whether Chat may read the old conversations. */
export const askReadChats = (chat: InstalledApp): Promise<boolean> =>
  askAbout(chat, (name) => ({ heading: `Let ${name} read your earlier conversations?`, text: `They are in this browser. ${name} shows them to you and can move them to your account.`, yes: "Let it read them" }));

const TITLES = 3;
/** Whether these may be deleted, by the titles of all of them. */
export const askDropChats = (chat: InstalledApp, titles: readonly string[]): Promise<boolean> =>
  askAbout(chat, (name) => ({
    heading: `Delete ${titles.length === 1 ? "this conversation" : `${titles.length} conversations`}?`,
    text: `${name} asks to delete ${titles.length === 1 ? "it from this browser. It" : "these from this browser. They"} can't be brought back.`,
    list: titles.length > TITLES + 1 ? [...titles.slice(0, TITLES), `and ${titles.length - TITLES} more`] : [...titles],
    yes: "Delete",
  }));

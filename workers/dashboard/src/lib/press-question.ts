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
  /** `list`: what it is about, by names of Alto's own knowing. */
  ask: { heading: string; text: string; list?: string[]; yes: string };
  answer: (yes: boolean) => void;
}

const prompts = promptQueue<PressPrompt>();
export const currentPressPrompt = prompts.current;
export const onPressPrompts = prompts.on;
/** The dialog's answer; dismissed is a no. */
export const answerPressPrompt = prompts.answer;

/** What it asks, given the app's name as Alto shows it. */
type Question = (name: string) => PressPrompt["ask"];

export const START: Question = (name) => ({ heading: `Start ${name}?`, text: "You opened it from a link. After you start it, it can connect to its server and ask you for access to things.", yes: "Start" });
export const READ_CHATS: Question = (name) => ({ heading: `Let ${name} read your earlier conversations?`, text: `They are in this browser. ${name} shows them to you and can move them to your account.`, yes: "Let it read them" });
/** `titles`: of all it would delete. */
export const dropChats = (titles: readonly string[]): Question => (name) => ({
  heading: `Delete ${titles.length === 1 ? "this conversation" : `${titles.length} conversations`}?`,
  text: `${name} asks to delete ${titles.length === 1 ? "it from this browser. It" : "these from this browser. They"} can't be brought back.`,
  list: titles.length > SHOWN + 1 ? [...titles.slice(0, SHOWN), `and ${titles.length - SHOWN} more`] : [...titles],
  yes: "Delete",
});
const SHOWN = 3;

/** Asks the person about `app`; whether they said yes. */
export async function askPress(app: InstalledApp, question: Question): Promise<boolean> {
  const name = shownName(app.name, app.bundleId);
  const [yes] = await prompts.ask({ name, icon: app.icon, appKey: app.key, by: authorLine(app), ask: question(name) });
  return yes;
}

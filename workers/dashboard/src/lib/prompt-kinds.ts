// Alto's own questions, one list for the two places that read them: Layout mounts the prompt layer while any is
// waiting, and PermissionPrompts shows one dialog at a time, the first kind here with a question. A new kind is added
// here only (each keeps its queue in its own module: prompt-queue.ts).
import { currentLimitNotice, currentPrompt, currentSetupNotice, onPrompts } from "./permissions";
import { currentOwnerPrompt, onOwnerPrompts } from "./owner-prompts";
import { currentDeletePrompt, onDeletePrompts } from "./delete-question";
import { currentHomePrompt, onHomePrompts } from "./home-question";
import { currentAddPrompt, onAddPrompts } from "./add-question";
import { currentUrlInstallPrompt, onUrlInstallPrompts } from "./install-question";
import { currentConnectionPrompt, onConnectionPrompts } from "./connections-account";
import { currentLeavePrompt, onLeavePrompts } from "./dbcr";
import { currentConnectPrompt, onConnectPrompts } from "./dbat";
import { currentNetworkPrompt, onNetworkPrompts } from "./network-question";
import { currentPressPrompt, onPressPrompts } from "./press-question";
import { currentAgentAttachPrompt, currentAgentStartPrompt, onAgentAttachPrompts, onAgentStartPrompts } from "./agent-start";

/** In the order they show. */
export const PROMPT_KINDS = [
  { kind: "permission", current: currentPrompt, on: onPrompts },
  { kind: "setup", current: currentSetupNotice, on: onPrompts },
  { kind: "owner", current: currentOwnerPrompt, on: onOwnerPrompts },
  { kind: "delete", current: currentDeletePrompt, on: onDeletePrompts },
  { kind: "home", current: currentHomePrompt, on: onHomePrompts },
  { kind: "press", current: currentPressPrompt, on: onPressPrompts },
  { kind: "add", current: currentAddPrompt, on: onAddPrompts },
  { kind: "url-install", current: currentUrlInstallPrompt, on: onUrlInstallPrompts },
  { kind: "connection", current: currentConnectionPrompt, on: onConnectionPrompts },
  { kind: "leave", current: currentLeavePrompt, on: onLeavePrompts },
  { kind: "connect-host", current: currentConnectPrompt, on: onConnectPrompts },
  { kind: "network", current: currentNetworkPrompt, on: onNetworkPrompts },
  { kind: "agent-start", current: currentAgentStartPrompt, on: onAgentStartPrompts },
  { kind: "agent-attach", current: currentAgentAttachPrompt, on: onAgentAttachPrompts },
] as const;

export type PromptKind = (typeof PROMPT_KINDS)[number]["kind"];

/** The question on screen now: the first kind's, or none. */
export function shownPrompt(): { kind: PromptKind; value: object } | undefined {
  for (const k of PROMPT_KINDS) {
    const value = k.current();
    if (value) return { kind: k.kind, value };
  }
  return undefined;
}

/** The shown question itself (a stable object while it shows): for useSyncExternalStore. */
export const shownValue = (): object | undefined => shownPrompt()?.value;

/** Whether the prompt layer has anything to show: a question, or the AI spend limit's notice bar. */
export const anyPrompt = (): boolean => Boolean(shownPrompt() || currentLimitNotice());

/** Calls `fn` when any kind's queue changes; returns its removal. */
export function onAnyPrompt(fn: () => void): () => void {
  const offs = [...new Set(PROMPT_KINDS.map((k) => k.on))].map((on) => on(fn));
  return () => offs.forEach((off) => off());
}

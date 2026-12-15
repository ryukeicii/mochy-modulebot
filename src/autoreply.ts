// auto replies: mods and devs pick a trigger and up to ten things to say back, and the gateway answers matching messages anywhere in the server

import type { Interaction, InteractionOption, Outcome } from "./commands.ts";
import { botWrite } from "./discord.ts";
import type { Env } from "./env.ts";
import { isStaff } from "./permissions.ts";
import { getJson, putJson } from "./store.ts";

const Key = "autoreplies";
const MaxRules = 50;
export const MaxReplies = 10;
// just long enough that a burst of the same word gets one reply instead of running into discord's rate limit
const CooldownMs = 3_000;
// a reload now and then catches a change the bot missed, at one d1 read every ten minutes at most
const ReloadMs = 10 * 60 * 1000;

// exact answers only a message that's just the trigger, anywhere answers it inside any message
export type Match = "exact" | "anywhere";

export interface AutoReply {
  trigger: string;
  // with more than one, each answer picks one at random
  replies: string[];
  match: Match;
  by: string;
}

interface Matcher {
  rule: AutoReply;
  pattern: RegExp;
}

// rules saved before random replies kept a single reply
export async function loadAutoReplies(env: Env): Promise<AutoReply[]> {
  const saved = (await getJson<Array<AutoReply & { reply?: string }>>(env, Key)) ?? [];
  return saved.map(({ reply, ...rule }) => ({ ...rule, replies: rule.replies ?? (reply ? [reply] : []) }));
}

// longest triggers first, so "how do i install" wins over "install" when a message has both
export function compileAutoReplies(rules: AutoReply[]): Matcher[] {
  return [...rules].sort((a, b) => b.trigger.length - a.trigger.length).map((rule) => ({ rule, pattern: patternOf(rule) }));
}

export function findAutoReply(matchers: Matcher[], text: string): AutoReply | null {
  return matchers.find((m) => m.pattern.test(text))?.rule ?? null;
}

// whole words only, so "hi" answers "hi there" but not "this", and any run of spaces counts as one
function patternOf(rule: AutoReply): RegExp {
  const body = rule.trigger.split(" ").map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  if (rule.match === "exact") return new RegExp(`^\\s*${body}\\s*$`, "iu");
  return new RegExp(`(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])`, "iu");
}

// what the gateway keeps in memory, so normal chat costs no d1 read
export class AutoReplier {
  private matchers: Matcher[] | null = null;
  private loadedAt = 0;
  private lastSent = new Map<string, number>();
  private env: Env;

  constructor(env: Env) {
    this.env = env;
  }

  // the slash command pokes this after a change, so the next message reads the new list
  forget(): void {
    this.matchers = null;
  }

  async answer(message: { id: string; channel_id: string; content: string }): Promise<void> {
    if (!message.content) return;
    const rule = findAutoReply(await this.rules(), message.content);
    if (!rule) return;
    const key = `${message.channel_id}:${rule.trigger}`;
    const now = Date.now();
    if (now - (this.lastSent.get(key) ?? 0) < CooldownMs) return;
    this.rememberSent(key, now);
    await botWrite(this.env, "POST", `/channels/${message.channel_id}/messages`, {
      content: rule.replies[Math.floor(Math.random() * rule.replies.length)],
      allowed_mentions: { parse: [] },
      message_reference: { message_id: message.id, fail_if_not_exists: false },
    });
  }

  private async rules(): Promise<Matcher[]> {
    if (this.matchers && Date.now() - this.loadedAt < ReloadMs) return this.matchers;
    try {
      this.matchers = compileAutoReplies(await loadAutoReplies(this.env));
      this.loadedAt = Date.now();
    } catch (e) {
      console.log(`couldn't load auto replies: ${(e as Error).message}`);
    }
    return this.matchers ?? [];
  }

  // only cooldowns still running are worth keeping once the map gets big
  private rememberSent(key: string, now: number): void {
    if (this.lastSent.size >= 200) {
      for (const [old, at] of this.lastSent) if (now - at >= CooldownMs) this.lastSent.delete(old);
    }
    this.lastSent.set(key, now);
  }
}

// /autoreply add, remove and list, for the mods, the devs and the server's admins
export async function autoReplyCommand(event: Interaction, env: Env): Promise<Outcome> {
  if (!isStaff(event.member, env.CHART_ROLES)) return { text: "Only mods, devs and the server's admins can change auto replies." };
  const sub = event.data?.options?.[0];
  const value = (name: string) => String(sub?.options?.find((o) => o.name === name)?.value ?? "");
  if (sub?.name === "add") {
    const replies = ["reply", ...Array.from({ length: MaxReplies - 1 }, (_, i) => `reply${i + 2}`)].map(value);
    return add(env, value("trigger"), replies, value("type") === "exact" ? "exact" : "anywhere", event.member?.user.id ?? "");
  }
  if (sub?.name === "remove") return remove(env, value("trigger"));
  return list(env);
}

// the triggers that fit what's typed so far in /autoreply remove
export async function autoReplyChoices(event: Interaction, env: Env): Promise<Array<{ name: string; value: string }>> {
  const typed = focusedOf(event.data?.options ?? [])?.toLowerCase() ?? "";
  const rules = await loadAutoReplies(env);
  return rules
    .filter((r) => r.trigger.toLowerCase().includes(typed))
    .slice(0, 25)
    .map((r) => ({ name: r.trigger, value: r.trigger }));
}

export function focusedOf(options: InteractionOption[]): string | null {
  for (const o of options) {
    if (o.focused) return String(o.value ?? "");
    const inner = focusedOf(o.options ?? []);
    if (inner !== null) return inner;
  }
  return null;
}

async function add(env: Env, triggerInput: string, replyInputs: string[], match: Match, by: string): Promise<Outcome> {
  const trigger = triggerInput.trim().replace(/\s+/g, " ");
  // slash command boxes can't hold a new line, so \n stands in for one
  const replies = replyInputs.map((reply) => reply.replace(/\\n/g, "\n").trim()).filter(Boolean);
  if (!trigger) return { text: "Give me a word or phrase to answer." };
  if (!replies.length) return { text: "Give me something to say back." };
  const rules = await loadAutoReplies(env);
  const old = rules.findIndex((r) => sameTrigger(r.trigger, trigger));
  if (old < 0 && rules.length >= MaxRules) return { text: `There are already ${MaxRules} auto replies. Remove one first.` };
  const rule: AutoReply = { trigger, replies, match, by };
  await save(env, old < 0 ? [...rules, rule] : rules.map((r, i) => (i === old ? rule : r)));
  const when = match === "exact" ? `someone sends just **${trigger}**` : `someone says **${trigger}** anywhere in a message`;
  const pick = replies.length > 1 ? ` with one of ${replies.length} replies, picked at random` : "";
  return { text: old < 0 ? `Done. When ${when}, I'll answer${pick}.` : `Changed. When ${when}, I'll answer${pick || " with the new reply"}.` };
}

async function remove(env: Env, triggerInput: string): Promise<Outcome> {
  const trigger = triggerInput.trim().replace(/\s+/g, " ");
  const rules = await loadAutoReplies(env);
  const gone = rules.find((r) => sameTrigger(r.trigger, trigger));
  if (!gone) return { text: `There's no auto reply for **${trigger}**.` };
  await save(env, rules.filter((r) => r !== gone));
  return { text: `Removed the auto reply for **${gone.trigger}**.` };
}

// one line each, cut short so the whole list fits in one discord message
async function list(env: Env): Promise<Outcome> {
  const rules = await loadAutoReplies(env);
  if (!rules.length) return { text: "No auto replies yet. Add one with /autoreply add." };
  const lines: string[] = [];
  let length = 0;
  for (const [i, rule] of rules.entries()) {
    const preview = rule.replies[0].replace(/\s+/g, " ");
    const more = rule.replies.length > 1 ? ` (+${rule.replies.length - 1} more, random)` : "";
    const line = `**${rule.trigger}** (${rule.match}): ${preview.length > 60 ? preview.slice(0, 60) + "..." : preview}${more}`;
    if (length + line.length > 1800) {
      lines.push(`...and ${rules.length - i} more.`);
      break;
    }
    lines.push(line);
    length += line.length + 1;
  }
  return { text: lines.join("\n") };
}

function sameTrigger(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

// saves the list and tells the bot, which otherwise keeps answering with the old one for up to ten minutes
async function save(env: Env, rules: AutoReply[]): Promise<void> {
  await putJson(env, Key, rules);
  await env.PRESENCE.get(env.PRESENCE.idFromName("bot"))
    .fetch("https://presence/autoreplies")
    .catch((e) => console.log(`couldn't tell the bot about new auto replies: ${(e as Error).message}`));
}

// the mod tools: /ban, /mute and /warn with its steps, each with a dm to whoever got it, a card in the ban log and one in the channel; staff only, and only they see what went wrong

import type { Interaction, Outcome } from "./commands.ts";
import { bot, botWrite, DiscordError } from "./discord.ts";
import { Day, describeSpan, Forever, Hour, inWords, Minute, ordinal, parseDuration, Week, type Span } from "./duration.ts";
import { modRolesOf, type Env } from "./env.ts";
import { card, dm, field, Looks, modLog, unsendDm, type Field } from "./modlog.ts";
import { Administrator, isStaff } from "./permissions.ts";
import { deleteKey, getJson, listJsonByPrefix, putJson } from "./store.ts";

// discord won't time anyone out for longer than this
const MaxMute = 28 * Day;
// a cron run shares its 50 discord calls with the feed, so a pile of ended bans goes out a few at a time
const MaxLiftsPerRun = 8;
export const NotStaff = "Only the mods and the server's admins can do that.";
const BadDuration = "I couldn't read that duration. Try something like 30m, 2h, 3d, 1w or forever.";
const JuniorCantBan = "Junior mods can't ban by hand. Use /warn, the third warning bans for 2 weeks.";
const PendingWarnTtlSeconds = 5 * 60;
const ActionRow = 1;
const Button = 2;
const Primary = 1;
const Secondary = 2;
const Danger = 4;

type Punishment = { kind: "mute"; ms: number } | { kind: "ban"; span: Span; deleteSeconds?: number };

// 1st mutes 30 min, 2nd mutes 3 days, 3rd bans 2 weeks, 4th mutes 3 hours, 5th+ bans for good
export const WarnSteps: Punishment[] = [
  { kind: "mute", ms: 30 * Minute },
  { kind: "mute", ms: 3 * Day },
  { kind: "ban", span: 2 * Week },
  { kind: "mute", ms: 3 * Hour },
  { kind: "ban", span: Forever },
];

interface PendingWarn {
  mod: Person;
  target: Target;
  reason: string;
  count: number;
  step: Punishment;
  via: "slash" | "prefix";
}

export type WarnComponentResult =
  | { kind: "ephemeral"; text: string; expired?: boolean; staff?: boolean }
  | { kind: "updated"; via: "slash" | "prefix"; text: string; embed?: unknown; note?: string; done?: boolean };

interface NoteParts {
  span: string;
  mod: string;
  reason: string;
}

// each dm picks one of these at random
const BanNotes: Array<(p: NoteParts) => string> = [
  (p) => `Oooopsieee, you got banned ${p.span} by ${p.mod} because ${p.reason}`,
  (p) => `Whoopsie daisy! ${p.mod} banned you ${p.span} because ${p.reason}`,
  (p) => `Uh oh, the ban hammer came down. ${p.mod} banned you ${p.span} because ${p.reason}`,
  (p) => `Oopsie, you got yeeted ${p.span} by ${p.mod} because ${p.reason}`,
  (p) => `Oh nooo, you got banned ${p.span} by ${p.mod} because ${p.reason}`,
];

const MuteNotes: Array<(p: NoteParts) => string> = [
  (p) => `Oooopsieee, you got muted ${p.span} by ${p.mod} because ${p.reason}`,
  (p) => `Shhh! ${p.mod} muted you ${p.span} because ${p.reason}`,
  (p) => `Whoopsie, you're in timeout ${p.span}. ${p.mod} muted you because ${p.reason}`,
  (p) => `Uh oh, ${p.mod} put you on mute ${p.span} because ${p.reason}`,
  (p) => `Zip it! You got muted ${p.span} by ${p.mod} because ${p.reason}`,
];

export interface Person {
  id: string;
  name: string;
  avatar?: string | null;
}

export interface Target extends Person {
  member: { roles: string[]; communication_disabled_until?: string | null } | null;
}

interface Involved {
  mod: Person;
  target: Target;
}

export interface Warning {
  reason: string;
  by: string;
  at: number;
}

// a temp ban the cron lifts once until has passed
export interface TempBan {
  until: number;
  span: number;
  name: string;
}

export async function banCommand(event: Interaction, env: Env): Promise<Outcome> {
  const refused = mayBan(event, env, JuniorCantBan);
  if (refused) return { text: refused };
  const who = await involved(event, env, { mustBeHere: false, checkRank: true });
  if (typeof who === "string") return { text: who };
  const span = parseDuration(text(event, "duration"));
  if (span === null) return { text: BadDuration };
  const reason = text(event, "reason");
  if (!who.target.member) {
    const already = await alreadyBannedForGood(env, who.target.id);
    if (already) return { text: `**${who.target.name}** is already banned for good.` };
  }
  const deleteSeconds = Number(event.data?.options?.find((o) => o.name === "deletemessage")?.value ?? 0);
  const note = pick(BanNotes)({ span: describeSpan(span), mod: who.mod.name, reason });
  const done = await punish(env, who, { kind: "ban", span, deleteSeconds }, reason, note);
  if (typeof done === "string") return { text: done };
  const news = `**${who.target.name}** was banned by moderator **${who.mod.name}** because ${reason}`;
  const length = field("Duration", span === Forever ? "Forever" : inWords(span));
  const wiped = deleteSeconds ? [field("Messages deleted", `Last ${inWords(deleteSeconds * 1000).replace(/^1 /, "")}`)] : [];
  const logged = await modLog(env, card(Looks.ban, news, [...people(who), length, ...wiped, dmField(who.target, done)], who.target));
  return { text: news, embed: card(Looks.ban, news, [length], who.target), done: true, note: aside(dmTrouble(who.target, done), logTrouble(logged)) };
}

export async function muteCommand(event: Interaction, env: Env): Promise<Outcome> {
  const who = await involved(event, env, { mustBeHere: true, checkRank: true });
  if (typeof who === "string") return { text: who };
  const span = parseDuration(text(event, "duration"));
  if (span === null) return { text: BadDuration };
  if (span === Forever || span > MaxMute) return { text: "A mute can last up to 28 days. For longer, use /ban." };
  const reason = text(event, "reason");
  const note = pick(MuteNotes)({ span: describeSpan(span), mod: who.mod.name, reason });
  const done = await punish(env, who, { kind: "mute", ms: span }, reason, note);
  if (typeof done === "string") return { text: done };
  const news = `**${who.target.name}** was muted ${describeSpan(span)} by moderator **${who.mod.name}** because ${reason}`;
  const length = field("Duration", inWords(span));
  const logged = await modLog(env, card(Looks.mute, news, [...people(who), length, dmField(who.target, done)], who.target));
  return { text: news, embed: card(Looks.mute, news, [length], who.target), done: true, note: aside(dmTrouble(who.target, done), logTrouble(logged)) };
}

// asks the mod to confirm whether to also mute/ban according to the warn cycle, warn only, or cancel (works for both slash and prefix)
export async function warnCommand(event: Interaction, env: Env): Promise<Outcome> {
  const who = await involved(event, env, { mustBeHere: true, checkRank: true });
  if (typeof who === "string") return { text: who };
  const reason = text(event, "reason");
  const warnings = (await getJson<Warning[]>(env, `warns:${who.target.id}`)) ?? [];
  const count = warnings.length + 1;
  const step = WarnSteps[Math.min(count, WarnSteps.length) - 1];
  const token = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  const via: PendingWarn["via"] = event.token ? "slash" : "prefix";
  const pending: PendingWarn = { mod: who.mod, target: who.target, reason, count, step, via };
  await putJson(env, `pending_warn:${token}`, pending, PendingWarnTtlSeconds);
  const prompt = `Warning **${who.target.name}** (${ordinal(count)} warning) for: ${reason}\nDo you also want to ${actionPhrase(step)} according to the warn cycle?`;
  return {
    text: prompt,
    components: [
      {
        type: ActionRow,
        components: [
          { type: Button, style: step.kind === "ban" ? Danger : Primary, label: punishButtonLabel(step), custom_id: `warn:punish:${token}` },
          { type: Button, style: Secondary, label: "Warn only", custom_id: `warn:only:${token}` },
          { type: Button, style: Secondary, label: "Cancel", custom_id: `warn:cancel:${token}` },
        ],
      },
    ],
  };
}

// handles clicks on the warn confirmation buttons (Warn & mute/ban, Warn only, Cancel)
export async function handleWarnComponent(event: Interaction, env: Env): Promise<WarnComponentResult> {
  const parts = (event.data?.custom_id ?? "").split(":");
  if (parts.length !== 3 || parts[0] !== "warn") return { kind: "ephemeral", text: "That button is no longer valid." };
  const [, action, token] = parts;
  if ((action !== "punish" && action !== "only" && action !== "cancel") || !/^[a-f0-9]+$/i.test(token)) {
    return { kind: "ephemeral", text: "That button is no longer valid." };
  }
  const pendingKey = `pending_warn:${token}`;
  const pending = await getJson<PendingWarn>(env, pendingKey);
  if (!pending) {
    return {
      kind: "ephemeral",
      text: "That warning confirmation expired or was already used.",
      expired: true,
      staff: isStaff(event.member, modRolesOf(env)),
    };
  }
  const clickerId = event.member?.user.id;
  if (!clickerId || clickerId !== pending.mod.id) {
    return { kind: "ephemeral", text: `Only **${pending.mod.name}** can confirm this warning.` };
  }
  await deleteKey(env, pendingKey);
  if (!isStaff(event.member, modRolesOf(env))) {
    return { kind: "updated", via: pending.via, text: NotStaff };
  }
  if (action === "cancel") {
    return { kind: "updated", via: pending.via, text: pending.via === "slash" ? "Warning cancelled." : "" };
  }
  return await applyWarn(env, pending, action === "punish");
}

// records the warning and optionally applies its warn-cycle mute or ban; the count is only kept once the step worked
async function applyWarn(env: Env, pending: PendingWarn, applyPunishment: boolean): Promise<WarnComponentResult> {
  const { mod, target, reason, step, via } = pending;
  const key = `warns:${target.id}`;
  const warnings = (await getJson<Warning[]>(env, key)) ?? [];
  const count = warnings.length + 1;
  if (applyPunishment) {
    const note = `You have been warned for the ${ordinal(count)} time! By ${mod.name}, with reason: ${reason}. You will be ${described(step)}.`;
    const done = await punish(env, { mod, target }, step, reason, note);
    if (typeof done === "string") return { kind: "updated", via, text: done };
    await putJson(env, key, [...warnings, { reason, by: mod.id, at: Date.now() }]);
    const what = step.kind === "ban" ? "banned" : "warned";
    const news = `**${target.name}** was ${what} by moderator **${mod.name}** because ${reason}. That's their ${ordinal(count)} warning, so they're ${described(step)}.`;
    const look = step.kind === "ban" ? Looks.ban : Looks.warn;
    const steps = [field("Warning", capitalized(ordinal(count))), field("So they're", described(step))];
    const logged = await modLog(env, card(look, news, [...people({ mod, target }), ...steps, dmField(target, done)], target));
    return { kind: "updated", via, text: news, embed: card(look, news, steps, target), done: true, note: aside(dmTrouble(target, done), logTrouble(logged)) };
  }
  const note = `You have been warned for the ${ordinal(count)} time! By ${mod.name}, with reason: ${reason}.`;
  const sent = target.member ? await dm(env, target.id, note) : null;
  const done = { dmSent: !!sent };
  await putJson(env, key, [...warnings, { reason, by: mod.id, at: Date.now() }]);
  const news = `**${target.name}** was warned by moderator **${mod.name}** because ${reason}. That's their ${ordinal(count)} warning (warn only).`;
  const steps = [field("Warning", capitalized(ordinal(count))), field("So they're", "warned only")];
  const logged = await modLog(env, card(Looks.warn, news, [...people({ mod, target }), ...steps, dmField(target, done)], target));
  return { kind: "updated", via, text: news, embed: card(Looks.warn, news, steps, target), done: true, note: aside(dmTrouble(target, done), logTrouble(logged)) };
}

export async function warningsCommand(event: Interaction, env: Env): Promise<Outcome> {
  if (!isStaff(event.member, modRolesOf(env))) return { text: NotStaff };
  const target = targetOf(event);
  const warnings = (await getJson<Warning[]>(env, `warns:${target.id}`)) ?? [];
  if (!warnings.length) return { text: `**${target.name}** has no warnings.` };
  const lines = warnings.map((w, i) => `${i + 1}. <t:${Math.floor(w.at / 1000)}:d> by <@${w.by}>: ${w.reason}`);
  return { text: [`**${target.name}** has ${warnings.length} warning${warnings.length === 1 ? "" : "s"}:`, ...lines].join("\n").slice(0, 1900) };
}

// the cron lifts temp bans whose time is up; one somebody already lifted by hand is just forgotten
export async function liftEndedBans(env: Env): Promise<void> {
  const bans = await listJsonByPrefix<TempBan>(env, "tempban:");
  const ended = [...bans].filter(([, ban]) => ban.until <= Date.now()).slice(0, MaxLiftsPerRun);
  for (const [id, ban] of ended) {
    try {
      await botWrite(env, "DELETE", `/guilds/${env.GUILD_ID}/bans/${id}`, undefined, "Their ban ran out");
    } catch (e) {
      if (!(e instanceof DiscordError && e.status === 404)) {
        console.log(`couldn't lift ${id}'s ban: ${(e as Error).message}`);
        continue;
      }
    }
    await deleteKey(env, `tempban:${id}`);
    await modLog(env, card(Looks.banEnded, `**${ban.name}**'s ban ran out after ${inWords(ban.span)}. They can come back in.`, [field("Member", `<@${id}>`)]));
  }
}

// dm first, since a banned person shares no server with the bot anymore; if discord then says no, the dm is taken back
async function punish(env: Env, who: Involved, what: Punishment, reason: string, note: string): Promise<{ dmSent: boolean } | string> {
  const { target, mod } = who;
  const sent = target.member ? await dm(env, target.id, note) : null;
  try {
    if (what.kind === "mute") {
      // a warning's short mute never cuts a longer one short
      const until = Math.max(Date.now() + what.ms, Date.parse(target.member?.communication_disabled_until ?? "") || 0);
      await botWrite(env, "PATCH", `/guilds/${env.GUILD_ID}/members/${target.id}`, { communication_disabled_until: new Date(until).toISOString() }, auditReason(mod, reason));
    } else {
      await botWrite(env, "PUT", `/guilds/${env.GUILD_ID}/bans/${target.id}`, { delete_message_seconds: what.deleteSeconds ?? 0 }, auditReason(mod, reason));
    }
  } catch (e) {
    if (sent) await unsendDm(env, sent);
    return what.kind === "mute" ? couldNot(e, "mute", target, "Timeout Members") : couldNot(e, "ban", target, "Ban Members");
  }
  if (what.kind === "ban") {
    if (what.span === Forever) await deleteKey(env, `tempban:${target.id}`);
    else await putJson(env, `tempban:${target.id}`, { until: Date.now() + what.span, span: what.span, name: target.name } satisfies TempBan);
  }
  return { dmSent: !!sent };
}

// banning and unbanning by hand is for the mods, devs and admins; junior mods only ban through /warn's steps
export function mayBan(event: Interaction, env: Env, juniorAnswer: string): string | null {
  if (isStaff(event.member, env.CHART_ROLES)) return null;
  return isStaff(event.member, modRolesOf(env)) ? juniorAnswer : NotStaff;
}

// who ran it and who it's for, or the reason it can't be done to them
export async function involved(event: Interaction, env: Env, rules: { mustBeHere: boolean; checkRank: boolean }): Promise<Involved | string> {
  if (!isStaff(event.member, modRolesOf(env))) return NotStaff;
  const target = targetOf(event);
  const mod = moderator(event);
  if (!target.id) return "Pick someone first.";
  if (rules.mustBeHere && !target.member) return `**${target.name}** isn't in the server.`;
  if (target.id === mod.id) return "You can't do that to yourself, silly.";
  if (target.id === env.CLIENT_ID) return "Nice try, but I'm not doing that to myself.";
  if (!rules.checkRank || !target.member) return { mod, target };
  return (await outranked(event, env, target)) ?? { mod, target };
}

// discord's own rule: nobody touches the owner or an admin, and a mod can't touch other staff or anyone whose top role is as high as theirs
async function outranked(event: Interaction, env: Env, target: Target): Promise<string | null> {
  const guild = await bot<{ owner_id: string; roles: Array<{ id: string; position: number; permissions: string }> }>(env, `/guilds/${env.GUILD_ID}`);
  const roles = new Map(guild.roles.map((role) => [role.id, role]));
  const theirRoles = target.member?.roles ?? [];
  const theirPerms = [env.GUILD_ID, ...theirRoles].reduce((all, id) => all | BigInt(roles.get(id)?.permissions ?? "0"), 0n);
  if (target.id === guild.owner_id) return "That's the server's owner. Absolutely not.";
  if ((theirPerms & Administrator) !== 0n) return `**${target.name}** is an admin, so I can't touch them.`;
  const runner = event.member!;
  if (runner.user.id === guild.owner_id || (BigInt(runner.permissions) & Administrator) !== 0n) return null;
  if (isStaff({ permissions: "0", roles: theirRoles }, modRolesOf(env))) return `**${target.name}** is staff too. Ask an admin.`;
  const top = (ids: string[]) => Math.max(0, ...ids.map((id) => roles.get(id)?.position ?? 0));
  if (top(theirRoles) >= top(runner.roles ?? [])) return `**${target.name}** has a role as high as yours.`;
  return null;
}

// a ban with no timer of ours is a ban for good, so a short ban never cuts it down
async function alreadyBannedForGood(env: Env, id: string): Promise<boolean> {
  const banned = await bot(env, `/guilds/${env.GUILD_ID}/bans/${id}`).then(() => true, () => false);
  return banned && !(await getJson<TempBan>(env, `tempban:${id}`));
}

export function targetOf(event: Interaction): Target {
  const id = String(event.data?.options?.find((o) => o.name === "user")?.value ?? "");
  const user = event.data?.resolved?.users?.[id];
  const member = event.data?.resolved?.members?.[id] ?? null;
  return { id, name: member?.nick || user?.global_name || user?.username || id, avatar: user?.avatar ?? null, member };
}

export function moderator(event: Interaction): Person {
  const member = event.member;
  return { id: member?.user.id ?? "", name: member?.nick || member?.user.global_name || member?.user.username || "a mod" };
}

export function text(event: Interaction, name: string): string {
  return String(event.data?.options?.find((o) => o.name === name)?.value ?? "").trim();
}

function described(what: Punishment): string {
  return what.kind === "mute" ? `muted ${describeSpan(what.ms)}` : `banned ${describeSpan(what.span)}`;
}

function actionPhrase(what: Punishment): string {
  return what.kind === "mute" ? `mute them ${describeSpan(what.ms)}` : `ban them ${describeSpan(what.span)}`;
}

function punishButtonLabel(what: Punishment): string {
  if (what.kind === "mute") return `Warn & mute (${shortSpan(what.ms)})`;
  return what.span === Forever ? "Warn & ban forever" : `Warn & ban (${shortSpan(what.span)})`;
}

function shortSpan(ms: number): string {
  if (ms % Week === 0) return `${ms / Week}w`;
  if (ms % Day === 0) return `${ms / Day}d`;
  if (ms % Hour === 0) return `${ms / Hour}h`;
  return `${Math.round(ms / Minute)}m`;
}

export function auditReason(mod: Person, reason: string): string {
  return `${mod.name}: ${reason}`;
}

// who it was and who did it, for the ban log's copy; mentions in a card never ping anyone
export function people(who: { target: Person; mod: Person }): Field[] {
  return [field("Member", `<@${who.target.id}>`), field("Moderator", `<@${who.mod.id}>`)];
}

function dmField(target: Target, done: { dmSent: boolean }): Field {
  return field("DM", !target.member ? "Not in the server" : done.dmSent ? "Sent" : "Closed");
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function dmTrouble(target: Target, done: { dmSent: boolean }): string {
  if (!target.member) return "They're not in the server, so I couldn't DM them.";
  return done.dmSent ? "" : "I couldn't DM them, their DMs are probably closed.";
}

export function logTrouble(logged: boolean): string {
  return logged ? "" : "I couldn't write it in the ban log.";
}

// what only the mod hears next to the public message, or nothing when it all went fine
export function aside(...notes: string[]): string | undefined {
  return notes.filter(Boolean).join(" ") || undefined;
}

export function couldNot(e: unknown, verb: string, target: Person, permission: string): string {
  console.log(`couldn't ${verb} ${target.id}: ${(e as Error).message}`);
  if (e instanceof DiscordError && e.status === 403) {
    return `Discord won't let me ${verb} **${target.name}**. I need the ${permission} permission, and my role has to sit above theirs.`;
  }
  return `Something went wrong trying to ${verb} **${target.name}**. Try again in a minute.`;
}

function pick<T>(list: T[]): T {
  return list[Math.floor(Math.random() * list.length)];
}

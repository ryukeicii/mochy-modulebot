// the mod tools: /ban, /unban, /mute, /unmute and /warn with its steps, each with a dm to whoever got it and a line in #mochy-ban-log; mods, devs and admins only, and only they see the answers

import type { Interaction, Outcome } from "./commands.ts";
import { bot, botWrite, DiscordError } from "./discord.ts";
import { Day, describeSpan, Forever, inWords, Minute, ordinal, parseDuration, type Span } from "./duration.ts";
import type { Env } from "./env.ts";
import { dm, modLog, unsendDm } from "./modlog.ts";
import { Administrator, isStaff } from "./permissions.ts";
import { deleteKey, getJson, listJsonByPrefix, putJson } from "./store.ts";

// discord won't time anyone out for longer than this
const MaxMute = 28 * Day;
// a cron run shares its 50 discord calls with the feed, so a pile of ended bans goes out a few at a time
const MaxLiftsPerRun = 8;
const NotStaff = "Only mods, devs and the server's admins can do that.";
const BadDuration = "I couldn't read that duration. Try something like 30m, 2h, 3d, 1w or forever.";

type Punishment = { kind: "mute"; ms: number } | { kind: "ban"; span: Span; deleteSeconds?: number };

// the first warning mutes for half an hour, the second bans for 3 days, and every one after that bans for good
const WarnSteps: Punishment[] = [
  { kind: "mute", ms: 30 * Minute },
  { kind: "ban", span: 3 * Day },
  { kind: "ban", span: Forever },
];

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

interface Person {
  id: string;
  name: string;
}

interface Target extends Person {
  member: { roles: string[]; communication_disabled_until?: string | null } | null;
}

interface Involved {
  mod: Person;
  target: Target;
}

interface Warning {
  reason: string;
  by: string;
  at: number;
}

// a temp ban the cron lifts once until has passed
interface TempBan {
  until: number;
  span: number;
  name: string;
}

export async function banCommand(event: Interaction, env: Env): Promise<Outcome> {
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
  const wiped = deleteSeconds ? `, and their messages from the last ${inWords(deleteSeconds * 1000).replace(/^1 /, "")} are gone` : "";
  const logged = await modLog(env, line("🔨", "Banned", who.target, `${describeSpan(span)}, by <@${who.mod.id}>${wiped}`, reason));
  return { text: `Banned **${who.target.name}** ${describeSpan(span)}.${dmNote(who.target, done)}${logNote(logged)}` };
}

export async function unbanCommand(event: Interaction, env: Env): Promise<Outcome> {
  const who = await involved(event, env, { mustBeHere: false, checkRank: false });
  if (typeof who === "string") return { text: who };
  const reason = text(event, "reason");
  try {
    await botWrite(env, "DELETE", `/guilds/${env.GUILD_ID}/bans/${who.target.id}`, undefined, auditReason(who.mod, reason || "unbanned"));
  } catch (e) {
    if (e instanceof DiscordError && e.status === 404) return { text: `**${who.target.name}** isn't banned.` };
    return { text: couldNot(e, "unban", who.target, "Ban Members") };
  }
  await deleteKey(env, `tempban:${who.target.id}`);
  const logged = await modLog(env, line("✅", "Unbanned", who.target, `by <@${who.mod.id}>`, reason));
  return { text: `Unbanned **${who.target.name}**.${logNote(logged)}` };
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
  const logged = await modLog(env, line("🔇", "Muted", who.target, `${describeSpan(span)}, by <@${who.mod.id}>`, reason));
  return { text: `Muted **${who.target.name}** ${describeSpan(span)}.${dmNote(who.target, done)}${logNote(logged)}` };
}

export async function unmuteCommand(event: Interaction, env: Env): Promise<Outcome> {
  const who = await involved(event, env, { mustBeHere: true, checkRank: false });
  if (typeof who === "string") return { text: who };
  if (!(Date.parse(who.target.member?.communication_disabled_until ?? "") > Date.now())) return { text: `**${who.target.name}** isn't muted.` };
  const reason = text(event, "reason");
  try {
    await botWrite(env, "PATCH", `/guilds/${env.GUILD_ID}/members/${who.target.id}`, { communication_disabled_until: null }, auditReason(who.mod, reason || "unmuted"));
  } catch (e) {
    return { text: couldNot(e, "unmute", who.target, "Timeout Members") };
  }
  const logged = await modLog(env, line("🔊", "Unmuted", who.target, `by <@${who.mod.id}>`, reason));
  return { text: `Unmuted **${who.target.name}**.${logNote(logged)}` };
}

// each warning counts up and brings its own step; the count is only kept once the step worked
export async function warnCommand(event: Interaction, env: Env): Promise<Outcome> {
  const who = await involved(event, env, { mustBeHere: true, checkRank: true });
  if (typeof who === "string") return { text: who };
  const reason = text(event, "reason");
  const key = `warns:${who.target.id}`;
  const warnings = (await getJson<Warning[]>(env, key)) ?? [];
  const count = warnings.length + 1;
  const step = WarnSteps[Math.min(count, WarnSteps.length) - 1];
  const note = `You have been warned for the ${ordinal(count)} time! By ${who.mod.name}, with reason: ${reason}. You will be ${described(step)}.`;
  const done = await punish(env, who, step, reason, note);
  if (typeof done === "string") return { text: done };
  await putJson(env, key, [...warnings, { reason, by: who.mod.id, at: Date.now() }]);
  const logged = await modLog(env, line("⚠️", `Warning ${count} for`, who.target, `by <@${who.mod.id}>, so they're ${described(step)}`, reason));
  return { text: `Warned **${who.target.name}** (warning ${count}), so they're ${described(step)}.${dmNote(who.target, done)}${logNote(logged)}` };
}

export async function warningsCommand(event: Interaction, env: Env): Promise<Outcome> {
  if (!isStaff(event.member, env.CHART_ROLES)) return { text: NotStaff };
  const target = targetOf(event);
  const warnings = (await getJson<Warning[]>(env, `warns:${target.id}`)) ?? [];
  if (!warnings.length) return { text: `**${target.name}** has no warnings.` };
  const lines = warnings.map((w, i) => `${i + 1}. <t:${Math.floor(w.at / 1000)}:d> by <@${w.by}>: ${w.reason}`);
  return { text: [`**${target.name}** has ${warnings.length} warning${warnings.length === 1 ? "" : "s"}:`, ...lines].join("\n").slice(0, 1900) };
}

// takes back the latest one, so the next warning lands on the step before; a mute or ban it brought stays
export async function unwarnCommand(event: Interaction, env: Env): Promise<Outcome> {
  if (!isStaff(event.member, env.CHART_ROLES)) return { text: NotStaff };
  const target = targetOf(event);
  const key = `warns:${target.id}`;
  const warnings = (await getJson<Warning[]>(env, key)) ?? [];
  const latest = warnings.pop();
  if (!latest) return { text: `**${target.name}** has no warnings.` };
  if (warnings.length) await putJson(env, key, warnings);
  else await deleteKey(env, key);
  const logged = await modLog(env, line("↩️", `Took back warning ${warnings.length + 1} from`, target, `by <@${moderator(event).id}>`, latest.reason));
  return { text: `Took back **${target.name}**'s warning ${warnings.length + 1} (${latest.reason}). They have ${warnings.length} left. A mute or ban it brought stays, so lift that with /unmute or /unban.${logNote(logged)}` };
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
    await modLog(env, line("✅", "Unbanned", { id, name: ban.name }, `because their ban ran out after ${inWords(ban.span)}`));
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

// who ran it and who it's for, or the reason it can't be done to them
async function involved(event: Interaction, env: Env, rules: { mustBeHere: boolean; checkRank: boolean }): Promise<Involved | string> {
  if (!isStaff(event.member, env.CHART_ROLES)) return NotStaff;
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
  if (isStaff({ permissions: "0", roles: theirRoles }, env.CHART_ROLES)) return `**${target.name}** is staff too. Ask an admin.`;
  const top = (ids: string[]) => Math.max(0, ...ids.map((id) => roles.get(id)?.position ?? 0));
  if (top(theirRoles) >= top(runner.roles ?? [])) return `**${target.name}** has a role as high as yours.`;
  return null;
}

// a ban with no timer of ours is a ban for good, so a short ban never cuts it down
async function alreadyBannedForGood(env: Env, id: string): Promise<boolean> {
  const banned = await bot(env, `/guilds/${env.GUILD_ID}/bans/${id}`).then(() => true, () => false);
  return banned && !(await getJson<TempBan>(env, `tempban:${id}`));
}

function targetOf(event: Interaction): Target {
  const id = String(event.data?.options?.find((o) => o.name === "user")?.value ?? "");
  const user = event.data?.resolved?.users?.[id];
  const member = event.data?.resolved?.members?.[id] ?? null;
  return { id, name: member?.nick || user?.global_name || user?.username || id, member };
}

function moderator(event: Interaction): Person {
  const member = event.member;
  return { id: member?.user.id ?? "", name: member?.nick || member?.user.global_name || member?.user.username || "a mod" };
}

function text(event: Interaction, name: string): string {
  return String(event.data?.options?.find((o) => o.name === name)?.value ?? "").trim();
}

function described(what: Punishment): string {
  return what.kind === "mute" ? `muted ${describeSpan(what.ms)}` : `banned ${describeSpan(what.span)}`;
}

function auditReason(mod: Person, reason: string): string {
  return `${mod.name}: ${reason}`;
}

// a line in the ban log, the reason quoted under it; mentions there never ping anyone
function line(icon: string, what: string, target: Person, rest: string, reason?: string): string {
  const head = `${icon} **${what}** <@${target.id}> (${target.name}) ${rest}`;
  return reason ? `${head}\n> ${reason}` : head;
}

function dmNote(target: Target, done: { dmSent: boolean }): string {
  if (!target.member) return " They're not in the server, so no DM.";
  return done.dmSent ? " They got the DM." : " I couldn't DM them, their DMs are probably closed.";
}

function logNote(logged: boolean): string {
  return logged ? "" : " I couldn't write it in #mochy-ban-log though.";
}

function couldNot(e: unknown, verb: string, target: Person, permission: string): string {
  console.log(`couldn't ${verb} ${target.id}: ${(e as Error).message}`);
  if (e instanceof DiscordError && e.status === 403) {
    return `Discord won't let me ${verb} **${target.name}**. I need the ${permission} permission, and my role has to sit above theirs.`;
  }
  return `Something went wrong trying to ${verb} **${target.name}**. Try again in a minute.`;
}

function pick<T>(list: T[]): T {
  return list[Math.floor(Math.random() * list.length)];
}

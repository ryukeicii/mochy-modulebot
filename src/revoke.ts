// /revokeban, /revokemute and /revokewarn: taking a punishment back early, with dropdowns of who's banned and which warning to drop

import type { Interaction, InteractionOption, Outcome } from "./commands.ts";
import { bot, botWrite, DiscordError } from "./discord.ts";
import { modRolesOf, type Env } from "./env.ts";
import { aside, auditReason, couldNot, involved, logTrouble, mayBan, moderator, NotStaff, people, targetOf, text, type Person, type Warning } from "./moderation.ts";
import { card, field, Looks, modLog } from "./modlog.ts";
import { isStaff } from "./permissions.ts";
import { deleteKey, getJson, putJson } from "./store.ts";

interface Ban {
  reason: string | null;
  user: { id: string; username: string; global_name?: string | null; avatar?: string | null };
}

// discord lists at most this many bans in one go, which is plenty to pick from
const BanPage = 1000;

// the user option is free text, so a mod can pick from the dropdown, paste an id, or type a name
export async function revokeBanCommand(event: Interaction, env: Env): Promise<Outcome> {
  const refused = mayBan(event, env, "Junior mods can't revoke bans. Ask a mod.");
  if (refused) return { text: refused };
  const typed = text(event, "user");
  if (!typed) return { text: "Pick someone from the list first." };
  const ban = /^\d+$/.test(typed) ? await bot<Ban>(env, `/guilds/${env.GUILD_ID}/bans/${typed}`).catch(() => null) : await banNamed(env, typed);
  if (!ban) return { text: `I can't find a ban for **${typed}**. Pick them from the list.` };
  const target: Person = { id: ban.user.id, name: nameOf(ban.user), avatar: ban.user.avatar ?? null };
  const mod = moderator(event);
  const reason = text(event, "reason");
  try {
    await botWrite(env, "DELETE", `/guilds/${env.GUILD_ID}/bans/${target.id}`, undefined, auditReason(mod, reason || "ban revoked"));
  } catch (e) {
    if (e instanceof DiscordError && e.status === 404) return { text: `**${target.name}** isn't banned.` };
    return { text: couldNot(e, "unban", target, "Ban Members") };
  }
  await deleteKey(env, `tempban:${target.id}`);
  const news = `**${target.name}**'s ban was revoked by moderator **${mod.name}**${because(reason)}. They can come back in.`;
  const logged = await modLog(env, card(Looks.unban, news, people({ target, mod }), target));
  return { text: news, embed: card(Looks.unban, news, [], target), done: true, note: aside(logTrouble(logged)) };
}

export async function revokeMuteCommand(event: Interaction, env: Env): Promise<Outcome> {
  const who = await involved(event, env, { mustBeHere: true, checkRank: false });
  if (typeof who === "string") return { text: who };
  if (!(Date.parse(who.target.member?.communication_disabled_until ?? "") > Date.now())) return { text: `**${who.target.name}** isn't muted.` };
  const reason = text(event, "reason");
  try {
    await botWrite(env, "PATCH", `/guilds/${env.GUILD_ID}/members/${who.target.id}`, { communication_disabled_until: null }, auditReason(who.mod, reason || "mute revoked"));
  } catch (e) {
    return { text: couldNot(e, "unmute", who.target, "Timeout Members") };
  }
  const news = `**${who.target.name}**'s mute was revoked by moderator **${who.mod.name}**${because(reason)}. They can talk again.`;
  const logged = await modLog(env, card(Looks.unmute, news, people(who), who.target));
  return { text: news, embed: card(Looks.unmute, news, [], who.target), done: true, note: aside(logTrouble(logged)) };
}

// drops the picked warning, or the latest; the next one then lands a step lower, but a mute or ban it brought stays
export async function revokeWarnCommand(event: Interaction, env: Env): Promise<Outcome> {
  if (!isStaff(event.member, modRolesOf(env))) return { text: NotStaff };
  const target = targetOf(event);
  const key = `warns:${target.id}`;
  const warnings = (await getJson<Warning[]>(env, key)) ?? [];
  if (!warnings.length) return { text: `**${target.name}** has no warnings.` };
  const picked = Number(event.data?.options?.find((o) => o.name === "warning")?.value ?? warnings.length);
  if (!Number.isInteger(picked) || picked < 1 || picked > warnings.length) return { text: `**${target.name}** only has ${warnings.length} warning${warnings.length === 1 ? "" : "s"}. Pick one from the list.` };
  const [gone] = warnings.splice(picked - 1, 1);
  if (warnings.length) await putJson(env, key, warnings);
  else await deleteKey(env, key);
  const mod = moderator(event);
  const news = `**${target.name}**'s warning ${picked} (${gone.reason}) was revoked by moderator **${mod.name}**. They have ${warnings.length} left.`;
  const left = field("Warnings left", String(warnings.length));
  const logged = await modLog(env, card(Looks.unwarn, news, [...people({ target, mod }), left], target));
  return { text: news, embed: card(Looks.unwarn, news, [left], target), done: true, note: aside("A mute or ban it brought stays, so lift that with /revokemute or /revokeban.", logTrouble(logged)) };
}

// the dropdown under /revokeban: everyone banned whose name or id fits what's typed so far
export async function revokeBanChoices(event: Interaction, env: Env): Promise<Array<{ name: string; value: string }>> {
  if (mayBan(event, env, "no")) return [];
  const typed = (focusedOf(event.data?.options ?? []) ?? "").toLowerCase();
  const bans = await bot<Ban[]>(env, `/guilds/${env.GUILD_ID}/bans?limit=${BanPage}`);
  return bans
    .filter((ban) => [ban.user.id, ban.user.username, ban.user.global_name ?? ""].some((name) => name.toLowerCase().includes(typed)))
    .slice(0, 25)
    .map((ban) => ({ name: choiceName(`${nameOf(ban.user)} (@${ban.user.username})${ban.reason ? `: ${ban.reason}` : ""}`), value: ban.user.id }));
}

// the dropdown under /revokewarn: the picked person's warnings, newest first
export async function revokeWarnChoices(event: Interaction, env: Env): Promise<Array<{ name: string; value: number }>> {
  if (!isStaff(event.member, modRolesOf(env))) return [];
  const userId = String(event.data?.options?.find((o) => o.name === "user")?.value ?? "");
  if (!userId) return [];
  const warnings = (await getJson<Warning[]>(env, `warns:${userId}`)) ?? [];
  return warnings
    .map((w, i) => ({ name: choiceName(`${i + 1}. ${w.reason} (${new Date(w.at).toISOString().slice(0, 10)})`), value: i + 1 }))
    .reverse()
    .slice(0, 25);
}

// typing a name and pressing enter without picking still finds them, as long as it's the whole name
async function banNamed(env: Env, typed: string): Promise<Ban | null> {
  const name = typed.replace(/^@/, "").toLowerCase();
  const bans = await bot<Ban[]>(env, `/guilds/${env.GUILD_ID}/bans?limit=${BanPage}`).catch(() => []);
  return bans.find((ban) => ban.user.username.toLowerCase() === name || ban.user.global_name?.toLowerCase() === name) ?? null;
}

function because(reason: string): string {
  return reason ? ` because ${reason}` : "";
}

function nameOf(user: Ban["user"]): string {
  return user.global_name || user.username;
}

// discord cuts a dropdown line at 100 characters
function choiceName(name: string): string {
  return name.length > 100 ? `${name.slice(0, 97)}...` : name;
}

function focusedOf(options: InteractionOption[]): string | null {
  return options.find((o) => o.focused)?.value?.toString() ?? null;
}

// /lock and /unlock: only staff can talk in a channel until it's unlocked, by hand or when its time runs out; the old permissions come back exactly as they were

import type { Interaction, Outcome } from "./commands.ts";
import { bot, botWrite } from "./discord.ts";
import { describeSpan, Forever, inWords, parseDuration } from "./duration.ts";
import { modRolesOf, type Env } from "./env.ts";
import { card, field, Looks, modLog, type Card } from "./modlog.ts";
import { aside, logTrouble, moderator, NotStaff } from "./moderation.ts";
import type { Overwrite } from "./permissions.ts";
import { isStaff } from "./permissions.ts";
import { deleteKey, getJson, listJsonByPrefix, putJson } from "./store.ts";

const SendMessages = 1n << 11n;
const CreatePublicThreads = 1n << 35n;
const CreatePrivateThreads = 1n << 36n;
const SendInThreads = 1n << 38n;
// in a forum, send messages is what makes a new post
const Talking = SendMessages | CreatePublicThreads | CreatePrivateThreads | SendInThreads;
const Text = 0;
const Announcement = 5;
const Forum = 15;
const Lockable = [Text, Announcement, Forum];

interface Channel {
  id: string;
  name: string;
  type: number;
  permission_overwrites?: Overwrite[];
}

// every overwrite the lock touched, with how it looked before; null means there wasn't one
interface LockState {
  name: string;
  until: number | null;
  span: number | null;
  changed: Array<{ id: string; type: number; before: { allow: string; deny: string } | null }>;
}

export async function lockCommand(event: Interaction, env: Env): Promise<Outcome> {
  if (!isStaff(event.member, modRolesOf(env))) return { text: NotStaff };
  const channelId = String(event.data?.options?.find((o) => o.name === "channel")?.value ?? event.channel_id ?? "");
  const durationText = option(event, "duration");
  const span = durationText ? parseDuration(durationText) : Forever;
  if (span === null) return { text: "I couldn't read that duration. Try something like 30m, 2h, 1d, or leave it empty to lock until /unlock." };
  if (await getJson<LockState>(env, `lock:${channelId}`)) return { text: `<#${channelId}> is already locked. /unlock it first.` };
  const channel = await bot<Channel>(env, `/channels/${channelId}`).catch(() => null);
  if (!channel || !Lockable.includes(channel.type)) return { text: "I can only lock text, announcement and forum channels. Run this in one, or pick one." };
  const reason = option(event, "reason");
  const mod = moderator(event);
  const state: LockState = { name: channel.name, until: span === Forever ? null : Date.now() + span, span: span === Forever ? null : span, changed: [] };
  try {
    for (const next of lockedOverwrites(channel, env)) {
      const before = channel.permission_overwrites?.find((o) => o.id === next.id);
      await botWrite(env, "PUT", `/channels/${channel.id}/permissions/${next.id}`, { type: next.type, allow: next.allow, deny: next.deny }, `Locked by ${mod.name}${reason ? `: ${reason}` : ""}`);
      state.changed.push({ id: next.id, type: next.type, before: before ? { allow: before.allow, deny: before.deny } : null });
    }
  } catch (e) {
    console.log(`couldn't lock ${channel.id}: ${(e as Error).message}`);
    // half a lock is worse than none, so whatever changed goes back
    await restore(env, channel.id, state);
    return { text: `Discord won't let me lock <#${channel.id}>. I need the Manage Roles permission there.` };
  }
  await putJson(env, `lock:${channel.id}`, state);
  // the public answer lands where the command ran, so a lock from somewhere else is said in the channel itself too
  const because = reason ? ` because ${reason}` : "";
  if (channel.type !== Forum && channel.id !== event.channel_id) await say(env, channel.id, card(Looks.lock, `This channel is locked ${describeSpan(span)}${because}. Hang tight.`));
  const news = `<#${channel.id}> was locked ${describeSpan(span)} by moderator **${mod.name}**${because}.`;
  const length = field("Duration", span === Forever ? "Until /unlock" : inWords(span));
  const logged = await modLog(env, card(Looks.lock, news, [field("Channel", `<#${channel.id}>`), field("Moderator", `<@${mod.id}>`), length]));
  return { text: news, embed: card(Looks.lock, news, [length]), done: true, note: aside(logTrouble(logged)) };
}

export async function unlockCommand(event: Interaction, env: Env): Promise<Outcome> {
  if (!isStaff(event.member, modRolesOf(env))) return { text: NotStaff };
  const channelId = String(event.data?.options?.find((o) => o.name === "channel")?.value ?? event.channel_id ?? "");
  const state = await getJson<LockState>(env, `lock:${channelId}`);
  if (!state) return { text: `<#${channelId}> isn't locked.` };
  if (!(await unlock(env, channelId, state, channelId !== event.channel_id))) return { text: `Discord won't let me unlock <#${channelId}>. I need the Manage Roles permission there.` };
  const mod = moderator(event);
  const news = `<#${channelId}> was unlocked by moderator **${mod.name}**. Chat away!`;
  const logged = await modLog(env, card(Looks.unlock, news, [field("Channel", `<#${channelId}>`), field("Moderator", `<@${mod.id}>`)]));
  return { text: news, embed: card(Looks.unlock, news), done: true, note: aside(logTrouble(logged)) };
}

// the cron opens channels whose lock ran out
export async function liftEndedLocks(env: Env): Promise<void> {
  const locks = await listJsonByPrefix<LockState>(env, "lock:");
  for (const [id, state] of locks) {
    if (state.until === null || state.until > Date.now()) continue;
    if (await unlock(env, id, state, true)) await modLog(env, card(Looks.lockEnded, `<#${id}>'s lock ran out after ${inWords(state.span ?? 0)}.`, [field("Channel", `<#${id}>`)]));
  }
}

// staff and the bot keep talking; everyone else, @everyone and any role or person allowed to talk there, goes quiet
function lockedOverwrites(channel: Channel, env: Env): Overwrite[] {
  const staff = modRolesOf(env).split(",").map((id) => id.trim()).filter(Boolean);
  const keepTalking = new Set([...staff, env.CLIENT_ID]);
  const existing = channel.permission_overwrites ?? [];
  const find = (id: string) => existing.find((o) => o.id === id);
  const changes: Overwrite[] = [];
  const everyone = find(env.GUILD_ID);
  changes.push({ id: env.GUILD_ID, type: 0, allow: String(BigInt(everyone?.allow ?? "0") & ~Talking), deny: String(BigInt(everyone?.deny ?? "0") | Talking) });
  for (const o of existing) {
    if (o.id === env.GUILD_ID || keepTalking.has(o.id) || (BigInt(o.allow) & Talking) === 0n) continue;
    changes.push({ ...o, allow: String(BigInt(o.allow) & ~Talking) });
  }
  for (const id of keepTalking) {
    const o = find(id);
    const type = id === env.CLIENT_ID ? 1 : 0;
    changes.push({ id, type, allow: String(BigInt(o?.allow ?? "0") | Talking), deny: String(BigInt(o?.deny ?? "0") & ~Talking) });
  }
  return changes;
}

// the channel hears about it unless the mod unlocked it from inside, where the public answer already says so
async function unlock(env: Env, channelId: string, state: LockState, tellChannel: boolean): Promise<boolean> {
  if (!(await restore(env, channelId, state))) return false;
  await deleteKey(env, `lock:${channelId}`);
  if (tellChannel) await say(env, channelId, card(Looks.unlock, "Unlocked, chat away!"));
  return true;
}

// puts every touched overwrite back, or removes the ones the lock added
async function restore(env: Env, channelId: string, state: LockState): Promise<boolean> {
  let ok = true;
  for (const { id, type, before } of state.changed) {
    const path = `/channels/${channelId}/permissions/${id}`;
    try {
      if (before) await botWrite(env, "PUT", path, { type, allow: before.allow, deny: before.deny }, "Unlocked");
      else await botWrite(env, "DELETE", path, undefined, "Unlocked");
    } catch (e) {
      console.log(`couldn't put back ${id} in ${channelId}: ${(e as Error).message}`);
      ok = false;
    }
  }
  return ok;
}

// forums have nowhere to say it, and a notice that fails shouldn't undo the lock
async function say(env: Env, channelId: string, notice: Card): Promise<void> {
  await botWrite(env, "POST", `/channels/${channelId}/messages`, { embeds: [notice], allowed_mentions: { parse: [] } }).catch(() => {});
}

function option(event: Interaction, name: string): string {
  return String(event.data?.options?.find((o) => o.name === name)?.value ?? "").trim();
}

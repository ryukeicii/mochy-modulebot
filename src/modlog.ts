// telling people what the mods did: a dm to whoever got banned, muted or warned, and a line in #mochy-ban-log for the staff

import { bot, botWrite, DiscordError } from "./discord.ts";
import { modRolesOf, type Env } from "./env.ts";
import { deleteKey, getText, putText } from "./store.ts";

const LogName = "mochy-ban-log";
const LogKey = "ban_log_channel";
const ViewChannel = 1n << 10n;
const SendMessages = 1n << 11n;
const ReadHistory = 1n << 16n;

export interface SentDm {
  channel: string;
  message: string;
}

// null when their dms are closed, or they share no server with the bot anymore
export async function dm(env: Env, userId: string, content: string): Promise<SentDm | null> {
  try {
    const channel = await botWrite<{ id: string }>(env, "POST", "/users/@me/channels", { recipient_id: userId });
    const message = await botWrite<{ id: string }>(env, "POST", `/channels/${channel.id}/messages`, { content, allowed_mentions: { parse: [] } });
    return { channel: channel.id, message: message.id };
  } catch (e) {
    console.log(`couldn't dm ${userId}: ${(e as Error).message}`);
    return null;
  }
}

// takes back a "you got banned" dm when discord then refused the ban
export async function unsendDm(env: Env, sent: SentDm): Promise<void> {
  await botWrite(env, "DELETE", `/channels/${sent.channel}/messages/${sent.message}`).catch(() => {});
}

// false when there's nowhere to write, so the mod hears the log missed it
export async function modLog(env: Env, content: string): Promise<boolean> {
  for (const fresh of [false, true]) {
    const channel = await logChannel(env, fresh);
    if (!channel) return false;
    try {
      await botWrite(env, "POST", `/channels/${channel}/messages`, { content, allowed_mentions: { parse: [] } });
      return true;
    } catch (e) {
      console.log(`couldn't write in #${LogName}: ${(e as Error).message}`);
      // someone deleted the channel found by name, so it's found or made again once; a channel set by id is never swapped out
      if (env.BAN_LOG_CHANNEL || !(e instanceof DiscordError && e.status === 404)) return false;
      await deleteKey(env, LogKey);
    }
  }
  return false;
}

// found by name once and remembered; made when there isn't one, so only staff and the bot can see it
async function logChannel(env: Env, fresh: boolean): Promise<string | null> {
  if (env.BAN_LOG_CHANNEL) return env.BAN_LOG_CHANNEL;
  if (!fresh) {
    const known = await getText(env, LogKey);
    if (known) return known;
  }
  try {
    const channels = await bot<Array<{ id: string; name: string; type: number }>>(env, `/guilds/${env.GUILD_ID}/channels`);
    const id = channels.find((c) => c.type === 0 && c.name === LogName)?.id ?? (await makeLogChannel(env));
    await putText(env, LogKey, id);
    return id;
  } catch (e) {
    console.log(`couldn't find or make #${LogName}: ${(e as Error).message}`);
    return null;
  }
}

async function makeLogChannel(env: Env): Promise<string> {
  const see = String(ViewChannel | ReadHistory);
  const staff = modRolesOf(env).split(",").map((id) => id.trim()).filter(Boolean);
  const made = await botWrite<{ id: string }>(env, "POST", `/guilds/${env.GUILD_ID}/channels`, {
    name: LogName,
    type: 0,
    topic: "What the mods did with Mochy's /ban, /mute, /warn, /lock and their revokes",
    permission_overwrites: [
      { id: env.GUILD_ID, type: 0, allow: "0", deny: String(ViewChannel) },
      ...staff.map((id) => ({ id, type: 0, allow: see, deny: "0" })),
      { id: env.CLIENT_ID, type: 1, allow: String(ViewChannel | ReadHistory | SendMessages), deny: "0" },
    ],
  }, "A place for Mochy's mod log");
  return made.id;
}

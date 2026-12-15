// counts discord's own automod blocks as strikes and mutes whoever gets three within an hour, so the server's rules do the catching and nobody has to sit and watch the chat

import { bot, botWrite, type Message } from "./discord.ts";
import { Day, describeSpan, Hour, inWords, Minute } from "./duration.ts";
import { modRolesOf, type Env } from "./env.ts";
import { card, dm, field, Looks, modLog } from "./modlog.ts";
import { getJson, putJson } from "./store.ts";

const StrikesToMute = 3;
const StrikeWindow = Hour;
// a second or third auto mute on the same day lasts longer
const MuteSteps = [30 * Minute, 2 * Hour, 12 * Hour];
// one message tripping several rules arrives as several blocks, and only counts once
const SameMessageWindow = 3_000;
const MaxTracked = 500;

const BlockAction = 1;
const KeywordRule = 1;
const PresetRule = 4;
const MentionRule = 5;

// what discord sends when one of the server's own automod rules acted on a message
export interface AutoModEvent {
  guild_id: string;
  user_id: string;
  channel_id?: string;
  rule_trigger_type: number;
  action: { type: number };
  matched_keyword?: string | null;
  matched_content?: string | null;
}

export type GuildMessage = Message & { channel_id: string; guild_id?: string; author: Message["author"] & { bot?: boolean }; member?: { roles?: string[]; nick?: string | null }; message_reference?: { message_id?: string; channel_id?: string } };

interface Strike {
  at: number;
  why: string;
}

interface Member {
  user: { id: string; username: string; global_name?: string | null; avatar?: string | null };
  nick?: string | null;
  roles: string[];
  communication_disabled_until?: string | null;
}

// kept in memory by the always-on bot; a restart forgets the last hour's strikes, which only ever errs on the kind side
export class Guard {
  private strikes = new Map<string, Strike[]>();
  private mods: Set<string>;
  private env: Env;

  constructor(env: Env) {
    this.env = env;
    this.mods = new Set(modRolesOf(env).split(",").map((id) => id.trim()).filter(Boolean));
  }

  // only blocks count; an alert or timeout from the same rule arrives as an event of its own
  async onAutoMod(event: AutoModEvent): Promise<void> {
    if (event.guild_id !== this.env.GUILD_ID || event.action?.type !== BlockAction) return;
    const user = event.user_id;
    const now = Date.now();
    const recent = (this.strikes.get(user) ?? []).filter((s) => now - s.at < StrikeWindow);
    if (recent.length && now - recent[recent.length - 1].at < SameMessageWindow) return;
    // the strike list is settled before anything waits, so two blocks landing together can't both miss the third
    const strikes = [...recent, { at: now, why: whyBlocked(event) }];
    if (strikes.length < StrikesToMute) {
      this.remember(user, strikes);
      return;
    }
    this.strikes.delete(user);
    await autoMute(this.env, this.mods, user, event.channel_id ?? null, strikes);
  }

  // the oldest entry goes once the map is full, so a busy day never grows it without end
  private remember(user: string, strikes: Strike[]): void {
    this.strikes.delete(user);
    if (this.strikes.size >= MaxTracked) this.strikes.delete(this.strikes.keys().next().value!);
    this.strikes.set(user, strikes);
  }
}

// the blocked words go in a spoiler, so the log doesn't shout slurs at the mods
function whyBlocked(event: AutoModEvent): string {
  if (event.rule_trigger_type === MentionRule) return "pinged too many people";
  if (event.rule_trigger_type !== KeywordRule && event.rule_trigger_type !== PresetRule) return "got caught by the spam filter";
  const words = (event.matched_content || event.matched_keyword || "").replace(/\|/g, "").slice(0, 60);
  return words ? `said ||${words}||` : "said a blocked word";
}

async function autoMute(env: Env, mods: Set<string>, user: string, channel: string | null, strikes: Strike[]): Promise<void> {
  const member = await bot<Member>(env, `/guilds/${env.GUILD_ID}/members/${user}`);
  // a mod's role may be missing from a rule the server made itself; their blocks never mute them
  if (member.roles.some((r) => mods.has(r))) return;
  const now = Date.now();
  const earlier = ((await getJson<number[]>(env, `automute:${user}`)) ?? []).filter((at) => now - at < Day);
  const span = MuteSteps[Math.min(earlier.length, MuteSteps.length - 1)];
  // never cuts a longer mute a mod gave them short
  const until = Math.max(now + span, Date.parse(member.communication_disabled_until ?? "") || 0);
  await botWrite(env, "PATCH", `/guilds/${env.GUILD_ID}/members/${user}`, { communication_disabled_until: new Date(until).toISOString() }, `AutoMod: ${strikes.length} strikes within an hour`);
  await putJson(env, `automute:${user}`, [...earlier, now], Day / 1000);

  const name = member.nick ?? member.user.global_name ?? member.user.username;
  await dm(env, user, muteNote(span));
  const news = `**${name}** was muted ${describeSpan(span)} by AutoMod for getting blocked ${strikes.length} times within an hour.`;
  const who = { id: user, avatar: member.user.avatar };
  const what = strikes.map((s) => `<t:${Math.floor(s.at / 1000)}:t> ${s.why}`).join("\n");
  await modLog(env, card(Looks.autoMute, news, [field("Member", `<@${user}>`), field("Duration", inWords(span)), { name: "What happened", value: what }], who));
  if (channel) {
    await botWrite(env, "POST", `/channels/${channel}/messages`, { embeds: [card(Looks.autoMute, news, [], who)], allowed_mentions: { parse: [] } }).catch(() => {});
  }
}

// english first, then spanish, since the spanish chat is where this mostly happens
function muteNote(span: number): string {
  const length = inWords(span);
  return [
    `Hey, you've been muted for ${length}. A few of your messages got blocked in a short time, so take a breather and keep it friendly when you're back 💛`,
    `Oye, te silenciamos ${spanishLength(span)}. Varios de tus mensajes fueron bloqueados en poco tiempo, así que tómate un respiro y sé amable al volver 💛`,
  ].join("\n\n");
}

// the mute steps are whole minutes or hours, so this is all the spanish they need
function spanishLength(ms: number): string {
  return ms < Hour ? `${ms / Minute} minutos` : ms === Hour ? "1 hora" : `${ms / Hour} horas`;
}

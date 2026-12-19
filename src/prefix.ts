// prefix commands: with /prefix on, "m!mute @someone 10m spam" runs the same code as /mute; off until a mod turns it on

import { CommandList, commandNamed } from "./catalog.ts";
import { Commands, type Interaction, type InteractionOption, type Outcome, type Resolved } from "./commands.ts";
import { bot, botWrite, DiscordError } from "./discord.ts";
import type { Env } from "./env.ts";
import type { GuildMessage } from "./guard.ts";
import { QuickAnswers } from "./interactions.ts";
import { isStaff } from "./permissions.ts";
import { getJson, putJson } from "./store.ts";

const Key = "prefix";
const DefaultPrefix = "m!";
const MaxPrefixLength = 5;
// refusals and other private answers can't be hidden in a channel, so they clear themselves
const PrivateAnswerMs = 20_000;
// confirmation prompts stay until clicked, or clear themselves once their token expires
const ConfirmAnswerMs = 5 * 60_000;
const GuildFactsMs = 10 * 60 * 1000;
const AllPermissions = (1n << 53n) - 1n;
// these need discord's own reply token (a private form link, a box, an uploaded picture), or are the owner's toy
const SlashOnly = new Set(["disgrace", "purge", "embed", "publish", "publishlink", "publishweb", "modulepack", "update", "edit"]);
// a typed argument in quotes, or one word
const Argument = /"([^"]*)"|(\S+)/g;

const SubCommand = 1;
const SubGroup = 2;
const Text = 3;
const WholeNumber = 4;
const YesNo = 5;
const User = 6;
const Channel = 7;
const Role = 8;
const AnyNumber = 10;

export interface PrefixSettings {
  on: boolean;
  prefix: string;
}

interface Spec {
  name: string;
  type: number;
  required?: boolean;
  max_length?: number;
  choices?: Array<{ name: string; value: string | number }>;
  options?: Spec[];
}

interface Arg {
  text: string;
  // where it starts in the typed text, so a reason can take everything after it
  at: number;
}

interface Parsed {
  options: InteractionOption[];
  resolved: Resolved;
}

export async function loadPrefix(env: Env): Promise<PrefixSettings> {
  return { on: false, prefix: DefaultPrefix, ...(await getJson<Partial<PrefixSettings>>(env, Key)) };
}

// /prefix with nothing says how it's set; state turns it on or off, set_to changes the prefix
export async function prefixCommand(event: Interaction, env: Env): Promise<Outcome> {
  if (!isStaff(event.member, env.CHART_ROLES)) return { text: "Only mods, devs and the server's admins can change the prefix." };
  const value = (name: string) => String(event.data?.options?.find((o) => o.name === name)?.value ?? "").trim();
  const settings = await loadPrefix(env);
  const state = value("state");
  const wanted = value("set_to");
  if (!state && !wanted) return { text: describe(settings) };
  if (wanted) {
    const problem = badPrefix(wanted);
    if (problem) return { text: problem };
    settings.prefix = wanted;
  }
  if (state) settings.on = state === "enable";
  await putJson(env, Key, settings);
  await env.PRESENCE.get(env.PRESENCE.idFromName("bot"))
    .fetch("https://presence/prefix")
    .catch((e) => console.log(`couldn't tell the bot about the new prefix: ${(e as Error).message}`));
  return { text: describe(settings) };
}

function badPrefix(prefix: string): string | null {
  if (prefix.length > MaxPrefixLength || /\s/.test(prefix)) return `A prefix is up to ${MaxPrefixLength} characters with no spaces, like m! or ?`;
  if (/^[/@#<:]/.test(prefix)) return "A prefix can't start with / @ # < or :, Discord uses those.";
  return null;
}

function describe(settings: PrefixSettings): string {
  return settings.on
    ? `Prefix commands are on: \`${settings.prefix}ban\`, \`${settings.prefix}mute\` and the rest work like their slash versions. Reply to a message with a module command to point at it.`
    : `Prefix commands are off, only slash commands work. Turn them on with \`/prefix state:Enable\` (the prefix would be \`${settings.prefix}\`).`;
}

// lives in the always-on bot next to the gateway, reading every message for the prefix
export class PrefixRunner {
  private settings: Promise<PrefixSettings> | null = null;
  private guild: { owner: string; roles: Map<string, bigint>; at: number } | null = null;
  private env: Env;

  constructor(env: Env) {
    this.env = env;
  }

  forget(): void {
    this.settings = null;
  }

  // true when the message was a command, so auto replies leave it alone
  async run(message: GuildMessage): Promise<boolean> {
    if (message.author.bot) return false;
    this.settings ??= loadPrefix(this.env).catch(() => {
      this.settings = null;
      return { on: false, prefix: DefaultPrefix };
    });
    const { on, prefix } = await this.settings;
    if (!on || !message.content.toLowerCase().startsWith(prefix.toLowerCase())) return false;
    const body = message.content.slice(prefix.length);
    const typedName = body.match(/^\S+/)?.[0]?.toLowerCase() ?? "";
    const name = commandNamed(typedName);
    const command = CommandList.find((c) => c.name === name && !c.ownerOnly);
    // another bot's command that happens to share the prefix
    if (!command || SlashOnly.has(name)) return false;
    const quick = QuickAnswers[name];
    if (quick) {
      await this.answer(message, { text: quick.text, done: true });
      return true;
    }
    try {
      const rest = body.slice(typedName.length);
      const parsed = await this.parse((command.options ?? []) as Spec[], rest, message);
      if (typeof parsed === "string") {
        await this.answer(message, { text: `${parsed}\nUsage: \`${prefix}${usage(command.name, (command.options ?? []) as Spec[])}\`` });
        return true;
      }
      if (name === "description" && !parsed.options.some((o) => o.name === "text")) {
        await this.answer(message, { text: `Add the new description after the command, or use /description to edit it in a box.` });
        return true;
      }
      const event = await this.eventFor(message, name, parsed);
      await this.answer(message, await Commands[name](event, this.env));
    } catch (e) {
      console.log(`${prefix}${name} failed: ${(e as Error).stack ?? e}`);
      await this.answer(message, { text: "Something went wrong. Try again in a minute." });
    }
    return true;
  }

  // a done command answers in the channel like its slash version; anything private clears itself after a while
  private async answer(message: GuildMessage, outcome: Outcome & { silent?: boolean }): Promise<void> {
    if (outcome.silent) return;
    const reply = (body: object) => botWrite<{ id: string }>(this.env, "POST", `/channels/${message.channel_id}/messages`, {
      ...body,
      allowed_mentions: { parse: [] },
      message_reference: { message_id: message.id, fail_if_not_exists: false },
    });
    try {
      if (outcome.done) await reply(outcome.embed ? { embeds: [outcome.embed] } : { content: outcome.text });
      const quiet = outcome.done ? outcome.note : outcome.text;
      if (!quiet) return;
      const sent = await reply(outcome.components ? { content: quiet, components: outcome.components } : { content: quiet });
      const deleteAfter = outcome.components ? ConfirmAnswerMs : PrivateAnswerMs;
      const timer = setTimeout(() => void botWrite(this.env, "DELETE", `/channels/${message.channel_id}/messages/${sent.id}`).catch(() => {}), deleteAfter);
      (timer as { unref?: () => void }).unref?.();
    } catch (e) {
      console.log(`couldn't answer a prefix command: ${(e as Error).message}`);
    }
  }

  // fills discord's options from typed words: a subcommand by name, people and channels by mention or id, and a long text option takes the rest
  private async parse(specs: Spec[], typed: string, message: GuildMessage): Promise<Parsed | string> {
    const args: Arg[] = [...typed.matchAll(Argument)].map((m) => ({ text: m[1] ?? m[2], at: m.index! }));
    const resolved: Resolved = { users: {}, members: {} };
    const fill = async (list: Spec[], from: number): Promise<InteractionOption[] | string> => {
      const group = list.length && list.every((s) => s.type === SubCommand || s.type === SubGroup);
      if (group) {
        const picked = list.find((s) => s.name === args[from]?.text.toLowerCase());
        if (!picked) return `Pick one: ${list.map((s) => s.name).join(", ")}.`;
        const inner = await fill(picked.options ?? [], from + 1);
        return typeof inner === "string" ? inner : [{ name: picked.name, options: inner }];
      }
      const options: InteractionOption[] = [];
      let next = from;
      for (const [n, spec] of list.entries()) {
        if (spec.type === Text && spec.name === "message" && !looksLikeMessage(args[next]?.text) && message.message_reference?.message_id) {
          const ref = message.message_reference;
          options.push({ name: spec.name, value: `https://discord.com/channels/${this.env.GUILD_ID}/${ref.channel_id ?? message.channel_id}/${ref.message_id}` });
          continue;
        }
        const arg = args[next];
        if (!arg) {
          if (spec.required) return `Missing ${spec.name}.`;
          continue;
        }
        const takesRest = spec.type === Text && !spec.choices && (n === list.length - 1 || ((spec.max_length ?? 0) >= 200 && list.slice(n + 1).every((s) => !s.required)));
        const value = takesRest ? unquote(typed.slice(arg.at).trim()) : await this.valueOf(spec, arg.text, resolved);
        if (value === null) return `I couldn't read ${spec.name} from "${arg.text}".`;
        options.push({ name: spec.name, value });
        if (takesRest) break;
        next++;
      }
      return options;
    };
    const options = await fill(specs, 0);
    return typeof options === "string" ? options : { options, resolved };
  }

  private async valueOf(spec: Spec, text: string, resolved: Resolved): Promise<string | number | boolean | null> {
    if (spec.choices) {
      const choice = spec.choices.find((c) => String(c.value).toLowerCase() === text.toLowerCase() || c.name.toLowerCase() === text.toLowerCase());
      return choice ? choice.value : null;
    }
    if (spec.type === WholeNumber || spec.type === AnyNumber) {
      const number = Number(text);
      return Number.isFinite(number) && (spec.type === AnyNumber || Number.isInteger(number)) ? number : null;
    }
    if (spec.type === YesNo) return /^(yes|y|true|on)$/i.test(text) ? true : /^(no|n|false|off)$/i.test(text) ? false : null;
    if (spec.type === User) {
      const id = text.match(/^<@!?(\d+)>$/)?.[1] ?? text.match(/^\d{15,21}$/)?.[0];
      if (!id) return null;
      await this.lookUp(id, resolved);
      return id;
    }
    if (spec.type === Channel) return text.match(/^<#(\d+)>$/)?.[1] ?? text.match(/^\d{15,21}$/)?.[0] ?? null;
    if (spec.type === Role) return text.match(/^<@&(\d+)>$/)?.[1] ?? text.match(/^\d{15,21}$/)?.[0] ?? null;
    return text;
  }

  // what discord would have put in resolved: the member when they're here, otherwise just the account
  private async lookUp(id: string, resolved: Resolved): Promise<void> {
    try {
      const member = await bot<{ user: NonNullable<Resolved["users"]>[string]; roles: string[]; nick?: string | null; communication_disabled_until?: string | null }>(this.env, `/guilds/${this.env.GUILD_ID}/members/${id}`);
      resolved.users![id] = member.user;
      resolved.members![id] = { roles: member.roles, nick: member.nick, communication_disabled_until: member.communication_disabled_until };
    } catch (e) {
      if (!(e instanceof DiscordError && e.status === 404)) throw e;
      resolved.users![id] = await bot(this.env, `/users/${id}`).catch(() => ({ id, username: id }));
    }
  }

  // the gateway's member has roles but no permissions, so they're added up from the server's roles like discord does
  private async eventFor(message: GuildMessage, name: string, parsed: Parsed): Promise<Interaction> {
    const guild = await this.guildFacts();
    const roles = message.member?.roles ?? [];
    const permissions = message.author.id === guild.owner ? AllPermissions : [this.env.GUILD_ID, ...roles].reduce((all, id) => all | (guild.roles.get(id) ?? 0n), 0n);
    return {
      type: 2,
      application_id: this.env.CLIENT_ID,
      token: "",
      channel_id: message.channel_id,
      data: { name, options: parsed.options, resolved: parsed.resolved },
      member: { user: message.author, nick: message.member?.nick ?? null, permissions: String(permissions), roles },
    };
  }

  private async guildFacts(): Promise<{ owner: string; roles: Map<string, bigint>; at: number }> {
    if (this.guild && Date.now() - this.guild.at < GuildFactsMs) return this.guild;
    const guild = await bot<{ owner_id: string; roles: Array<{ id: string; permissions: string }> }>(this.env, `/guilds/${this.env.GUILD_ID}`);
    this.guild = { owner: guild.owner_id, roles: new Map(guild.roles.map((r) => [r.id, BigInt(r.permissions)])), at: Date.now() };
    return this.guild;
  }
}

function looksLikeMessage(text: string | undefined): boolean {
  return !!text && (/discord(?:app)?\.com\/channels\//.test(text) || /^\d{15,21}$/.test(text));
}

function unquote(text: string): string {
  return /^"[^"]*"$/.test(text) ? text.slice(1, -1) : text;
}

// "mute <user> <duration> <reason>", or the subcommands to pick from
function usage(name: string, specs: Spec[]): string {
  if (specs.length && specs.every((s) => s.type === SubCommand || s.type === SubGroup)) return `${name} <${specs.map((s) => s.name).join("|")}> ...`;
  return [name, ...specs.map((s) => (s.required ? `<${s.name}>` : `[${s.name}]`))].join(" ");
}

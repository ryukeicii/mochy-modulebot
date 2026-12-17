// every slash command the bot has: what discord shows under its name, and the longer line /help gives; npm run register reads it too

import { MaxReplies } from "./autoreply.ts";

export interface CommandInfo {
  name: string;
  group: string;
  // discord's own short line, 100 characters at most
  description: string;
  help: string;
  // points at a message by its link, or its id inside the post
  takesMessage: boolean;
  // discord's options, for a command that takes something other than a message
  options?: unknown[];
  // only the server's owner may run it; discord hides it from everyone else, and /help leaves it out
  ownerOnly?: boolean;
  // shorter names that run the same command, like /b for /ban; each shows in discord as a command of its own
  aliases?: string[];
}

export const CommandList: CommandInfo[] = [
  {
    name: "publish",
    group: "Publishing",
    description: "Put your module in Mochy's store from a message, with an optional file message or link",
    help: "puts your .zip or .mochypck in the store from a message with a picture and description, plus an optional module message/link.",
    takesMessage: true,
    options: [
      { name: "message", type: 3, required: true, description: "Message with description and banner picture (link or id)" },
      { name: "module", type: 3, required: false, description: "Optional: message link/id with the .zip/.mochypck, or a module link" },
    ],
  },
  {
    name: "publishlink",
    group: "Publishing",
    description: "Publish a module people add by link (GitHub and the like): a message with the link and a picture",
    help: "publishes a link module (GitHub etc.) from a message with the link and a picture.",
    takesMessage: true,
  },
  {
    name: "publishweb",
    group: "Publishing",
    description: "Publish a module as a web page the store opens: a message with the page's link and a picture",
    help: "publishes a web page module from a message with the link and a picture.",
    takesMessage: true,
  },
  {
    name: "modulepack",
    group: "Publishing",
    description: "Publish a pack of modules: a message with their .zip/.mochypck files or links and a picture",
    help: "publishes a pack of 2+ .zip/.mochypck files or links and a picture.",
    takesMessage: true,
  },
  {
    name: "update",
    group: "Changing a published module",
    description: "Update a module from a message with its new .zip or .mochypck",
    help: "swaps in a message's .zip or .mochypck; a picture next to it becomes the banner.",
    takesMessage: true,
  },
  {
    name: "preview",
    group: "Changing a published module",
    description: "Set or add preview pictures on a module's store page",
    help: "uses a message's pictures (up to 8) as screenshots; addimage adds them instead of replacing.",
    takesMessage: true,
    options: [
      { name: "message", type: 3, required: true, description: "The message's link, or its id when you're in the post" },
      { name: "addimage", type: 5, required: false, description: "True to add images to existing previews instead of replacing them" },
    ],
  },
  {
    name: "banner",
    group: "Changing a published module",
    description: "Set the banner on a module's store page",
    help: "uses a message's first picture as the banner.",
    takesMessage: true,
  },
  {
    name: "icon",
    group: "Changing a published module",
    description: "Set a module's icon in the store",
    help: "uses a message's first picture as the store icon.",
    takesMessage: true,
  },
  {
    name: "description",
    group: "Changing a published module",
    description: "Change the words on a module's store page",
    help: "edits the store description in a box, or sets it from `text`.",
    takesMessage: false,
    options: [
      { name: "text", type: 3, required: false, max_length: 1500, description: "Optional: the new description, \\n for a new line (leave empty to edit it in a box)" },
      { name: "post", type: 3, required: false, description: "Optional: the post's link or id (leave empty inside the post)" },
    ],
  },
  {
    name: "unpublish",
    group: "Changing a published module",
    description: "Remove a published module from Mochy's store",
    help: "takes a post off the store and chart; run it in the post, or pass its link.",
    takesMessage: false,
    options: [
      { name: "post", type: 3, required: false, description: "Optional: the post's link or id (leave empty inside the post)" },
    ],
  },
  {
    name: "setchart",
    group: "The chart",
    description: "Put a module at a spot from 1 to 5 in Top picks (mods, devs and admins)",
    help: "sets spot 1–5 in Top picks, or `clear` to empty it (staff only).",
    takesMessage: false,
    options: [
      { name: "lvl", type: 4, required: true, min_value: 1, max_value: 5, description: "The spot, from 1 at the top to 5" },
      { name: "post", type: 3, required: true, description: "The module's post: its link or id, or clear to empty the spot" },
    ],
  },
  {
    name: "chart",
    group: "The chart",
    description: "Add/remove chart picks, review all charts, or sync Discord flairs (staff)",
    help: "`add` or `remove` Top picks, Must have, Hi-Res or Minigames; `review` all charts; `sync` Discord flairs (staff only).",
    takesMessage: false,
    options: [
      {
        name: "add",
        type: 1,
        description: "Add a published module to a store chart or collection",
        options: [
          {
            name: "list",
            type: 3,
            required: true,
            description: "Which chart to add it to",
            choices: [
              { name: "Top picks", value: "top_picks" },
              { name: "Must have", value: "must_have" },
              { name: "Hi-Res", value: "hi_res" },
              { name: "Minigames", value: "minigame" },
            ],
          },
          { name: "post", type: 3, required: false, description: "The module's post link or id (leave empty inside the post)" },
          { name: "spot", type: 4, required: false, min_value: 1, max_value: 5, description: "Spot 1 to 5 (only for Top picks; leave empty for the next open spot)" },
        ],
      },
      {
        name: "remove",
        type: 1,
        description: "Remove a module from a store chart or collection (overrides its Discord flair too)",
        options: [
          {
            name: "list",
            type: 3,
            required: true,
            description: "Which chart to remove it from",
            choices: [
              { name: "Top picks", value: "top_picks" },
              { name: "Must have", value: "must_have" },
              { name: "Hi-Res", value: "hi_res" },
              { name: "Minigames", value: "minigame" },
            ],
          },
          { name: "post", type: 3, required: false, description: "The module's post link or id (leave empty inside the post)" },
        ],
      },
      {
        name: "review",
        type: 1,
        description: "Review every chart (Top picks, Popular, Must have, Hi-Res, Minigames)",
        options: [
          { name: "public", type: 5, required: false, description: "True to post the review in this channel for everyone" },
        ],
      },
      {
        name: "sync",
        type: 1,
        description: "Sync all modules and collections with Discord's current forum flairs right now",
      },
    ],
  },
  {
    name: "autoreply",
    group: "Auto replies",
    description: "Auto reply to a word or phrase, remove one, or list them all (mods and devs)",
    help: "`add` a trigger with up to 10 random replies (exact or anywhere); `remove` or `list` them (staff only).",
    takesMessage: false,
    options: [
      {
        name: "add",
        type: 1,
        description: "Answer a word or phrase whenever someone writes it",
        options: [
          { name: "trigger", type: 3, required: true, max_length: 100, description: "The word or phrase to answer" },
          { name: "reply", type: 3, required: true, max_length: 2000, description: "What I say back. Write \\n for a new line" },
          {
            name: "type",
            type: 3,
            required: true,
            description: "Exact: the message is just the trigger. Anywhere: the trigger is somewhere in it",
            choices: [
              { name: "Exact: \"want\" only", value: "exact" },
              { name: "Anywhere: \"i want this\" too", value: "anywhere" },
            ],
          },
          ...Array.from({ length: MaxReplies - 1 }, (_, i) => ({ name: `reply${i + 2}`, type: 3, required: false, max_length: 2000, description: "Another reply. With more than one, I pick one at random" })),
        ],
      },
      {
        name: "remove",
        type: 1,
        description: "Stop answering a trigger",
        options: [{ name: "trigger", type: 3, required: true, autocomplete: true, description: "The trigger to remove" }],
      },
      { name: "list", type: 1, description: "Show every auto reply" },
    ],
  },
  {
    name: "ban",
    aliases: ["b"],
    group: "Moderation",
    description: "Banning naughty peeps",
    help: "bans someone for a while or forever and DMs them why.",
    takesMessage: false,
    options: [
      { name: "user", type: 6, required: true, description: "Who to ban. Paste their user id if they already left" },
      { name: "duration", type: 3, required: true, max_length: 40, description: "How long: 30m, 2h, 3d, 1w, or forever" },
      { name: "reason", type: 3, required: true, max_length: 400, description: "Why. They see this in their DM" },
      {
        name: "deletemessage",
        type: 4,
        required: false,
        description: "Also delete what they sent recently",
        choices: [
          { name: "Don't delete any", value: 0 },
          { name: "Last hour", value: 3600 },
          { name: "Last 6 hours", value: 21600 },
          { name: "Last day", value: 86400 },
          { name: "Last 3 days", value: 259200 },
          { name: "Last week", value: 604800 },
        ],
      },
    ],
  },
  {
    name: "revokeban",
    aliases: ["uban", "unban", "ub"],
    group: "Moderation",
    description: "Let a banned peep back in, picked from the list of bans (mods)",
    help: "lifts a ban early.",
    takesMessage: false,
    options: [
      { name: "user", type: 3, required: true, autocomplete: true, description: "Who to let back in: pick from the list, or paste their id" },
      { name: "reason", type: 3, required: false, max_length: 400, description: "Optional: why, for the ban log" },
    ],
  },
  {
    name: "mute",
    aliases: ["m"],
    group: "Moderation",
    description: "Muting naughty peeps for a while (mods)",
    help: "times someone out for up to 28 days and DMs them why.",
    takesMessage: false,
    options: [
      { name: "user", type: 6, required: true, description: "Who to mute" },
      { name: "duration", type: 3, required: true, max_length: 40, description: "How long, up to 28 days: 10m, 1h, 1d" },
      { name: "reason", type: 3, required: true, max_length: 400, description: "Why. They see this in their DM" },
    ],
  },
  {
    name: "revokemute",
    aliases: ["umute", "unmute", "um"],
    group: "Moderation",
    description: "Let a muted peep talk again (mods)",
    help: "lifts a mute early.",
    takesMessage: false,
    options: [
      { name: "user", type: 6, required: true, description: "Who to unmute" },
      { name: "reason", type: 3, required: false, max_length: 400, description: "Optional: why, for the ban log" },
    ],
  },
  {
    name: "warn",
    aliases: ["w"],
    group: "Moderation",
    description: "Warn a naughty peep: 30m mute, 3d mute, 2w ban, 3h mute, then perma ban",
    help: "warns someone and DMs them; each warning steps up.",
    takesMessage: false,
    options: [
      { name: "user", type: 6, required: true, description: "Who to warn" },
      { name: "reason", type: 3, required: true, max_length: 400, description: "Why. They see this in their DM" },
    ],
  },
  {
    name: "warnings",
    group: "Moderation",
    description: "See someone's warnings (mods)",
    help: "lists someone's warnings.",
    takesMessage: false,
    options: [{ name: "user", type: 6, required: true, description: "Whose warnings" }],
  },
  {
    name: "revokewarn",
    aliases: ["uwarn", "unwarn", "uw"],
    group: "Moderation",
    description: "Take back one of someone's warnings, picked from a list (mods)",
    help: "takes back a warning.",
    takesMessage: false,
    options: [
      { name: "user", type: 6, required: true, description: "Whose warning" },
      { name: "warning", type: 4, required: false, min_value: 1, autocomplete: true, description: "Which one: pick from the list (leave empty for the latest)" },
    ],
  },
  {
    name: "lock",
    group: "Moderation",
    description: "Lock a channel so only staff can talk (mods)",
    help: "locks a channel so only staff can talk.",
    takesMessage: false,
    options: [
      { name: "channel", type: 7, required: false, channel_types: [0, 5, 15], description: "Optional: which channel (leave empty for this one)" },
      { name: "duration", type: 3, required: false, max_length: 40, description: "Optional: how long, like 30m or 2h (leave empty to lock until /unlock)" },
      { name: "reason", type: 3, required: false, max_length: 400, description: "Optional: why, shown in the channel" },
    ],
  },
  {
    name: "unlock",
    group: "Moderation",
    description: "Unlock a locked channel (mods)",
    help: "unlocks a channel.",
    takesMessage: false,
    options: [{ name: "channel", type: 7, required: false, channel_types: [0, 5, 15], description: "Optional: which channel (leave empty for this one)" }],
  },
  {
    name: "embed",
    group: "Moderation",
    description: "Post a card as the bot, with a title, text, a colour and a picture (mods)",
    help: "posts a card with a picture.",
    takesMessage: false,
    options: [
      { name: "title", type: 3, required: false, max_length: 256, description: "Optional: the card's title (leave title and text empty to write them in a box)" },
      { name: "text", type: 3, required: false, max_length: 4000, description: "Optional: what the card says, \\n for a new line" },
      { name: "image", type: 11, required: false, description: "Optional: a picture shown big on the card" },
      { name: "color", type: 3, required: false, max_length: 9, description: "Optional: a hex colour like #57F287 (green when empty)" },
      { name: "channel", type: 7, required: false, channel_types: [0, 5, 10, 11, 12], description: "Optional: where to post it (leave empty for this channel)" },
    ],
  },
  { name: "whatis", group: "Everything else", description: "What Mochy modules are, and how to make one", help: "links the module guide.", takesMessage: false },
  { name: "src", group: "Everything else", description: "Where this bot's code lives", help: "links this bot's code.", takesMessage: false },
  { name: "web", group: "Everything else", description: "Where to get Mochy for PC (Linux, Windows, macOS) or Android", help: "links mochy.fun, for PC and Android.", takesMessage: false },
  {
    name: "prefix",
    group: "Everything else",
    description: "Let commands run from a prefix too, like m!mute, or turn that off (mods and devs)",
    help: "turns m!commands on or off. Staff only.",
    takesMessage: false,
    options: [
      {
        name: "state",
        type: 3,
        required: false,
        description: "Turn prefix commands on or off",
        choices: [
          { name: "Enable", value: "enable" },
          { name: "Disable", value: "disable" },
        ],
      },
      { name: "set_to", type: 3, required: false, max_length: 5, description: "Optional: the prefix, like m! or ? (no spaces)" },
    ],
  },
  { name: "disgrace", group: "Everything else", description: "Watch the robot have a very bad day", help: "the robot's bad day.", takesMessage: false, ownerOnly: true },
  { name: "purge", group: "Everything else", description: "Take back every /disgrace message (mods and devs)", help: "deletes every /disgrace line. Staff only.", takesMessage: false },
  { name: "help", group: "Everything else", description: "What every command does", help: "shows this list.", takesMessage: false },
];

const AliasOf = new Map(CommandList.flatMap((c) => (c.aliases ?? []).map((alias) => [alias, c.name] as const)));

// the real name behind a short one, so /b runs /ban
export function commandNamed(name: string): string {
  return AliasOf.get(name) ?? name;
}

// discord's slash command payloads, shared by register.ts and the worker's own auto-sync; a short name is the same command again
export function commandPayloads() {
  return CommandList.flatMap((c) => [c, ...(c.aliases ?? []).map((alias) => ({ ...c, name: alias, description: `${c.description} (short for /${c.name})`.slice(0, 100) }))]).map((c) => ({
    type: 1,
    name: c.name,
    description: c.description,
    // "0" lets nobody but the owner and admins see it in the server; the worker still checks for the owner
    ...(c.ownerOnly ? { default_member_permissions: "0" } : {}),
    ...(c.options
      ? { options: c.options }
      : c.takesMessage
        ? { options: [{ name: "message", type: 3, required: true, description: "The message's link, or its id when you're in the post" }] }
        : {}),
  }));
}

// groups /help squeezes into one line, so the whole list still fits in one discord message
const FoldedGroups: Record<string, string> = {
  Moderation: "Mods only; junior mods ban only through /warn. Warnings go 30m mute, 3d mute, 2w ban, 3h mute, then perma ban. Shortcuts: /b, /m, /w, /ub, /um, /uw.",
};

// the commands under their groups, with how to point at a message and who may change a post
export function helpText(): string {
  const groups = [...new Set(CommandList.map((c) => c.group))];
  const sections = groups.map((group) => {
    const commands = CommandList.filter((c) => c.group === group && !c.ownerOnly);
    if (FoldedGroups[group]) return `**${group}**\n${commands.map((c) => `\`/${c.name}\``).join(", ")}. ${FoldedGroups[group]}`;
    const lines = commands.map((c) => `\`/${c.name}\` ${c.help}`);
    return [`**${group}**`, ...lines].join("\n");
  });
  return [
    "**Hep me Mochy**",
    "Module commands take a message: its link, or its id inside the post.",
    ...sections,
    "Only the post's author and mods can change a post; its title is the module's name in the store.",
  ].join("\n\n");
}

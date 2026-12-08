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
    help: "swaps in the .zip or .mochypck from a message. A picture next to it becomes the new banner.",
    takesMessage: true,
  },
  {
    name: "preview",
    group: "Changing a published module",
    description: "Set or add preview pictures on a module's store page",
    help: "uses a message's pictures (up to 8) as screenshots; set addimage to true to append instead of replacing.",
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
    help: "uses a message's first picture as the store page's banner.",
    takesMessage: true,
  },
  {
    name: "icon",
    group: "Changing a published module",
    description: "Set a module's icon in the store",
    help: "uses a message's first picture as the store icon, in place of the zip's own.",
    takesMessage: true,
  },
  {
    name: "unpublish",
    group: "Changing a published module",
    description: "Remove a published module from Mochy's store",
    help: "removes a post from the store and chart. Run inside the post, or pass its link or id.",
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
  { name: "whatis", group: "Everything else", description: "What Mochy modules are, and how to make one", help: "links the module guide.", takesMessage: false },
  { name: "src", group: "Everything else", description: "Where this bot's code lives", help: "links this bot's code.", takesMessage: false },
  { name: "disgrace", group: "Everything else", description: "Watch the robot have a very bad day", help: "the robot's bad day.", takesMessage: false, ownerOnly: true },
  { name: "purge", group: "Everything else", description: "Take back every /disgrace message (mods and devs)", help: "deletes every /disgrace line. Staff only.", takesMessage: false },
  { name: "help", group: "Everything else", description: "What every command does", help: "shows this list.", takesMessage: false },
];

// discord's slash command payloads, shared by register.ts and the worker's own auto-sync
export function commandPayloads() {
  return CommandList.map((c) => ({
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

// the commands under their groups, with how to point at a message and who may change a post
export function helpText(): string {
  const groups = [...new Set(CommandList.map((c) => c.group))];
  const sections = groups.map((group) => {
    const lines = CommandList.filter((c) => c.group === group && !c.ownerOnly).map((c) => `\`/${c.name}\` ${c.help}`);
    return [`**${group}**`, ...lines].join("\n");
  });
  return [
    "**Hep me Mochy**",
    "Every module command takes a message: paste its link (from the message's menu), or just its id when you're inside the post.",
    ...sections,
    "Only the post's author and mods can change a post, and the module's name in the store is the post's title.",
  ].join("\n\n");
}

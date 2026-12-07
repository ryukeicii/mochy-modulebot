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
    help: "puts your module (.zip or .mochypck) in the store from a message with a picture and description, plus an optional file message or module link.",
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
    help: "the same, for a module people add by link (a GitHub project or a module's address). The message needs the link and a picture, and updates come from that link.",
    takesMessage: true,
  },
  {
    name: "publishweb",
    group: "Publishing",
    description: "Publish a module as a web page the store opens: a message with the page's link and a picture",
    help: "the same, for a module that lives on a web page. The message needs the page's link and a picture, and the store's button opens it.",
    takesMessage: true,
  },
  {
    name: "modulepack",
    group: "Publishing",
    description: "Publish a pack of modules: a message with their .zip/.mochypck files or links and a picture",
    help: "the same, for a pack: a message with several .zip / .mochypck files and links (GitHub and the like), and a picture. People add each one on its own from the pack's page.",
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
    description: "Put a module at a spot from 1 to 5 in Best from community (chart keepers and admins)",
    help: "puts a module's post at a spot from 1 to 5 in Best from community, at the top of the store. Write clear instead of a post to empty a spot. Only the chart keepers and the server's admins can use it.",
    takesMessage: false,
    options: [
      { name: "lvl", type: 4, required: true, min_value: 1, max_value: 5, description: "The spot, from 1 at the top to 5" },
      { name: "post", type: 3, required: true, description: "The module's post: its link or id, or clear to empty the spot" },
    ],
  },
  {
    name: "autoreply",
    group: "Auto replies",
    description: "Auto reply to a word or phrase, remove one, or list them all (mods and devs)",
    help: "`add` a trigger and up to 10 replies (I pick one at random), exact or anywhere in a message; `remove` or `list` them. Mods, devs and admins only.",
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

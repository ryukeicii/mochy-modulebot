// /description: changes the words on a module's store page, typed in the command or in a box that opens with the old ones filled in

import type { Interaction, Outcome } from "./commands.ts";
import { bot, type Thread } from "./discord.ts";
import { forumsOf, type Env } from "./env.ts";
import { refreshPost } from "./feed.ts";
import { loadListing, MaxDescription, saveListing, type Listing } from "./listing.ts";
import { mayChangePost } from "./permissions.ts";
import { cleanTitle, postIdFrom } from "./posts.ts";

const BoxPrefix = "description:";
const BoxField = "text";

export interface DescriptionBox {
  custom_id: string;
  title: string;
  components: unknown[];
}

interface Editable {
  thread: Thread;
  listing: Listing;
}

// without any words the command opens the box instead, and a box has to be discord's first answer
export function wantsBox(event: Interaction): boolean {
  return !option(event, "text");
}

export function isDescriptionBox(event: Interaction): boolean {
  return event.data?.custom_id?.startsWith(BoxPrefix) ?? false;
}

export async function descriptionCommand(event: Interaction, env: Env): Promise<Outcome> {
  const found = await editablePost(event, env, option(event, "post"));
  if (typeof found === "string") return { text: found };
  return saveDescription(env, found, option(event, "text").replace(/\\n/g, "\n"));
}

// the box comes back within discord's 3 seconds, so this only reads the post and its listing
export async function descriptionBox(event: Interaction, env: Env): Promise<DescriptionBox | string> {
  const found = await editablePost(event, env, option(event, "post"));
  if (typeof found === "string") return found;
  const current = found.listing.description.slice(0, MaxDescription);
  return {
    custom_id: `${BoxPrefix}${found.thread.id}`,
    title: "Edit the store description",
    components: [{
      type: 1,
      components: [{
        type: 4,
        custom_id: BoxField,
        style: 2,
        label: "What people read on its store page",
        placeholder: "Leave it empty to use the module's own description",
        required: false,
        max_length: MaxDescription,
        ...(current ? { value: current } : {}),
      }],
    }],
  };
}

// the same checks again, since the post could have changed while the box was open
export async function descriptionFromBox(event: Interaction, env: Env): Promise<Outcome> {
  const postId = event.data?.custom_id?.slice(BoxPrefix.length) ?? "";
  const found = await editablePost(event, env, postId);
  if (typeof found === "string") return { text: found };
  return saveDescription(env, found, boxValue(event));
}

// empty, or "clear", hands the store back the module's own description
async function saveDescription(env: Env, { thread, listing }: Editable, words: string): Promise<Outcome> {
  const typed = words.trim().slice(0, MaxDescription);
  const cleared = !typed || /^(clear|none|-)$/i.test(typed);
  await saveListing(env, thread.id, { ...listing, description: cleared ? "" : typed });
  const module = await refreshPost(env, thread);
  const name = module?.name ?? cleanTitle(thread.name);
  return { text: cleared ? `Cleared the store description for **${name}**.` : `New description for **${name}**.`, done: true };
}

async function editablePost(event: Interaction, env: Env, input: string): Promise<Editable | string> {
  const postId = postIdFrom(input, event.channel_id);
  if (!postId) return "Run this inside a module post, or pass the post's link or id.";
  const thread = await bot<Thread>(env, `/channels/${postId}`).catch(() => null);
  if (!thread || !forumsOf(env).some((f) => f.id === thread.parent_id)) return "That isn't a module post.";
  if (!mayChangePost(event.member, thread.owner_id)) return "Only the person who made this post can change it.";
  const listing = await loadListing(env, thread.id);
  if (!listing) return "This post isn't in the store yet. Run /publish on it first.";
  return { thread, listing };
}

function option(event: Interaction, name: string): string {
  return String(event.data?.options?.find((o) => o.name === name)?.value ?? "").trim();
}

// discord nests the typed words in rows, or in a label on newer clients; /embed's box reads its fields the same way
export function boxValue(event: Interaction, field = BoxField): string {
  for (const row of event.data?.components ?? []) {
    for (const input of [...(row.components ?? []), ...(row.component ? [row.component] : [])]) {
      if (input.custom_id === field) return input.value ?? "";
    }
  }
  return "";
}

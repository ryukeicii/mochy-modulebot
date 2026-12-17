// /embed: mods post a card as the bot, with a title, words, a colour and a picture sent with the command; without any words it opens a box to write them in

import type { Interaction, Outcome } from "./commands.ts";
import { boxValue, type DescriptionBox } from "./description.ts";
import { botUpload, botWrite, DiscordError } from "./discord.ts";
import { modRolesOf, type Env } from "./env.ts";
import { isImage } from "./listing.ts";
import { NotStaff } from "./moderation.ts";
import { isStaff } from "./permissions.ts";
import { deleteKey, getJson, putJson } from "./store.ts";

const BoxPrefix = "embed:";
const TitleField = "title";
const TextField = "text";
// discord's card allows a 256 character title and 4096 of text; a box field holds 4000 at most
export const MaxTitle = 256;
export const MaxText = 4000;
// boosted servers take bigger files, 10 MB goes through anywhere
const MaxPictureBytes = 10 * 1024 * 1024;
// the box's picture and channel wait this long, so a box closed without sending doesn't leave them around
const BoxSeconds = 15 * 60;
// the same green as the publish cards
const DefaultColor = 0x57f287;

interface Picture {
  url: string;
  filename: string;
  type: string;
  size: number;
}

interface Draft {
  channelId: string;
  color: number;
  picture: Picture | null;
  title: string;
  text: string;
}

interface Sent {
  id: string;
  channel_id: string;
}

// without a title or words the command opens the box instead, and a box has to be discord's first answer
export function wantsEmbedBox(event: Interaction): boolean {
  return !option(event, "title") && !option(event, "text");
}

export function isEmbedBox(event: Interaction): boolean {
  return event.data?.custom_id?.startsWith(BoxPrefix) ?? false;
}

export async function embedCommand(event: Interaction, env: Env): Promise<Outcome> {
  if (!isStaff(event.member, modRolesOf(env))) return { text: NotStaff };
  const draft = draftFrom(event);
  if (typeof draft === "string") return { text: draft };
  return post(env, draft);
}

// the picture and channel are kept for the box's answer, which only carries the typed words; this has to come back within discord's 3 seconds
export async function embedBox(event: Interaction, env: Env): Promise<DescriptionBox | string> {
  if (!isStaff(event.member, modRolesOf(env))) return NotStaff;
  const draft = draftFrom(event);
  if (typeof draft === "string") return draft;
  const key = event.id ?? crypto.randomUUID();
  await putJson(env, `embedbox:${key}`, draft, BoxSeconds);
  return {
    custom_id: `${BoxPrefix}${key}`,
    title: "Write the card",
    components: [
      { type: 1, components: [{ type: 4, custom_id: TitleField, style: 1, label: "Title", required: false, max_length: MaxTitle }] },
      { type: 1, components: [{ type: 4, custom_id: TextField, style: 2, label: "Text", placeholder: "What the card says", required: false, max_length: MaxText }] },
    ],
  };
}

// checked again, since roles could have changed while the box was open
export async function embedFromBox(event: Interaction, env: Env): Promise<Outcome> {
  if (!isStaff(event.member, modRolesOf(env))) return { text: NotStaff };
  const key = `embedbox:${event.data?.custom_id?.slice(BoxPrefix.length) ?? ""}`;
  const draft = await getJson<Draft>(env, key);
  if (!draft) return { text: "That box was open too long. Run /embed again." };
  await deleteKey(env, key);
  return post(env, { ...draft, title: boxValue(event, TitleField).trim(), text: boxValue(event, TextField).trim() });
}

function draftFrom(event: Interaction): Draft | string {
  const color = parseColor(option(event, "color"));
  if (color === null) return "I couldn't read that colour. Use a hex code like #57F287.";
  const picture = pictureFrom(event);
  if (typeof picture === "string") return picture;
  const channelId = option(event, "channel") || event.channel_id || "";
  if (!channelId) return "Run this in a channel, or pick one.";
  return { channelId, color, picture, title: option(event, "title"), text: option(event, "text").replace(/\\n/g, "\n") };
}

function pictureFrom(event: Interaction): Picture | null | string {
  const id = option(event, "image");
  if (!id) return null;
  const file = event.data?.resolved?.attachments?.[id];
  if (!file) return "I couldn't find that picture. Try sending it again.";
  if (!isImage(file)) return "That file isn't a picture. Send a PNG, JPG, GIF or WebP.";
  if (file.size > MaxPictureBytes) return "That picture is over 10 MB. Try a smaller one.";
  const type = file.content_type ?? "image/png";
  return { url: file.url, filename: cleanFileName(file.filename, type), type, size: file.size };
}

// the picture goes up with the message instead of being linked, since a slash command's upload link stops working after a while
async function post(env: Env, draft: Draft): Promise<Outcome> {
  const title = draft.title.slice(0, MaxTitle);
  const text = draft.text.slice(0, MaxText);
  if (!title && !text && !draft.picture) return { text: "Write a title or some text for the card, or send a picture." };
  const card = {
    color: draft.color,
    ...(title ? { title } : {}),
    ...(text ? { description: text } : {}),
    ...(draft.picture ? { image: { url: `attachment://${draft.picture.filename}` } } : {}),
  };
  const path = `/channels/${draft.channelId}/messages`;
  let sent: Sent;
  try {
    if (draft.picture) {
      const download = await fetch(draft.picture.url);
      if (!download.ok) return { text: "I couldn't get that picture from Discord. Try sending it again." };
      const bytes = await download.arrayBuffer();
      sent = await botUpload<Sent>(env, path, { embeds: [card] }, [{ name: draft.picture.filename, type: draft.picture.type, bytes }]);
    } else {
      sent = await botWrite<Sent>(env, "POST", path, { embeds: [card], allowed_mentions: { parse: [] } });
    }
  } catch (e) {
    console.log(`couldn't post an embed in ${draft.channelId}: ${(e as Error).message}`);
    if (e instanceof DiscordError && (e.status === 403 || e.status === 404)) {
      return { text: `I can't post in <#${draft.channelId}>. I need to see it and be able to send messages, embed links and attach files there.` };
    }
    return { text: "Something went wrong posting the card. Try again in a minute." };
  }
  return { text: `Posted it in <#${sent.channel_id}>: https://discord.com/channels/${env.GUILD_ID}/${sent.channel_id}/${sent.id}` };
}

// #57f287, 57F287, 0x57f287 or a short #5f8
export function parseColor(input: string): number | null {
  if (!input) return DefaultColor;
  const hex = input.trim().match(/^(?:#|0x)?([0-9a-f]{6}|[0-9a-f]{3})$/i)?.[1];
  if (!hex) return null;
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
  return parseInt(full, 16);
}

// attachment:// only finds a plain name, so spaces and odd letters go and a name without its ending gets one from its type
export function cleanFileName(name: string, type: string): string {
  const cleaned = name.replace(/[^\w.-]+/g, "_").replace(/^[._]+/, "").slice(-80);
  if (/\.[a-z0-9]{2,5}$/i.test(cleaned)) return cleaned;
  const ending = type.split("/")[1]?.replace("jpeg", "jpg").replace(/[^a-z0-9]/gi, "") || "png";
  return `${cleaned || "picture"}.${ending}`;
}

function option(event: Interaction, name: string): string {
  return String(event.data?.options?.find((o) => o.name === name)?.value ?? "").trim();
}

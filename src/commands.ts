// the module commands: /publish, /publishlink, /publishweb and /modulepack put a post in the store, /update swaps its zip, /unpublish removes it, /preview, /banner and /icon set its store page's pictures and /description its words

import { attachmentsOf, bot, botWrite, looksHidden, textOf, type Attachment, type Message, type Thread } from "./discord.ts";
import { forumsOf, type Env } from "./env.ts";
import { buildIndex, isZip, loadIndex, MaxZipBytes, pickZip, refreshPost, removePost, type FeedModule } from "./feed.ts";
import { cleanTitle, postIdFrom } from "./posts.ts";
import {
  ChartSize,
  CollectionKeys,
  CollectionLabels,
  loadChart,
  loadCollections,
  removeFromAllCharts,
  resolveCollectionEntries,
  saveChart,
  saveCollections,
  type CollectionKey,
} from "./chart.ts";
import { flushDownloads, loadDownloadCounts } from "./downloads.ts";
import { deleteListing, dropPictures, isImage, loadListing, MaxDescription, MaxPictureBytes, MaxPreviews, picturesOf, savePicture, saveListing, type Install, type Listing, type PackItem } from "./listing.ts";
import { putBlob } from "./store.ts";
import { isStaff, mayChangePost } from "./permissions.ts";
import { downloadModuleZip } from "./zip.ts";
import { autoReplyCommand } from "./autoreply.ts";
import { prefixCommand } from "./prefix.ts";
import { lockCommand, unlockCommand } from "./lock.ts";
import { banCommand, muteCommand, warnCommand, warningsCommand } from "./moderation.ts";
import { revokeBanCommand, revokeMuteCommand, revokeWarnCommand } from "./revoke.ts";
import { publishedCard, updatedCard } from "./announce.ts";
import { descriptionCommand } from "./description.ts";
import { embedCommand } from "./embed.ts";

// a pack reads every archive in one go, so it stays small enough to finish well inside a worker's limits
const MaxPackItems = 10;

const NotAModule = "That file isn't a module I can read. A .zip needs a manifest.json, a .mochypck needs a valid pack header, and it has to be under 40 MB.";
const NotPublished = "This post isn't in the store yet. Run /publish on it first.";
const NoPictures = "That message has no pictures.";

export interface Interaction {
  type: number;
  id?: string;
  application_id: string;
  token: string;
  channel_id?: string;
  message?: { id: string; flags?: number };
  data?: { name?: string; custom_id?: string; options?: InteractionOption[]; resolved?: Resolved; components?: BoxRow[] };
  member?: { user: { id: string; username?: string; global_name?: string | null }; nick?: string | null; permissions: string; roles?: string[] };
}

// the people a user option points at, members only for those still in the server, and the files sent with a command
export interface Resolved {
  users?: Record<string, { id: string; username: string; global_name?: string | null; avatar?: string | null }>;
  members?: Record<string, { roles: string[]; nick?: string | null; communication_disabled_until?: string | null }>;
  attachments?: Record<string, Attachment>;
}

// what a submitted box sends back: rows of inputs, or a label around one
export interface BoxRow {
  components?: Array<{ custom_id: string; value?: string }>;
  component?: { custom_id: string; value?: string };
}

// a subcommand carries its own options; focused marks what someone is typing into for autocomplete
export interface InteractionOption {
  name: string;
  value?: string | number | boolean;
  focused?: boolean;
  options?: InteractionOption[];
}

// done ones go out as a public message in the post; a note is extra for whoever ran it
export interface Outcome {
  text: string;
  // a done command's public message as a card instead of plain words
  embed?: unknown;
  // action rows (buttons) attached to a prompt/confirmation answer
  components?: unknown[];
  done?: boolean;
  note?: string;
}

interface Target {
  thread: Thread;
  message: Message;
  userId: string;
}

type Run = (target: Target, env: Env) => Promise<Outcome>;

export const Commands: Record<string, (event: Interaction, env: Env) => Promise<Outcome>> = {
  publish: (event, env) => withTarget(event, env, (target) => publish(target, env, option(event, "module"))),
  publishlink: (event, env) => withTarget(event, env, (target) => publishLinked(target, env, "link", option(event, "module"))),
  publishweb: (event, env) => withTarget(event, env, (target) => publishLinked(target, env, "web", option(event, "module"))),
  modulepack: (event, env) => withTarget(event, env, (target) => modulePack(target, env, option(event, "module"))),
  update: (event, env) => withTarget(event, env, update),
  preview: (event, env) => withTarget(event, env, (target) => preview(target, env, boolOption(event, "addimage"))),
  banner: (event, env) => withTarget(event, env, (target) => onePicture(target, env, "banner")),
  icon: (event, env) => withTarget(event, env, (target) => onePicture(target, env, "icon")),
  description: descriptionCommand,
  unpublish,
  setchart: setChart,
  chart: chartCommand,
  autoreply: autoReplyCommand,
  ban: banCommand,
  revokeban: revokeBanCommand,
  mute: muteCommand,
  revokemute: revokeMuteCommand,
  warn: warnCommand,
  warnings: warningsCommand,
  revokewarn: revokeWarnCommand,
  lock: lockCommand,
  unlock: unlockCommand,
  embed: embedCommand,
  prefix: prefixCommand,
};

function option(event: Interaction, name: string): string {
  return String(event.data?.options?.find((o) => o.name === name)?.value ?? "").trim();
}

function boolOption(event: Interaction, name: string): boolean {
  const value = event.data?.options?.find((o) => o.name === name)?.value;
  return value === true || value === "true";
}

async function withTarget(event: Interaction, env: Env, run: Run): Promise<Outcome> {
  const target = await findTarget(event, env);
  return typeof target === "string" ? { text: target } : run(target, env);
}

// the message a command points at, once it's known to be in a module post the person may change
async function findTarget(event: Interaction, env: Env): Promise<Target | string> {
  const userId = event.member?.user.id;
  const where = messageFrom(option(event, "message"), event.channel_id);
  if (!userId || !where) return "Give me the message: copy its link, or its id when you're in the post.";
  const thread = await bot<Thread>(env, `/channels/${where.channel}`).catch(() => null);
  if (!thread || !forumsOf(env).some((f) => f.id === thread.parent_id)) return "That message isn't in a module post.";
  if (!mayChangePost(event.member, thread.owner_id)) return "Only the person who made this post can change it.";
  const message = await bot<Message>(env, `/channels/${thread.id}/messages/${where.message}`).catch(() => null);
  if (!message) return "I couldn't find that message.";
  if (looksHidden(message)) return "I can't see what's in messages right now. Turn on Message Content Intent for the bot in the Developer Portal (Bot page), then try again.";
  return { thread, message, userId };
}

// a message link names its post and message, a post link means its starter message (same id in discord forums), and a bare id means a message in the post the command was run in
function messageFrom(input: string, here: string | undefined): { channel: string; message: string } | null {
  const trimmed = input.trim();
  const link = trimmed.match(/discord(?:app)?\.com\/channels\/\d+\/(\d+)\/(\d+)/);
  if (link) return { channel: link[1], message: link[2] };
  const post = trimmed.match(/discord(?:app)?\.com\/channels\/\d+\/(\d+)/);
  if (post) return { channel: post[1], message: post[1] };
  if (/^\d+$/.test(trimmed) && here) return { channel: here, message: trimmed };
  return null;
}

async function publish({ thread, message, userId }: Target, env: Env, sourceInput = ""): Promise<Outcome> {
  const source = sourceInput.trim();
  if (source) {
    const ref = messageFrom(source, thread.id);
    if (ref) {
      if (ref.channel !== thread.id) return { text: "That module message is in a different post." };
      const sourceMessage = ref.message === message.id ? message : await bot<Message>(env, `/channels/${thread.id}/messages/${ref.message}`).catch(() => null);
      if (!sourceMessage) return { text: "I couldn't find that module message." };
      if (looksHidden(sourceMessage)) return { text: "I can't see what's in messages right now. Turn on Message Content Intent for the bot in the Developer Portal (Bot page), then try again." };
      const msgAttachments = attachmentsOf(message);
      const srcAttachments = attachmentsOf(sourceMessage);
      const banner = msgAttachments.find(isImage) ?? srcAttachments.find(isImage);
      if (!banner) return { text: "To publish, at least one of the messages needs a picture for the store banner." };
      if (tooBig(banner)) return { text: tooBigText(banner) };
      if (srcAttachments.some(isZip)) {
        return publishZip(thread, message, sourceMessage, banner, userId, env);
      }
      const srcLink = firstLink(textOf(sourceMessage));
      if (srcLink) {
        return publishWithLink(thread, message, banner, srcLink, userId, env, "link");
      }
      // also accept swapped order where the first message holds the zip/link and the second holds the banner
      if (msgAttachments.some(isZip)) {
        return publishZip(thread, message, message, banner, userId, env);
      }
      const msgLink = firstLink(textOf(message));
      if (msgLink) {
        return publishWithLink(thread, message, banner, msgLink, userId, env, "link");
      }
      return { text: `I couldn't find a .zip, .mochypck, or module link on that second message (${describeMessage(sourceMessage)}).` };
    }
    const link = firstLink(source);
    if (link) {
      const host = new URL(link).hostname.toLowerCase();
      if (host === "cdn.discordapp.com" || host === "media.discordapp.net") {
        return { text: "Discord file links expire after a day — pass the message's link or id instead so the store can always fetch a fresh copy." };
      }
      const banner = attachmentsOf(message).find(isImage);
      if (!banner) return { text: "To publish, point me at a message with at least one picture for the store banner." };
      if (tooBig(banner)) return { text: tooBigText(banner) };
      return publishWithLink(thread, message, banner, link, userId, env, "link");
    }
    return { text: "Give me a message link/id with the .zip or .mochypck, or a https:// module link (GitHub and the like)." };
  }
  const msgAttachments = attachmentsOf(message);
  const pictures = msgAttachments.filter(isImage);
  if (!msgAttachments.some(isZip) || !pictures.length) {
    return { text: "To publish, point me at a message with the module's .zip or .mochypck and at least one picture of it. The first picture becomes the store banner." };
  }
  if (tooBig(pictures[0])) return { text: tooBigText(pictures[0]) };
  return publishZip(thread, message, message, pictures[0], userId, env);
}

async function publishZip(thread: Thread, infoMessage: Message, zipMessage: Message, banner: Attachment, userId: string, env: Env): Promise<Outcome> {
  const read = await pickZip(env, thread, zipMessage);
  if (!read) return { text: NotAModule };
  const old = await loadListing(env, thread.id);
  const listing: Listing = {
    install: "zip",
    link: null,
    author: null,
    publisher: userId,
    description: infoMessage.content.trim().slice(0, MaxDescription) || zipMessage.content.trim().slice(0, MaxDescription) || old?.description || "",
    banner: await savePicture(env, thread.id, banner),
    previews: old?.previews ?? [],
    icon: old?.icon ?? null,
    publishedAt: old?.publishedAt ?? Date.now(),
  };
  await changeListing(env, thread.id, old, listing);
  const module = await refreshPost(env, thread, read);
  const name = nameOf(module, thread);
  return { text: `Published **${name}**${read.version ? ` ${read.version}` : ""}.`, embed: publishedCard(env, thread.id, name, module, listing, userId), done: true, note: await giveRole(env, thread.owner_id) };
}

// a module published with a link and a picture (on one message, or split across two); the store adds it from the link, or opens the page for a web one
async function publishLinked({ thread, message, userId }: Target, env: Env, install: Install, extraInput = ""): Promise<Outcome> {
  let other: Message | null = null;
  if (extraInput.trim()) {
    const ref = messageFrom(extraInput, thread.id);
    if (!ref || ref.channel !== thread.id) return { text: "That second message isn't in this post." };
    other = ref.message === message.id ? message : await bot<Message>(env, `/channels/${thread.id}/messages/${ref.message}`).catch(() => null);
    if (!other) return { text: "I couldn't find that second message." };
    if (looksHidden(other)) return { text: "I can't see what's in messages right now. Turn on Message Content Intent for the bot in the Developer Portal (Bot page), then try again." };
  }
  const link = firstLink(textOf(message)) ?? (other ? firstLink(textOf(other)) : null);
  const banner = attachmentsOf(message).find(isImage) ?? (other ? attachmentsOf(other).find(isImage) : undefined);
  if (!link || !banner) {
    const what = install === "link" ? "the module's link (a GitHub project or a module's address)" : "the web page's link";
    return { text: `To publish this way, point me at a message with ${what} and at least one picture. The first picture becomes the store banner.` };
  }
  if (tooBig(banner)) return { text: tooBigText(banner) };
  const infoMessage = message.content.trim() ? message : other ?? message;
  return publishWithLink(thread, infoMessage, banner, link, userId, env, install);
}

async function publishWithLink(thread: Thread, message: Message, banner: Attachment, link: string, userId: string, env: Env, install: Install): Promise<Outcome> {
  const old = await loadListing(env, thread.id);
  const words = message.content.replace(`<${link}>`, "").replace(link, "").replace(/ {2,}/g, " ").trim();
  const listing: Listing = {
    install,
    link,
    author: message.author.global_name ?? message.author.username,
    publisher: userId,
    description: words.slice(0, MaxDescription) || old?.description || "",
    banner: await savePicture(env, thread.id, banner),
    previews: old?.previews ?? [],
    icon: old?.icon ?? null,
    publishedAt: old?.publishedAt ?? Date.now(),
    updatedAt: Date.now(),
  };
  await changeListing(env, thread.id, old, listing);
  const module = await refreshPost(env, thread);
  const name = nameOf(module, thread);
  const how = install === "link" ? "added from its link" : "a web page";
  return { text: `Published **${name}**, ${how}.`, embed: publishedCard(env, thread.id, name, module, listing, userId), done: true, note: await giveRole(env, thread.owner_id) };
}

// the first web address in a message, including bare github.com links, without brackets or trailing punctuation
export function firstLink(content: string): string | null {
  for (const match of content.matchAll(/https?:\/\/[^\s<>()*`"']+/gi)) {
    const clean = match[0].replace(/^http:\/\//i, "https://").replace(/[.,!?;:]+$/, "");
    // skip discord channel/message links when scanning for a module address
    if (/^https:\/\/(?:www\.)?discord(?:app)?\.com\/channels\//i.test(clean)) continue;
    return clean;
  }
  const bareGithub = content.match(/(?:^|[\s<(])((?:www\.)?github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[^\s<>()*`"']*)?)/i);
  if (bareGithub) return `https://${bareGithub[1].replace(/^www\./i, "").replace(/[.,!?;:]+$/, "")}`;
  return null;
}

// short summary of what discord returned on a message when no zip or link was found
function describeMessage(message: Message): string {
  const files = attachmentsOf(message);
  const parts: string[] = [];
  if (files.length) parts.push(`files: ${files.map((f) => f.filename).slice(0, 3).join(", ")}`);
  else parts.push("no files");
  if (!message.content.trim()) parts.push("no text");
  else parts.push("no https:// link in text");
  if (message.embeds?.length) parts.push(`${message.embeds.length} embed${message.embeds.length === 1 ? "" : "s"}`);
  return parts.join(", ");
}

async function update({ thread, message }: Target, env: Env): Promise<Outcome> {
  const old = await loadListing(env, thread.id);
  if (!old) return { text: NotPublished };
  if (old.install === "link" || old.install === "web") {
    return { text: "This one is published as a link, so there's no archive to swap. Run /publishlink or /publishweb again to change its link, or /publish to switch it to a .zip or .mochypck." };
  }
  if (old.install === "pack") return { text: "This one is a pack. Run /modulepack again with its new files and links." };
  const files = attachmentsOf(message);
  if (!files.some(isZip)) return { text: "I couldn't find a .zip or .mochypck on that message." };
  const picture = files.find(isImage);
  if (picture && tooBig(picture)) return { text: tooBigText(picture) };
  const oldVersion = (await loadIndex(env))?.modules.find((m) => m.id === thread.id)?.version ?? null;
  const read = await pickZip(env, thread, message);
  if (!read) return { text: NotAModule };
  // a picture next to the new zip becomes the banner
  const listing = picture ? { ...old, banner: await savePicture(env, thread.id, picture) } : old;
  if (picture) await changeListing(env, thread.id, old, listing);
  const module = await refreshPost(env, thread, read);
  const name = nameOf(module, thread);
  return { text: `Updated **${name}**${read.version ? ` to ${read.version}` : ""}.`, embed: updatedCard(env, thread.id, name, module, listing, oldVersion), done: true };
}

async function preview({ thread, message }: Target, env: Env, addImage = false): Promise<Outcome> {
  const old = await loadListing(env, thread.id);
  if (!old) return { text: NotPublished };
  const allPictures = attachmentsOf(message).filter(isImage);
  if (!allPictures.length) return { text: NoPictures };
  if (addImage) {
    const room = MaxPreviews - old.previews.length;
    if (room <= 0) return { text: `**${cleanTitle(thread.name)}** already has the maximum of ${MaxPreviews} previews.` };
    const existingIds = new Set(old.previews.map((p) => p.id));
    const pictures = allPictures.filter((p) => !existingIds.has(p.id)).slice(0, room);
    if (!pictures.length) return { text: "Those pictures are already in the previews." };
    const big = pictures.find(tooBig);
    if (big) return { text: tooBigText(big) };
    const added = [];
    for (const picture of pictures) added.push(await savePicture(env, thread.id, picture));
    const previews = [...old.previews, ...added];
    await changeListing(env, thread.id, old, { ...old, previews });
    const module = await refreshPost(env, thread);
    const label = added.length === 1 ? "1 preview" : `${added.length} previews`;
    return { text: `Added ${label} to **${nameOf(module, thread)}** (${previews.length} total).`, done: true };
  }
  const pictures = allPictures.slice(0, MaxPreviews);
  const big = pictures.find(tooBig);
  if (big) return { text: tooBigText(big) };
  const previews = [];
  for (const picture of pictures) previews.push(await savePicture(env, thread.id, picture));
  await changeListing(env, thread.id, old, { ...old, previews });
  const module = await refreshPost(env, thread);
  const count = previews.length === 1 ? "a new preview" : `${previews.length} new previews`;
  return { text: `**${nameOf(module, thread)}** has ${count}.`, done: true };
}

async function onePicture({ thread, message }: Target, env: Env, part: "banner" | "icon"): Promise<Outcome> {
  const old = await loadListing(env, thread.id);
  if (!old) return { text: NotPublished };
  const picture = message.attachments.find(isImage);
  if (!picture) return { text: NoPictures };
  if (tooBig(picture)) return { text: tooBigText(picture) };
  await changeListing(env, thread.id, old, { ...old, [part]: await savePicture(env, thread.id, picture) });
  const module = await refreshPost(env, thread);
  return { text: `New ${part} for **${nameOf(module, thread)}**.`, done: true };
}

// takes a post off the store, clears its stored pictures, and vacates any chart spot it held
async function unpublish(event: Interaction, env: Env): Promise<Outcome> {
  const userId = event.member?.user.id;
  const input = option(event, "post");
  const postId = postIdFrom(input, event.channel_id);
  if (!userId || !postId) return { text: "Run this inside a module post, or pass the post's link or id." };
  const thread = await bot<Thread>(env, `/channels/${postId}`).catch(() => null);
  if (!thread || !forumsOf(env).some((f) => f.id === thread.parent_id)) return { text: "That isn't a module post." };
  if (!mayChangePost(event.member, thread.owner_id)) return { text: "Only the person who made this post can remove it." };
  const old = await loadListing(env, thread.id);
  if (!old) return { text: NotPublished };
  await deleteListing(env, thread.id);
  await dropPictures(env, thread.id, picturesOf(old), []);
  await removePost(env, thread.id);
  await removeFromAllCharts(env, thread.id);
  return { text: `Unpublished **${cleanTitle(thread.name)}**. It's off the store now.`, done: true };
}

// anyone with a chart role, the server's owner and its admins put a published post at one of the five spots of "top picks"
async function setChart(event: Interaction, env: Env): Promise<Outcome> {
  if (!isStaff(event.member, env.CHART_ROLES)) return { text: "Only the chart keepers and the server's admins can change the chart." };
  const spot = Number(option(event, "lvl"));
  if (!Number.isInteger(spot) || spot < 1 || spot > ChartSize) return { text: `Pick a spot from 1 to ${ChartSize}.` };
  const input = option(event, "post");
  const chart = await loadChart(env);
  if (/^(clear|none|-)$/i.test(input)) {
    chart[spot - 1] = null;
    await saveChart(env, chart);
    return { text: `Spot ${spot} on the chart is empty now.`, done: true };
  }
  const resolved = await resolvePublishedPost(input, event.channel_id, env);
  if (typeof resolved === "string") return { text: resolved };
  // a module sits on the chart once, so putting it somewhere new clears its old spot
  const next = chart.map((id) => (id === resolved.id ? null : id));
  next[spot - 1] = resolved.id;
  await saveChart(env, next);
  return { text: `**${cleanTitle(resolved.name)}** is #${spot} on the chart.`, done: true };
}

// /chart add, remove, review and sync: mod-only controls for top picks, must have, hi-res, minigames and discord flair syncing
async function chartCommand(event: Interaction, env: Env): Promise<Outcome> {
  if (!isStaff(event.member, env.CHART_ROLES)) return { text: "Only mods, devs and the server's admins can manage store charts." };
  const sub = event.data?.options?.[0];
  const subVal = (name: string) => String(sub?.options?.find((o) => o.name === name)?.value ?? "").trim();
  const subBool = (name: string) => {
    const v = sub?.options?.find((o) => o.name === name)?.value;
    return v === true || v === "true";
  };
  if (sub?.name === "review") return reviewCharts(env, subBool("public"));
  if (sub?.name === "sync") return syncFlairsNow(env);

  const list = subVal("list");
  const postInput = subVal("post");
  const resolved = await resolvePublishedPost(postInput, event.channel_id, env);
  if (typeof resolved === "string") return { text: resolved };

  if (list === "top_picks") {
    const chart = await loadChart(env);
    if (sub?.name === "remove") {
      if (!chart.includes(resolved.id)) return { text: `**${cleanTitle(resolved.name)}** isn't on Top picks.` };
      await saveChart(env, chart.map((id) => (id === resolved.id ? null : id)));
      return { text: `Removed **${cleanTitle(resolved.name)}** from Top picks.`, done: true };
    }
    const rawSpot = subVal("spot");
    const spot = rawSpot ? Number(rawSpot) : (chart.findIndex((id) => id === null) + 1);
    if (!Number.isInteger(spot) || spot < 1 || spot > ChartSize) {
      return { text: `Top picks is full (all ${ChartSize} spots are taken). Pass a \`spot\` from 1 to ${ChartSize} to replace one.` };
    }
    const next = chart.map((id) => (id === resolved.id ? null : id));
    next[spot - 1] = resolved.id;
    await saveChart(env, next);
    return { text: `Added **${cleanTitle(resolved.name)}** to **Top picks** at #${spot}.`, done: true };
  }

  if (!isCollectionKey(list)) return { text: "Pick a chart: Top picks, Must have, Hi-Res or Minigames." };
  const label = CollectionLabels[list];
  const collections = await loadCollections(env);
  const current = collections[list];
  if (sub?.name === "add") {
    const removed = current.removed.filter((id) => id !== resolved.id);
    const added = current.added.includes(resolved.id) ? current.added : [...current.added, resolved.id];
    collections[list] = { added, removed };
    await saveCollections(env, collections);
    return { text: `Added **${cleanTitle(resolved.name)}** to **${label}**.`, done: true };
  }
  if (sub?.name === "remove") {
    const added = current.added.filter((id) => id !== resolved.id);
    const removed = current.removed.includes(resolved.id) ? current.removed : [...current.removed, resolved.id];
    collections[list] = { added, removed };
    await saveCollections(env, collections);
    return { text: `Removed **${cleanTitle(resolved.name)}** from **${label}** (stays hidden even if its Discord flair matches).`, done: true };
  }
  return { text: "Use `/chart add`, `/chart remove`, `/chart review` or `/chart sync`." };
}

function isCollectionKey(value: string): value is CollectionKey {
  return (CollectionKeys as readonly string[]).includes(value);
}

// resolves a post link/id (or the current forum post when left blank) and confirms it's published in the store
async function resolvePublishedPost(input: string, channelId: string | undefined, env: Env): Promise<Thread | string> {
  const postId = postIdFrom(input, channelId);
  if (!postId) return "Give me the module's post: its link, or its id.";
  const thread = await bot<Thread>(env, `/channels/${postId}`).catch(() => null);
  if (!thread || !forumsOf(env).some((f) => f.id === thread.parent_id)) return "That isn't a module post.";
  if (!(await loadListing(env, thread.id))) return "That post isn't in the store yet, so it can't go on the chart.";
  return thread;
}

// summarizes every chart, collection and top download counts in one clean overview for mods
async function reviewCharts(env: Env, isPublic: boolean): Promise<Outcome> {
  const [index, chart, collections, counts] = await Promise.all([
    loadIndex(env),
    loadChart(env),
    loadCollections(env),
    loadDownloadCounts(env, true),
  ]);
  if (!index) return { text: "The store hasn't finished its first scan yet. Try `/chart sync`." };
  const byId = new Map(index.modules.map((m) => [m.id, m]));
  const nameOfId = (id: string) => byId.get(id)?.name ?? `Post ${id}`;

  const sections: string[] = ["**Store Charts Review**"];

  const topLines = chart.map((id, i) => `${i + 1}. ${id ? `**${nameOfId(id)}**` : "_(empty)_"}`);
  sections.push(`**Top picks**\n${topLines.join("\n")}`);

  const popular = [...index.modules]
    .map((m) => ({ m, count: counts.get(m.id) ?? 0 }))
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);
  const popLines = popular.length
    ? popular.map(({ m, count }, i) => `${i + 1}. **${m.name}** — ${count} download${count === 1 ? "" : "s"}`)
    : ["_(no downloads recorded yet)_"];
  sections.push(`**Popular (by downloads)**\n${popLines.join("\n")}`);

  for (const key of CollectionKeys) {
    const resolved = resolveCollectionEntries(key, index.modules, collections);
    const hiddenCount = collections[key].removed.filter((id) => byId.has(id)).length;
    const header = hiddenCount > 0 ? `**${CollectionLabels[key]}** (${resolved.length}, ${hiddenCount} hidden)` : `**${CollectionLabels[key]}** (${resolved.length})`;
    const lines = resolved.length
      ? resolved.slice(0, 8).map((entry, i) => `${i + 1}. **${nameOfId(entry.id)}** _(${entry.source})_`)
      : ["_(empty)_"];
    if (resolved.length > 8) lines.push(`_…and ${resolved.length - 8} more_`);
    sections.push(`${header}\n${lines.join("\n")}`);
  }

  const flairs = (index.categories ?? []).length ? index.categories.join(", ") : "none";
  sections.push(`**Synced Discord flairs:** ${flairs}`);

  let text = sections.join("\n\n");
  if (text.length > 1950) text = text.slice(0, 1947).trimEnd() + "…";
  return { text, done: isPublic };
}

// runs an immediate full forum scan and download flush so Discord flair edits take effect right away
async function syncFlairsNow(env: Env): Promise<Outcome> {
  await flushDownloads(env);
  const [index, collections] = await Promise.all([buildIndex(env), loadCollections(env)]);
  const summary = CollectionKeys.map((key) => `${CollectionLabels[key]}: ${resolveCollectionEntries(key, index.modules, collections).length}`).join(" · ");
  const flairs = index.categories.length ? index.categories.join(", ") : "none";
  return {
    text: `Synced **${index.modules.length}** published module${index.modules.length === 1 ? "" : "s"} and **${index.categories.length}** Discord flair${index.categories.length === 1 ? "" : "s"} (${flairs}).\n${summary}`,
    done: true,
  };
}

// saves the store page and clears out the pictures the change replaced
async function changeListing(env: Env, postId: string, old: Listing | null, listing: Listing): Promise<void> {
  await saveListing(env, postId, listing);
  if (old) await dropPictures(env, postId, picturesOf(old), picturesOf(listing));
}

// several modules in one post: every .zip/.mochypck and link in the message, and a picture for the banner; each is added on its own from the pack's page
async function modulePack({ thread, message, userId }: Target, env: Env, extraInput = ""): Promise<Outcome> {
  let other: Message | null = null;
  if (extraInput.trim()) {
    const ref = messageFrom(extraInput, thread.id);
    if (!ref || ref.channel !== thread.id) return { text: "That second message isn't in this post." };
    other = ref.message === message.id ? message : await bot<Message>(env, `/channels/${thread.id}/messages/${ref.message}`).catch(() => null);
    if (!other) return { text: "I couldn't find that second message." };
    if (looksHidden(other)) return { text: "I can't see what's in messages right now. Turn on Message Content Intent for the bot in the Developer Portal (Bot page), then try again." };
  }
  const countItems = (m: Message) => attachmentsOf(m).filter(isZip).length + linksIn(textOf(m)).length;
  const sourceMessage = other && countItems(other) > countItems(message) ? other : message;
  const zips = attachmentsOf(sourceMessage).filter(isZip).slice(0, MaxPackItems);
  const links = linksIn(textOf(sourceMessage)).slice(0, MaxPackItems - zips.length);
  const banner = attachmentsOf(message).find(isImage) ?? (other ? attachmentsOf(other).find(isImage) : undefined);
  if (zips.length + links.length < 2 || !banner) {
    return { text: "A pack needs a message with at least two modules, as .zip / .mochypck files or links (GitHub and the like), and a picture for its banner." };
  }
  if (tooBig(banner)) return { text: tooBigText(banner) };
  const big = zips.find((zip) => zip.size > MaxZipBytes);
  if (big) return { text: `${big.filename} is over 40 MB, too big for the store.` };
  const items: PackItem[] = [];
  for (const zip of zips) {
    const item = await packZip(env, thread.id, sourceMessage.id, zip);
    if (!item) return { text: `${zip.filename} isn't a module I can read. Every .zip needs a manifest.json and every .mochypck needs a valid pack header.` };
    items.push(item);
  }
  links.forEach((link, index) => {
    items.push({ kind: "link", id: `link${index}`, name: link.label ?? nameOfLink(link.url), moduleId: null, version: null, size: null, icon: null, link: link.url, message: null });
  });
  const old = await loadListing(env, thread.id);
  const descSource = message.content.trim() ? message : sourceMessage;
  const words = links.reduce((text, link) => text.replace(link.written, ""), descSource.content).replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  const listing: Listing = {
    install: "pack",
    link: null,
    pack: items,
    author: descSource.author.global_name ?? descSource.author.username,
    publisher: userId,
    description: words.slice(0, MaxDescription) || old?.description || "",
    banner: await savePicture(env, thread.id, banner),
    previews: old?.previews ?? [],
    icon: old?.icon ?? null,
    publishedAt: old?.publishedAt ?? Date.now(),
    updatedAt: Date.now(),
  };
  await changeListing(env, thread.id, old, listing);
  const module = await refreshPost(env, thread);
  const name = nameOf(module, thread);
  return { text: `Published **${name}**, a pack of ${items.length} modules.`, embed: publishedCard(env, thread.id, name, module, listing, userId), done: true, note: await giveRole(env, thread.owner_id) };
}

// reads one of a pack's archives (.zip or .mochypck) for its name, id, version and icon; null when it isn't a module
async function packZip(env: Env, postId: string, messageId: string, zip: Attachment): Promise<PackItem | null> {
  const read = await downloadModuleZip(zip.url, zip.filename);
  if (!read) return null;
  const m = read.manifest;
  const text = (value: unknown, max: number) => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null);
  let icon = null;
  if (read.icon) {
    icon = { id: `i${zip.id}`, type: read.icon.type };
    await putBlob(env, `picture:${postId}:${icon.id}`, read.icon.bytes, icon.type);
  }
  return {
    kind: "zip",
    id: zip.id,
    name: text(m.name, 80) ?? zip.filename.replace(/\.(?:zip|mochypck)$/i, ""),
    moduleId: text(m.id, 120),
    version: text(m.version, 40),
    size: zip.size,
    icon,
    link: null,
    message: messageId,
  };
}

// every link in a message, with its name when it's written as [Name](link); [written] is how it appeared, to take it out of the description
function linksIn(content: string): Array<{ url: string; label: string | null; written: string }> {
  const found: Array<{ url: string; label: string | null; written: string }> = [];
  const seen = new Set<string>();
  for (const match of content.matchAll(/\[([^\]]+)\]\(<?(https:\/\/[^)\s>]+)>?\)/g)) {
    if (!seen.has(match[2])) found.push({ url: match[2], label: match[1].trim(), written: match[0] });
    seen.add(match[2]);
  }
  const rest = found.reduce((text, link) => text.replace(link.written, ""), content);
  for (const match of rest.matchAll(/<?(https:\/\/[^\s<>()*`|]+)>?/g)) {
    const url = match[1].replace(/[.,!?;:]+$/, "");
    if (!seen.has(url)) found.push({ url, label: null, written: match[0] });
    seen.add(url);
  }
  return found;
}

// a link's name when it wasn't given one: a github project's own name, or the site's
function nameOfLink(url: string): string {
  const parts = new URL(url).pathname.split("/").filter(Boolean);
  const host = new URL(url).hostname.replace(/^www\./, "");
  return host === "github.com" && parts.length >= 2 ? parts[1] : host;
}

// publishing earns the post's maker a role; a missing permission only costs the role, never the publish
async function giveRole(env: Env, userId: string): Promise<string | undefined> {
  try {
    await botWrite(env, "PUT", `/guilds/${env.GUILD_ID}/members/${userId}/roles/${env.PUBLISHER_ROLE}`);
    return undefined;
  } catch (e) {
    console.log(`couldn't give the publisher role: ${(e as Error).message}`);
    return "Published, but I couldn't hand out the publisher role. The bot needs Manage Roles, with its own role above that one.";
  }
}

function nameOf(module: FeedModule | null, thread: Thread): string {
  return module?.name ?? cleanTitle(thread.name);
}

function tooBig(picture: Attachment): boolean {
  return picture.size > MaxPictureBytes;
}

function tooBigText(picture: Attachment): string {
  return `${picture.filename} is over 8 MB. Try a smaller picture.`;
}

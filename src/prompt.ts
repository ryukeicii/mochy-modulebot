// live detection for new module posts and .zip/.mochypck uploads: posts a reply with publish/update buttons and handles button clicks

import { Commands, firstLink, type Interaction, type Outcome } from "./commands.ts";
import { attachmentsOf, bot, botWrite, textOf, type Message, type Thread } from "./discord.ts";
import { forumsOf, type Env } from "./env.ts";
import { isMochyPack, isZip, MaxZipBytes } from "./feed.ts";
import { isImage, loadListing } from "./listing.ts";

// guilds (THREAD_CREATE), guild messages (MESSAGE_CREATE / MESSAGE_UPDATE), message content (attachments/links) and the server's own automod blocks, which count as strikes
export const GatewayIntents = (1 << 0) | (1 << 9) | (1 << 15) | (1 << 21);

const ModBits = (1n << 3n) | (1n << 13n) | (1n << 34n);

const ActionRow = 1;
const Button = 2;
const Primary = 1;
const Secondary = 2;
const Success = 3;

interface ButtonSpec {
  style: number;
  label: string;
  custom_id: string;
}

// quick pure-memory check so plain text chat never triggers a discord or d1 lookup
export function looksPromptable(message: Message & { channel_id?: string; author?: { id: string; bot?: boolean } }): boolean {
  if (!message.author || message.author.bot) return false;
  const files = attachmentsOf(message);
  if (files.some((a) => isZip(a) && a.size <= MaxZipBytes)) return true;
  if (files.some(isImage)) return true;
  if (externalLink(textOf(message))) return true;
  return false;
}

function pick(lines: string[]): string {
  return lines[Math.floor(Math.random() * lines.length)];
}

// called when a relevant message lands in a module forum thread from the post's author
export async function promptForMessage(env: Env, thread: Thread, message: Message): Promise<boolean> {
  if (!forumsOf(env).some((f) => f.id === thread.parent_id)) return false;
  if (message.author.id !== thread.owner_id) return false;

  const files = attachmentsOf(message);
  const archives = files.filter((a) => isZip(a) && a.size <= MaxZipBytes);
  const hasImage = files.some(isImage);
  const link = externalLink(textOf(message));
  const listing = await loadListing(env, thread.id);

  let starterCache: Message | null | undefined;
  const getStarter = async (): Promise<Message | null> => {
    if (message.id === thread.id) return message;
    if (starterCache !== undefined) return starterCache;
    starterCache = await bot<Message>(env, `/channels/${thread.id}/messages/${thread.id}`).catch(() => null);
    return starterCache;
  };
  let recentCache: Message[] | undefined;
  const getAuthorOthers = async (): Promise<Message[]> => {
    if (recentCache !== undefined) return recentCache;
    const list = await bot<Message[]>(env, `/channels/${thread.id}/messages?limit=10`).catch(() => []);
    recentCache = list.filter((m) => m.id !== message.id && m.author?.id === thread.owner_id);
    return recentCache;
  };
  const findPriorBanner = async (): Promise<Message | null> => {
    const starter = await getStarter();
    if (starter && starter.id !== message.id && attachmentsOf(starter).some(isImage)) return starter;
    if (message.id !== thread.id) {
      const others = await getAuthorOthers();
      const hit = others.find((m) => attachmentsOf(m).some(isImage));
      if (hit) return hit;
    }
    return null;
  };

  // multiple .zip / .mochypck files in one message -> offer Publish Pack / Update Pack
  if (archives.length >= 2) {
    const label = `${archives.length} module files`;
    if (!listing) {
      if (hasImage) {
        await sendPrompt(env, thread.id, message.id, `saw ${label}, wanna publish them as a pack on the store?`, [
          { style: Success, label: "Publish Pack", custom_id: `prompt:modulepack:${thread.id}:${message.id}` },
          { style: Secondary, label: "Nah", custom_id: `prompt:dismiss:${thread.id}:${message.id}` },
        ]);
        return true;
      }
      const priorBanner = await findPriorBanner();
      if (priorBanner) {
        await sendPrompt(env, thread.id, message.id, `saw ${label}, wanna publish them as a pack using this post's banner?`, [
          { style: Success, label: "Publish Pack", custom_id: `prompt:modulepack:${thread.id}:${priorBanner.id}:${message.id}` },
          { style: Secondary, label: "Nah", custom_id: `prompt:dismiss:${thread.id}:${message.id}` },
        ]);
        return true;
      }
      // pictures are picked on the form now, so there's no need to wait for a banner
      await sendPrompt(
        env,
        thread.id,
        message.id,
        `saw ${label}, wanna publish them as a pack? you'll pick the pictures on the form`,
        [
          { style: Success, label: "Publish Pack", custom_id: `prompt:modulepack:${thread.id}:${message.id}` },
          { style: Secondary, label: "Nah", custom_id: `prompt:dismiss:${thread.id}:${message.id}` },
        ],
      );
      return true;
    }
    if (listing.install === "pack") {
      if (hasImage) {
        await sendPrompt(env, thread.id, message.id, `saw ${label}, wanna update this pack on the store?`, [
          { style: Primary, label: "Update Pack", custom_id: `prompt:modulepack:${thread.id}:${message.id}` },
          { style: Secondary, label: "Nah", custom_id: `prompt:dismiss:${thread.id}:${message.id}` },
        ]);
        return true;
      }
      const priorBanner = await findPriorBanner();
      if (priorBanner) {
        await sendPrompt(env, thread.id, message.id, `saw ${label}, wanna update this pack using this post's banner?`, [
          { style: Primary, label: "Update Pack", custom_id: `prompt:modulepack:${thread.id}:${priorBanner.id}:${message.id}` },
          { style: Secondary, label: "Nah", custom_id: `prompt:dismiss:${thread.id}:${message.id}` },
        ]);
        return true;
      }
    }
    return false;
  }

  // single .zip or .mochypck upload
  if (archives.length === 1) {
    const file = archives[0];
    const noun = isMochyPack(file) ? "pack" : "zip";
    if (!listing) {
      if (hasImage) {
        const text = pick([
          `yo you want to publish **${file.filename}** to the store?`,
          `saw **${file.filename}**, wanna put this on the module store?`,
          `yo want to send **${file.filename}** to the store?`,
          `new ${noun} dropped (**${file.filename}**), publish it?`,
        ]);
        await sendPrompt(env, thread.id, message.id, text, [
          { style: Success, label: "Publish", custom_id: `prompt:publish:${thread.id}:${message.id}` },
          { style: Secondary, label: "Nah", custom_id: `prompt:dismiss:${thread.id}:${message.id}` },
        ]);
        return true;
      }
      // if this file was posted as a reply, check whether an earlier message from the author already holds the banner picture
      const priorBanner = await findPriorBanner();
      if (priorBanner) {
        const text = pick([
          `yo you want to publish **${file.filename}** using this post's banner?`,
          `saw **${file.filename}**, wanna publish it with the banner up top?`,
          `yo want to send **${file.filename}** to the store with this post's banner?`,
        ]);
        await sendPrompt(env, thread.id, message.id, text, [
          { style: Success, label: "Publish", custom_id: `prompt:publish:${thread.id}:${priorBanner.id}:${message.id}` },
          { style: Secondary, label: "Nah", custom_id: `prompt:dismiss:${thread.id}:${message.id}` },
        ]);
        return true;
      }
      const text = pick([
        `yo you want to publish **${file.filename}** to the store? you'll pick its pictures on the form`,
        `saw **${file.filename}**, wanna put this on the module store? the form takes the pictures`,
      ]);
      await sendPrompt(env, thread.id, message.id, text, [
        { style: Success, label: "Publish", custom_id: `prompt:publish:${thread.id}:${message.id}` },
        { style: Secondary, label: "Nah", custom_id: `prompt:dismiss:${thread.id}:${message.id}` },
      ]);
      return true;
    }

    // already published as a .zip / .mochypck module: offer a one-click update when the author uploads a new file
    if (!listing.install || listing.install === "zip") {
      const text = pick([
        `yo new ${noun} (**${file.filename}**), want to update the store listing?`,
        `saw **${file.filename}**, wanna push this update to the store?`,
        `yo you want to update this module with **${file.filename}**?`,
        `new version dropped (**${file.filename}**), update it on the store?`,
      ]);
      await sendPrompt(env, thread.id, message.id, text, [
        { style: Primary, label: "Update", custom_id: `prompt:update:${thread.id}:${message.id}` },
        { style: Secondary, label: "Nah", custom_id: `prompt:dismiss:${thread.id}:${message.id}` },
      ]);
      return true;
    }
    return false;
  }

  // unpublished post with an external module/web link
  if (!listing && link) {
    if (hasImage) {
      const text = pick([
        "yo you want to publish this to the store?",
        "saw the link, wanna put this on the module store?",
        "yo want to send this post to the store?",
      ]);
      await sendPrompt(env, thread.id, message.id, text, [
        { style: Success, label: "Publish Link", custom_id: `prompt:publishlink:${thread.id}:${message.id}` },
        { style: Primary, label: "Publish Web", custom_id: `prompt:publishweb:${thread.id}:${message.id}` },
        { style: Secondary, label: "Nah", custom_id: `prompt:dismiss:${thread.id}:${message.id}` },
      ]);
      return true;
    }
    const priorBanner = await findPriorBanner();
    if (priorBanner) {
      const text = pick([
        "saw the link, wanna publish it using this post's banner?",
        "yo want to send this link to the store with the banner up top?",
      ]);
      await sendPrompt(env, thread.id, message.id, text, [
        { style: Success, label: "Publish Link", custom_id: `prompt:publishlink:${thread.id}:${priorBanner.id}:${message.id}` },
        { style: Primary, label: "Publish Web", custom_id: `prompt:publishweb:${thread.id}:${priorBanner.id}:${message.id}` },
        { style: Secondary, label: "Nah", custom_id: `prompt:dismiss:${thread.id}:${message.id}` },
      ]);
      return true;
    }
    if (message.id !== thread.id) return false;
    const text = pick([
      "saw the link, wanna publish it? you'll pick its pictures on the form",
      "got your link! want to put it on the store? the form takes the pictures",
    ]);
    await sendPrompt(env, thread.id, message.id, text, [
      { style: Success, label: "Publish Link", custom_id: `prompt:publishlink:${thread.id}:${message.id}` },
      { style: Primary, label: "Publish Web", custom_id: `prompt:publishweb:${thread.id}:${message.id}` },
      { style: Secondary, label: "Nah", custom_id: `prompt:dismiss:${thread.id}:${message.id}` },
    ]);
    return true;
  }

  // banner picture posted in a reply after an earlier author message already had a .zip, .mochypck or link
  if (!listing && hasImage && message.id !== thread.id) {
    const starter = await getStarter();
    const candidates: Message[] = starter ? [starter] : [];
    const promptCandidate = async (source: Message): Promise<boolean> => {
      const sourceArchives = attachmentsOf(source).filter((a) => isZip(a) && a.size <= MaxZipBytes);
      if (sourceArchives.length >= 2) {
        await sendPrompt(env, thread.id, message.id, `nice banner! publish those ${sourceArchives.length} files as a pack?`, [
          { style: Success, label: "Publish Pack", custom_id: `prompt:modulepack:${thread.id}:${source.id}:${message.id}` },
          { style: Secondary, label: "Nah", custom_id: `prompt:dismiss:${thread.id}:${message.id}` },
        ]);
        return true;
      }
      if (sourceArchives.length === 1) {
        const file = sourceArchives[0];
        await sendPrompt(env, thread.id, message.id, `nice banner! want to publish **${file.filename}** to the store now?`, [
          { style: Success, label: "Publish", custom_id: `prompt:publish:${thread.id}:${source.id}:${message.id}` },
          { style: Secondary, label: "Nah", custom_id: `prompt:dismiss:${thread.id}:${message.id}` },
        ]);
        return true;
      }
      if (externalLink(textOf(source))) {
        await sendPrompt(env, thread.id, message.id, "nice banner! want to publish this post's link to the store now?", [
          { style: Success, label: "Publish Link", custom_id: `prompt:publishlink:${thread.id}:${source.id}:${message.id}` },
          { style: Primary, label: "Publish Web", custom_id: `prompt:publishweb:${thread.id}:${source.id}:${message.id}` },
          { style: Secondary, label: "Nah", custom_id: `prompt:dismiss:${thread.id}:${message.id}` },
        ]);
        return true;
      }
      return false;
    };
    for (const c of candidates) {
      if (await promptCandidate(c)) return true;
    }
    const others = await getAuthorOthers();
    for (const c of others) {
      if (starter && c.id === starter.id) continue;
      if (await promptCandidate(c)) return true;
    }
  }

  return false;
}

// handles clicks on Publish / Update / Dismiss buttons posted by live detection
export async function handlePromptComponent(event: Interaction, env: Env): Promise<Outcome & { silent?: boolean }> {
  const customId = event.data?.custom_id ?? "";
  const parts = customId.split(":");
  if (parts[0] !== "prompt" || parts.length < 4) return { text: "That button is no longer valid." };
  const [, action, threadId, firstMsgId, secondMsgId] = parts;
  const userId = event.member?.user.id;
  if (!userId || !/^\d+$/.test(threadId) || !/^\d+$/.test(firstMsgId) || (secondMsgId && !/^\d+$/.test(secondMsgId))) {
    return { text: "That button is no longer valid." };
  }

  const thread = await bot<Thread>(env, `/channels/${threadId}`).catch(() => null);
  if (!thread || !forumsOf(env).some((f) => f.id === thread.parent_id)) return { text: "That post isn't in a module forum." };
  const isMod = (BigInt(event.member?.permissions ?? "0") & ModBits) !== 0n;
  if (thread.owner_id !== userId && !isMod) return { text: "Only the person who made this post can use these buttons." };

  const removePrompt = async () => {
    const promptMsgId = event.message?.id;
    const channelId = event.channel_id ?? threadId;
    if (promptMsgId) {
      await botWrite(env, "DELETE", `/channels/${channelId}/messages/${promptMsgId}`).catch(() => {});
    }
  };

  if (action === "dismiss") {
    await removePrompt();
    return { text: "Dismissed.", silent: true };
  }

  const synthetic = (name: string, options: Array<{ name: string; value: string }>): Interaction => ({
    ...event,
    type: 2,
    channel_id: threadId,
    data: { name, options },
  });

  const twoOrOne = () =>
    secondMsgId
      ? [{ name: "message", value: firstMsgId }, { name: "module", value: secondMsgId }]
      : [{ name: "message", value: firstMsgId }];

  let outcome: Outcome;
  if (action === "publish") {
    outcome = await Commands.publish(synthetic("publish", twoOrOne()), env);
  } else if (action === "update") {
    outcome = await Commands.update(synthetic("update", [{ name: "message", value: firstMsgId }]), env);
  } else if (action === "publishlink") {
    outcome = await Commands.publishlink(synthetic("publishlink", twoOrOne()), env);
  } else if (action === "publishweb") {
    outcome = await Commands.publishweb(synthetic("publishweb", twoOrOne()), env);
  } else if (action === "modulepack") {
    outcome = await Commands.modulepack(synthetic("modulepack", twoOrOne()), env);
  } else {
    return { text: "That button is no longer valid." };
  }

  // the private answer now holds the form, so the prompt has done its job
  if (outcome.done || outcome.components) await removePrompt();
  return outcome;
}

async function sendPrompt(env: Env, channelId: string, replyToId: string, content: string, buttons: ButtonSpec[]): Promise<void> {
  await botWrite(env, "POST", `/channels/${channelId}/messages`, {
    content,
    allowed_mentions: { parse: [] },
    message_reference: { message_id: replyToId, fail_if_not_exists: false },
    components: [
      {
        type: ActionRow,
        components: buttons.map((b) => ({ type: Button, ...b })),
      },
    ],
  });
}

function externalLink(content: string): string | null {
  const link = firstLink(content);
  if (!link) return null;
  const host = new URL(link).hostname.toLowerCase();
  if (host === "cdn.discordapp.com" || host === "media.discordapp.net") return null;
  return link;
}

// discord's slash commands reach the worker here: the signature check, the "thinking..." and the answer once the command is done

import { autoReplyChoices } from "./autoreply.ts";
import { commandNamed, helpText } from "./catalog.ts";
import { disgrace, purge } from "./disgrace.ts";
import { Commands, type Interaction, type Outcome } from "./commands.ts";
import { descriptionBox, descriptionFromBox, isDescriptionBox, wantsBox } from "./description.ts";
import { botWrite, deleteReply, editReply, followUp } from "./discord.ts";
import { embedBox, embedFromBox, isEmbedBox, wantsEmbedBox } from "./embed.ts";
import type { Context, Env } from "./env.ts";
import { handleWarnComponent, type WarnComponentResult } from "./moderation.ts";
import { handlePromptComponent } from "./prompt.ts";
import { revokeBanChoices, revokeWarnChoices } from "./revoke.ts";

const Ping = 1;
const Command = 2;
const Component = 3;
const Autocomplete = 4;
const BoxSent = 5;
const Pong = 1;
const Answer = 4;
const ThinkingAnswer = 5;
const DeferUpdate = 6;
const Choices = 8;
const OpenBox = 9;
// only the person who ran the command sees this answer, so mistakes don't fill a post with bot chatter
const OnlyYou = 1 << 6;

// the dropdowns that fill in while someone types; discord wants them within 3 seconds
const Suggestions: Record<string, (event: Interaction, env: Env) => Promise<Array<{ name: string; value: string | number }>>> = {
  autoreply: autoReplyChoices,
  revokeban: revokeBanChoices,
  revokewarn: revokeWarnChoices,
};

// commands that answer with the same words every time, straight away; /help only to whoever asked, so it doesn't fill a channel
export const QuickAnswers: Record<string, { text: string; onlyYou?: boolean }> = {
  whatis: { text: "here son https://realidkroo.github.io/Mochy-Music/wiki/#modules-types" },
  src: { text: "https://github.com/ryukeicii/mochy-modulebot" },
  web: { text: "Here's Mochy for PC (Linux, Windows, macOS) and Android, all on our website: https://mochy.fun" },
  help: { text: helpText(), onlyYou: true },
};

export async function interaction(request: Request, env: Env, ctx: Context): Promise<Response> {
  const body = await request.text();
  if (!(await signedByDiscord(request, body, env.PUBLIC_KEY))) return new Response("bad signature", { status: 401 });
  const event = JSON.parse(body) as Interaction;
  if (event.type === Ping) return reply({ type: Pong });
  // a short name like /b runs as /ban from here on, its dropdowns included
  if (event.data?.name) event.data.name = commandNamed(event.data.name);
  const suggest = event.type === Autocomplete ? Suggestions[event.data?.name ?? ""] : undefined;
  if (suggest) return reply({ type: Choices, data: { choices: await suggest(event, env).catch(() => []) } });
  const quick = event.type === Command ? QuickAnswers[event.data?.name ?? ""] : undefined;
  if (quick) return reply({ type: Answer, data: { content: quick.text, allowed_mentions: { parse: [] }, ...(quick.onlyYou ? { flags: OnlyYou } : {}) } });
  // the bot says every line itself in the channel; the command's own answer is private and cleared
  if (event.type === Command && event.data?.name === "disgrace") {
    ctx.waitUntil(disgrace(event, env));
    return reply({ type: ThinkingAnswer, data: { flags: OnlyYou } });
  }
  if (event.type === Command && event.data?.name === "purge") {
    ctx.waitUntil(purgeAnswer(event, env));
    return reply({ type: ThinkingAnswer, data: { flags: OnlyYou } });
  }
  // a box has to be the very first answer, so it can't say "thinking" before it
  if (event.type === Command && event.data?.name === "description" && wantsBox(event)) {
    const box = await descriptionBox(event, env).catch(() => "Something went wrong reading this post. Try again in a minute.");
    return reply(typeof box === "string" ? { type: Answer, data: { content: box, flags: OnlyYou } } : { type: OpenBox, data: box });
  }
  if (event.type === BoxSent && isDescriptionBox(event)) {
    ctx.waitUntil(answer(event, env, descriptionFromBox));
    return reply({ type: ThinkingAnswer, data: { flags: OnlyYou } });
  }
  if (event.type === Command && event.data?.name === "embed" && wantsEmbedBox(event)) {
    const box = await embedBox(event, env).catch(() => "Something went wrong. Try again in a minute.");
    return reply(typeof box === "string" ? { type: Answer, data: { content: box, flags: OnlyYou } } : { type: OpenBox, data: box });
  }
  if (event.type === BoxSent && isEmbedBox(event)) {
    ctx.waitUntil(answer(event, env, embedFromBox));
    return reply({ type: ThinkingAnswer, data: { flags: OnlyYou } });
  }
  const run = event.type === Command ? Commands[event.data?.name ?? ""] : undefined;
  if (run) {
    // reading a zip or a picture can take longer than the 3 seconds discord waits, so it says "thinking" first and answers when done
    ctx.waitUntil(answer(event, env, run));
    return reply({ type: ThinkingAnswer, data: { flags: OnlyYou } });
  }
  if (event.type === Component && event.data?.custom_id?.startsWith("prompt:")) {
    ctx.waitUntil(answer(event, env, handlePromptComponent));
    return reply({ type: ThinkingAnswer, data: { flags: OnlyYou } });
  }
  if (event.type === Component && event.data?.custom_id?.startsWith("warn:")) {
    ctx.waitUntil(answerWarnComponent(event, env));
    return reply({ type: DeferUpdate });
  }
  return reply({ type: Answer, data: { content: "I don't know that command.", flags: OnlyYou } });
}

// problems are told only to whoever ran it; a done command is a new public message in the post
async function answer(event: Interaction, env: Env, run: (event: Interaction, env: Env) => Promise<Outcome & { silent?: boolean }>): Promise<void> {
  const label = event.data?.name ? `/${event.data.name}` : (event.data?.custom_id ?? "component");
  let outcome: Outcome & { silent?: boolean };
  try {
    outcome = await run(event, env);
  } catch (e) {
    console.log(`${label} failed: ${(e as Error).stack ?? e}`);
    outcome = { text: "Something went wrong reading this post. Try again in a minute." };
  }
  const { application_id: app, token } = event;
  try {
    // the first follow-up after a "thinking..." would take its place and stay private, so the private one is answered first
    const privateMessage = outcome.components
      ? { content: outcome.note ?? outcome.text, components: outcome.components }
      : (outcome.note ?? outcome.text);
    await editReply(app, token, privateMessage);
    if (outcome.silent) {
      await deleteReply(app, token);
      return;
    }
    if (!outcome.done) return;
    await followUp(app, token, outcome.embed ? { embeds: [outcome.embed] } : outcome.text);
    // with a note to keep, the private answer stays; otherwise it's cleared so only the public one is left
    if (!outcome.note) await deleteReply(app, token);
  } catch (e) {
    console.log(`couldn't answer ${label}: ${(e as Error).message}`);
  }
}

// handles the buttons on a /warn or prefix warn confirmation: updates ephemeral prompts, removes channel prompts, and posts the public warn card
async function answerWarnComponent(event: Interaction, env: Env): Promise<void> {
  const { application_id: app, token } = event;
  const label = event.data?.custom_id ?? "warn";
  const isEphemeral = ((event.message?.flags ?? 0) & OnlyYou) !== 0;
  let result: WarnComponentResult;
  try {
    result = await handleWarnComponent(event, env);
  } catch (e) {
    console.log(`${label} failed: ${(e as Error).stack ?? e}`);
    result = { kind: "ephemeral", text: "Something went wrong. Try again in a minute." };
  }
  try {
    if (result.kind === "ephemeral") {
      if (result.expired && isEphemeral) {
        await editReply(app, token, { content: result.text, components: [] });
        return;
      }
      if (result.expired && result.staff && event.channel_id && event.message?.id) {
        await botWrite(env, "DELETE", `/channels/${event.channel_id}/messages/${event.message.id}`).catch(() => {});
      }
      await followUp(app, token, { content: result.text, flags: OnlyYou });
      return;
    }
    if (result.via === "prefix") {
      if (result.done) {
        await followUp(app, token, result.embed ? { embeds: [result.embed] } : result.text);
        if (result.note) await followUp(app, token, { content: result.note, flags: OnlyYou });
      } else if (result.text) {
        await followUp(app, token, { content: result.text, flags: OnlyYou });
      }
      if (event.channel_id && event.message?.id) {
        await botWrite(env, "DELETE", `/channels/${event.channel_id}/messages/${event.message.id}`).catch(() => {});
      }
      return;
    }
    await editReply(app, token, { content: result.note ?? result.text, components: [] });
    if (result.done) {
      await followUp(app, token, result.embed ? { embeds: [result.embed] } : result.text);
    }
  } catch (e) {
    console.log(`couldn't answer ${label}: ${(e as Error).message}`);
  }
}

// the durable object answers a purge when it's done; only a refusal comes back here
async function purgeAnswer(event: Interaction, env: Env): Promise<void> {
  const refusal = await purge(event, env).catch(() => ({ text: "Something went wrong. Try again in a minute." }));
  if (refusal) await editReply(event.application_id, event.token, refusal.text).catch(() => {});
}

function reply(body: unknown): Response {
  return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
}

// discord signs every interaction; without this check anyone could post fake commands to this address
async function signedByDiscord(request: Request, body: string, publicKey: string): Promise<boolean> {
  const signature = hex(request.headers.get("X-Signature-Ed25519") ?? "");
  const timestamp = request.headers.get("X-Signature-Timestamp") ?? "";
  const key = hex(publicKey);
  if (!signature || !timestamp || !key) return false;
  try {
    const verifier = await crypto.subtle.importKey("raw", key, { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, verifier, signature, new TextEncoder().encode(timestamp + body));
  } catch {
    return false;
  }
}

function hex(text: string): Uint8Array | null {
  if (!/^(?:[0-9a-f]{2})+$/i.test(text)) return null;
  return new Uint8Array(text.match(/../g)!.map((pair) => parseInt(pair, 16)));
}

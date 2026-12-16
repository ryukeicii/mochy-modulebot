// prefix commands against a pretend discord: /prefix's settings, and "m!mute @someone 10m why" running the real /mute

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { Interaction } from "../src/commands.ts";
import type { Context, D1, D1Statement, Env } from "../src/env.ts";
import type { GuildMessage } from "../src/guard.ts";
import { interaction } from "../src/interactions.ts";
import { prefixCommand, PrefixRunner } from "../src/prefix.ts";

const schemaSql = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");

function memoryD1(): D1 {
  const db = new DatabaseSync(":memory:");
  db.exec(schemaSql);
  const make = (query: string, params: unknown[] = []): D1Statement => ({
    bind: (...values) => make(query, values),
    first: async <T = Record<string, unknown>>() => (db.prepare(query).get(...(params as any[])) as T | undefined) ?? null,
    all: async <T = Record<string, unknown>>() => ({ results: db.prepare(query).all(...(params as any[])) as T[] }),
    run: async () => db.prepare(query).run(...(params as any[])),
  });
  return { prepare: (query) => make(query), batch: async () => [] };
}

const calls: Array<{ method: string; path: string; body: any }> = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(String(input)).pathname.replace("/api/v10", "");
  const method = init?.method ?? "GET";
  calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
  const ok = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
  if (path === "/guilds/g") return ok({ owner_id: "owner", roles: [{ id: "g", permissions: "0", position: 0 }, { id: "mods", permissions: "0", position: 5 }] });
  if (path === "/guilds/g/members/100000000000000001" && method === "GET") return ok({ user: { id: "100000000000000001", username: "troll" }, roles: [], communication_disabled_until: null });
  if (path === "/users/@me/channels") return ok({ id: "dm" });
  if (method === "DELETE") return new Response(null, { status: 204 });
  return ok({ id: "reply" });
}) as typeof fetch;

const pokes: string[] = [];
const presence = { idFromName: () => "bot", get: () => ({ fetch: async (url: string) => (pokes.push(url), new Response("{}")) }) };
const env = { BOT_TOKEN: "t", GUILD_ID: "g", CLIENT_ID: "app", CHART_ROLES: "mods", BAN_LOG_CHANNEL: "log", DB: memoryD1(), PRESENCE: presence } as unknown as Env;
const staff = { member: { user: { id: "mod" }, permissions: "0", roles: ["mods"] } };
const setPrefix = (options: Array<{ name: string; value: string }>, who: object = staff) =>
  prefixCommand({ ...who, data: { name: "prefix", options } } as unknown as Interaction, env);
let id = 0;
const typed = (content: string, author = "mod", roles = ["mods"]) =>
  ({ id: String(++id), channel_id: "general", guild_id: "g", content, author: { id: author, username: author }, member: { roles }, attachments: [] }) as GuildMessage;

test("/prefix is off until staff turn it on, and checks the prefix", async () => {
  assert.match((await setPrefix([])).text, /off/);
  assert.match((await setPrefix([{ name: "state", value: "enable" }], { member: { user: { id: "fan" }, permissions: "0", roles: [] } })).text, /Only mods/);
  assert.match((await setPrefix([{ name: "set_to", value: "/x" }])).text, /can't start with/);
  assert.match((await setPrefix([{ name: "set_to", value: "a b" }])).text, /no spaces/);
  assert.match((await setPrefix([{ name: "state", value: "enable" }])).text, /on: `m!ban`/);
  assert.match((await setPrefix([{ name: "set_to", value: "?" }])).text, /`\?mute`/);
  assert.match((await setPrefix([{ name: "set_to", value: "m!" }])).text, /`m!mute`/);
  assert.equal(pokes.length, 3, "each change tells the bot");
});

test("a prefix command runs the slash command's code and answers in the channel", async () => {
  const runner = new PrefixRunner(env);
  calls.length = 0;
  assert.equal(await runner.run(typed("m!dance")), false, "another bot's command is left alone");
  assert.equal(await runner.run(typed("hello m!mute")), false);
  assert.equal(calls.length, 0);

  assert.equal(await runner.run(typed("M!m <@100000000000000001> 10m being \"rude\" again")), true, "short names and any case work");
  const mute = calls.find((c) => c.method === "PATCH" && c.path === "/guilds/g/members/100000000000000001")!.body;
  assert.ok(Date.parse(mute.communication_disabled_until) - Date.now() > 9 * 60_000);
  const reply = calls.find((c) => c.method === "POST" && c.path === "/channels/general/messages")!.body;
  assert.match(reply.embeds[0].description, /\*\*troll\*\* was muted for 10 minutes by moderator \*\*mod\*\* because being "rude" again/);
  assert.equal(reply.message_reference.message_id, String(id));

  calls.length = 0;
  assert.equal(await runner.run(typed("m!mute <@100000000000000001>")), true);
  assert.match(calls.at(-1)!.body.content, /Missing duration\.\nUsage: `m!mute <user> <duration> <reason>`/);

  calls.length = 0;
  await runner.run(typed("m!mute <@100000000000000001> 10m spam", "fan", []));
  assert.match(calls.at(-1)!.body.content, /Only the mods/, "the same permission checks as the slash version");

  calls.length = 0;
  await runner.run(typed("m!help"));
  assert.match(calls[0].body.content, /Hep me Mochy/);
});

test("prefix warn shows confirmation buttons and deletes the prompt once confirmed or cancelled", async () => {
  const keys = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const publicKey = Buffer.from(await crypto.subtle.exportKey("raw", keys.publicKey)).toString("hex");
  const signedEnv = { ...env, PUBLIC_KEY: publicKey } as Env;
  const click = async (custom_id: string, userId = "mod", roles = ["mods"]) => {
    const body = JSON.stringify({
      type: 3,
      application_id: "app",
      token: "tok",
      channel_id: "general",
      message: { id: "reply" },
      data: { custom_id },
      member: { user: { id: userId, username: userId }, permissions: "0", roles },
    });
    const timestamp = "1700000000";
    const sig = await crypto.subtle.sign({ name: "Ed25519" }, keys.privateKey, new TextEncoder().encode(timestamp + body));
    const tasks: Promise<unknown>[] = [];
    const ctx: Context = { waitUntil: (p) => { tasks.push(p); } };
    const res = await interaction(
      new Request("https://feed.test/interactions", {
        method: "POST",
        body,
        headers: { "X-Signature-Ed25519": Buffer.from(sig).toString("hex"), "X-Signature-Timestamp": timestamp },
      }),
      signedEnv,
      ctx,
    );
    await Promise.all(tasks);
    return (await res.json()) as { type: number };
  };

  const runner = new PrefixRunner(signedEnv);

  // 1st prefix warn -> asks for confirmation (30m mute), does not mute yet
  calls.length = 0;
  assert.equal(await runner.run(typed("m!warn <@100000000000000001> spamming")), true);
  assert.equal(calls.some((c) => c.method === "PATCH"), false, "no mute before confirming");
  const prompt1 = calls.find((c) => c.method === "POST" && c.path === "/channels/general/messages")!.body;
  assert.match(prompt1.content, /Warning \*\*troll\*\* \(first warning\) for: spamming\nDo you also want to mute them for 30 minutes according to the warn cycle\?/);
  const buttons1 = prompt1.components[0].components as Array<{ label: string; style: number; custom_id: string }>;
  assert.deepEqual(buttons1.map((b) => [b.label, b.style]), [["Warn & mute (30m)", 1], ["Warn only", 2], ["Cancel", 2]]);

  // someone else clicking gets an ephemeral refusal and leaves the prompt alone
  calls.length = 0;
  assert.equal((await click(buttons1[0].custom_id, "other", ["mods"])).type, 6);
  assert.equal(calls.some((c) => c.method === "DELETE"), false, "prompt stays for the real mod");
  const refused = calls.find((c) => c.method === "POST" && c.path === "/webhooks/app/tok")!.body;
  assert.equal(refused.flags, 1 << 6);
  assert.match(refused.content, /Only \*\*mod\*\* can confirm this warning/);

  // original mod confirms Warn & mute (30m)
  calls.length = 0;
  assert.equal((await click(buttons1[0].custom_id)).type, 6);
  const mute1 = calls.find((c) => c.method === "PATCH" && c.path === "/guilds/g/members/100000000000000001")!.body;
  assert.ok(Math.abs(Date.parse(mute1.communication_disabled_until) - (Date.now() + 30 * 60_000)) < 5000);
  const public1 = calls.find((c) => c.method === "POST" && c.path === "/webhooks/app/tok")!.body;
  assert.match(public1.embeds[0].description, /first warning, so they're muted for 30 minutes/);
  assert.ok(calls.some((c) => c.method === "DELETE" && c.path === "/channels/general/messages/reply"), "prompt message removed");

  // 2nd prefix warn (alias m!w) -> asks about 3 day mute; clicking Warn only saves warning without muting
  calls.length = 0;
  assert.equal(await runner.run(typed("m!w <@100000000000000001> rude again")), true);
  const prompt2 = calls.find((c) => c.method === "POST" && c.path === "/channels/general/messages")!.body;
  assert.match(prompt2.content, /second warning.*mute them for 3 days/s);
  const buttons2 = prompt2.components[0].components as Array<{ label: string; style: number; custom_id: string }>;
  assert.equal(buttons2[0].label, "Warn & mute (3d)");

  calls.length = 0;
  assert.equal((await click(buttons2[1].custom_id)).type, 6);
  assert.equal(calls.some((c) => c.method === "PATCH"), false, "warn only does not mute");
  const public2 = calls.find((c) => c.method === "POST" && c.path === "/webhooks/app/tok")!.body;
  assert.match(public2.embeds[0].description, /second warning \(warn only\)/);
  assert.ok(calls.some((c) => c.method === "DELETE" && c.path === "/channels/general/messages/reply"));

  // 3rd prefix warn -> asks about 2 week ban; clicking Cancel removes prompt and does nothing
  calls.length = 0;
  assert.equal(await runner.run(typed("m!warn <@100000000000000001> strike three")), true);
  const prompt3 = calls.find((c) => c.method === "POST" && c.path === "/channels/general/messages")!.body;
  assert.match(prompt3.content, /third warning.*ban them for 2 weeks/s);
  const buttons3 = prompt3.components[0].components as Array<{ label: string; style: number; custom_id: string }>;
  assert.deepEqual([buttons3[0].label, buttons3[0].style], ["Warn & ban (2w)", 4]);

  calls.length = 0;
  assert.equal((await click(buttons3[2].custom_id)).type, 6);
  assert.equal(calls.some((c) => c.method === "PUT"), false, "cancel does not ban");
  assert.equal(calls.some((c) => c.method === "POST" && c.path === "/webhooks/app/tok"), false, "cancel posts no public card");
  assert.ok(calls.some((c) => c.method === "DELETE" && c.path === "/channels/general/messages/reply"), "prompt message removed");
});

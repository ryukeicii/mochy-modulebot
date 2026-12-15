// prefix commands against a pretend discord: /prefix's settings, and "m!mute @someone 10m why" running the real /mute

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { Interaction } from "../src/commands.ts";
import type { D1, D1Statement, Env } from "../src/env.ts";
import type { GuildMessage } from "../src/guard.ts";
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

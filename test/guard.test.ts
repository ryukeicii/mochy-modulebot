// automod's blocks against a pretend discord: three within an hour mute, a little longer each time that day, and mods are never touched

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { D1, D1Statement, Env } from "../src/env.ts";
import { Guard, type AutoModEvent } from "../src/guard.ts";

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
const members: Record<string, unknown> = {
  troll: { user: { id: "troll", username: "troll", avatar: null }, roles: [], communication_disabled_until: null },
  mod: { user: { id: "mod", username: "mod" }, roles: ["mods"] },
};

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(String(input)).pathname.replace("/api/v10", "");
  const method = init?.method ?? "GET";
  calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
  const ok = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
  if (path.startsWith("/guilds/g/members/") && method === "GET") return ok(members[path.split("/").pop()!] ?? {});
  if (path === "/users/@me/channels") return ok({ id: "dm" });
  if (method === "DELETE") return new Response(null, { status: 204 });
  return ok({ id: "msg" });
}) as typeof fetch;

const pokes: string[] = [];
const presence = { idFromName: () => "bot", get: () => ({ fetch: async (url: string) => (pokes.push(url), new Response("{}")) }) };
const env = { BOT_TOKEN: "t", GUILD_ID: "g", CLIENT_ID: "app", CHART_ROLES: "mods", MOD_ROLES: "juniors", BAN_LOG_CHANNEL: "log", DB: memoryD1(), PRESENCE: presence } as unknown as Env;
const made = (method: string, path: string) => calls.filter((c) => c.method === method && c.path === path);
const block = (user = "troll", words = "something", type = 1) =>
  ({ guild_id: "g", user_id: user, channel_id: "spanish", rule_trigger_type: 1, action: { type }, matched_content: words }) as AutoModEvent;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

test("three automod blocks within an hour mute for 30 minutes, then 2 hours, with the log and the note", async () => {
  const guard = new Guard(env);
  calls.length = 0;
  await guard.onAutoMod(block("troll", "first"));
  await guard.onAutoMod(block("troll", "first again"));
  assert.equal(made("PATCH", "/guilds/g/members/troll").length, 0, "one message tripping two rules is one strike");
  await wait(3_100);
  await guard.onAutoMod(block("troll", "second", 2));
  assert.equal(made("PATCH", "/guilds/g/members/troll").length, 0, "an alert isn't a block");
  await guard.onAutoMod(block("troll", "second"));
  await wait(3_100);
  const started = Date.now();
  await guard.onAutoMod(block("troll", "third"));
  const mute = made("PATCH", "/guilds/g/members/troll")[0].body;
  const minutes = (Date.parse(mute.communication_disabled_until) - started) / 60_000;
  assert.ok(minutes > 29.9 && minutes < 30.1, String(minutes));
  const logged = made("POST", "/channels/log/messages")[0].body.embeds[0];
  assert.match(logged.description, /muted for 30 minutes by AutoMod for getting blocked 3 times/);
  assert.match(logged.fields.at(-1).value, /said \|\|first\|\|[\s\S]*said \|\|second\|\|[\s\S]*said \|\|third\|\|/);
  assert.equal(made("POST", "/channels/spanish/messages").length, 1, "the chat sees it happened");
  assert.match(made("POST", "/channels/dm/messages")[0].body.content, /30 minutos/);

  calls.length = 0;
  for (const words of ["a", "b", "c"]) {
    await guard.onAutoMod(block("troll", words));
    await wait(3_100);
  }
  assert.ok(Date.parse(made("PATCH", "/guilds/g/members/troll")[0].body.communication_disabled_until) - Date.now() > 119 * 60_000);

  calls.length = 0;
  for (const words of ["a", "b", "c"]) {
    await guard.onAutoMod(block("mod", words));
    await wait(3_100);
  }
  assert.equal(made("PATCH", "/guilds/g/members/mod").length, 0, "mods are never muted");
});

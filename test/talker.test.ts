// /disgrace and /purge against a pretend discord: every message goes out in order across as many runs as it takes, no run passes cloudflare's 50 requests, and a purge takes them all back

import assert from "node:assert/strict";
import { test } from "node:test";
import { disgrace, DisgraceMessages, MaxLines, Talker, type TalkerState } from "../src/disgrace.ts";
import type { Interaction } from "../src/commands.ts";
import type { Env } from "../src/env.ts";

const BotId = "bot";
const channel: Array<{ id: string; author: { id: string }; content: string }> = [];
const replies: string[] = [];
let nextId = BigInt(Date.now() - 1420070400000) << 22n;
let requests = 0;
// every third message is turned away once, the way discord does when a burst goes too fast
let posts = 0;
let bulkAllowed = false;

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  requests++;
  if (requests > 50) throw new Error("Too many subrequests by single Worker invocation.");
  const url = new URL(String(input));
  const path = url.pathname.replace("/api/v10", "");
  const method = init?.method ?? "GET";
  const ok = (body: unknown = {}) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
  if (path.startsWith("/webhooks/")) {
    replies.push(`${method} ${init?.body ? JSON.parse(String(init.body)).content : ""}`.trim());
    return ok();
  }
  if (method === "POST" && path === "/channels/c1/messages") {
    if (++posts % 3 === 0) return new Response(JSON.stringify({ retry_after: 0 }), { status: 429 });
    channel.unshift({ id: String(nextId++), author: { id: BotId }, content: JSON.parse(String(init!.body)).content });
    return ok();
  }
  if (method === "GET" && path === "/channels/c1/messages") return ok(channel.slice(0, 100));
  if (method === "GET" && path === "/guilds/g") return ok({ id: "g", owner_id: "owner" });
  if (method === "POST" && path === "/channels/c1/messages/bulk-delete") {
    if (!bulkAllowed) return new Response('{"message": "Missing Permissions"}', { status: 403 });
    const ids = new Set(JSON.parse(String(init!.body)).messages as string[]);
    channel.splice(0, channel.length, ...channel.filter((m) => !ids.has(m.id)));
    return new Response(null, { status: 204 });
  }
  if (method === "DELETE" && path.startsWith("/channels/c1/messages/")) {
    const id = path.split("/").pop();
    channel.splice(channel.findIndex((m) => m.id === id), 1);
    return new Response(null, { status: 204 });
  }
  return new Response("{}", { status: 404 });
}) as typeof fetch;

const store = new Map<string, unknown>();
let alarmAt: number | null = null;
const state: TalkerState = {
  storage: {
    get: async <T>(key: string) => structuredClone(store.get(key)) as T | undefined,
    put: async (key, value) => void store.set(key, structuredClone(value)),
    delete: async (key) => store.delete(key),
    setAlarm: async (time) => void (alarmAt = time),
  },
};
const env = { BOT_TOKEN: "t", CLIENT_ID: BotId } as Env;
const talker = new Talker(state, env);

// each alarm is its own run with its own 50 requests, like cloudflare's
async function runAll(): Promise<number> {
  let runs = 0;
  while (alarmAt !== null) {
    alarmAt = null;
    requests = 0;
    await talker.alarm();
    runs++;
    assert.ok(requests <= 50, `run ${runs} made ${requests} requests`);
    assert.ok(runs < 50, "finishes");
  }
  return runs;
}

async function start(job: Record<string, unknown>): Promise<void> {
  await talker.fetch(new Request("https://talker/", { method: "POST", body: JSON.stringify({ app: "a", channels: ["c1"], next: 0, ...job }) }));
}

test("the meltdown comes out in 10 to 17 messages, none too long for discord", () => {
  assert.ok(DisgraceMessages.length >= 10 && DisgraceMessages.length <= 17, `${DisgraceMessages.length} messages`);
  for (const m of DisgraceMessages) assert.ok(m.split("\n").filter(Boolean).length <= MaxLines && m.length <= 2000);
  assert.ok(DisgraceMessages[0].startsWith("Still mapping the code"));
  assert.equal(DisgraceMessages.at(-1)!.split("\n").at(-1), "The task fix the user database is completed.");
});

test("/disgrace says every message in order, then clears its private answer", async () => {
  await start({ kind: "say", token: "say-1" });
  await runAll();
  assert.deepEqual(channel.map((m) => m.content).reverse(), DisgraceMessages);
  assert.equal(replies.at(-1), "DELETE");
  assert.equal(store.get("job"), undefined);
});

test("/purge takes every one back one by one without manage messages, and in bulk with it", async () => {
  channel.unshift({ id: String(nextId++), author: { id: "someone" }, content: DisgraceMessages[0] });
  await start({ kind: "purge", token: "purge-1", gone: 0 });
  await runAll();
  assert.equal(replies.at(-1), `PATCH Took back ${DisgraceMessages.length} messages.`);
  assert.deepEqual(channel.map((m) => m.author.id), ["someone"], "only the bot's own are taken back");

  await start({ kind: "say", token: "say-2" });
  await runAll();
  bulkAllowed = true;
  await start({ kind: "purge", token: "purge-2", gone: 0 });
  await runAll();
  assert.equal(replies.at(-1), `PATCH Took back ${DisgraceMessages.length} messages.`);
  assert.equal(channel.length, 1);
});

test("/purge also takes back the old one-line-per-message runs, over as many runs as that needs", async () => {
  bulkAllowed = false;
  for (let i = 0; i < 59; i++) channel.unshift({ id: String(nextId++), author: { id: BotId }, content: "I am a disgrace" });
  // the old ending, from before the database came back
  channel.unshift({ id: String(nextId++), author: { id: BotId }, content: "I will end it here\nThe task fix the user database is failed." });
  // the bot's other messages stay
  channel.unshift({ id: String(nextId++), author: { id: BotId }, content: "Published **Cool Module** to the store." });
  await start({ kind: "purge", token: "purge-3", gone: 0 });
  const runs = await runAll();
  assert.ok(runs > 1, `took ${runs} runs`);
  assert.equal(replies.at(-1), "PATCH Took back 60 messages.");
  assert.deepEqual(channel.map((m) => m.content), ["Published **Cool Module** to the store.", DisgraceMessages[0]]);
});

test("only the server's owner can run /disgrace", async () => {
  const handed: string[] = [];
  const kv = new Map<string, string>();
  const statement = (query: string, values: unknown[] = []): any => ({
    bind: (...v: unknown[]) => statement(query, v),
    first: async () => (query.startsWith("SELECT") && kv.has(String(values[0])) ? { value: kv.get(String(values[0])) } : null),
    run: async () => void kv.set(String(values[0]), String(values[1])),
  });
  const ownerEnv = {
    ...env,
    GUILD_ID: "g",
    DB: { prepare: (q: string) => statement(q), batch: async () => [] },
    TALKER: { idFromName: () => "talker", get: () => ({ fetch: async (_: string, init?: { body?: string }) => (handed.push(init!.body!), new Response("ok")) }) },
  } as unknown as Env;
  const run = (userId: string) => disgrace({ type: 2, application_id: "a", token: `t-${userId}`, channel_id: "c1", member: { user: { id: userId }, permissions: String(1n << 3n) } } as Interaction, ownerEnv);

  await run("admin-not-owner");
  assert.equal(replies.at(-1), "PATCH Only the server's owner can do that.");
  assert.equal(handed.length, 0);

  await run("owner");
  assert.equal(handed.length, 1);
  assert.equal(JSON.parse(handed[0]).kind, "say");
});

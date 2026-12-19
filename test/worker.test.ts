// the whole worker against a pretend discord: signing in, the cron reading the forums, the list, the paid lock, the zips and /update

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import worker from "../src/index.ts";
import type { AutoReply } from "../src/autoreply.ts";
import { commandPayloads, CommandList } from "../src/catalog.ts";
import type { D1, D1Statement, Env, R2Bucket } from "../src/env.ts";
import { assetsMigrated, BlobChunkBytes, deleteBlob, deleteKey, getBlob, getJson, getText, migrateBlobsToR2, pruneExpired, putBlob, putJson, putText } from "../src/store.ts";
import { flushDownloads, resetDownloadsForTest } from "../src/downloads.ts";
import { resetFavouritesForTest } from "../src/favourites.ts";
import { resetTokenTriesForTest } from "../src/signinTokens.ts";
import { liftEndedLocks } from "../src/lock.ts";
import { liftEndedBans } from "../src/moderation.ts";
import { subcategoryOf } from "../src/posts.ts";
import { loadIndex } from "../src/feed.ts";
import { resetZipCopiesForTest, syncZipCopies } from "../src/zips.ts";
import { buildMochyPack, SamplePng } from "./pack-fixture.ts";

const zipBytes = readFileSync(new URL("./fixtures/look.zip", import.meta.url));
const packBytes = buildMochyPack({
  packId: "com.mochyy.pack.spotify",
  name: "Spotify Pack",
  version: "2.0.0",
  author: "Mochy Dev",
  description: "Spotify provider pack",
  providerCapabilities: [(1n << 0n) | (1n << 2n)],
  iconPath: "assets/icon.png",
  iconBytes: SamplePng,
});
const bigPackBytes = buildMochyPack({
  packId: "com.mochyy.pack.spotify",
  name: "Spotify Pack",
  version: "2.1.0",
  author: "Mochy Dev",
  description: "Spotify provider pack",
  providerCapabilities: [(1n << 0n) | (1n << 2n)],
  extraPayloadBytes: 200_000,
});
const packDownloads = { range: 0, full: 0 };
const schemaSql = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");
const View = String(1 << 10);

// real sqlite in memory, returning blobs as number[] the way cloudflare d1 does in workers
function memoryD1(): D1 {
  const db = new DatabaseSync(":memory:");
  db.exec(schemaSql);
  const normalizeRow = (row: Record<string, unknown>) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) out[k] = v instanceof Uint8Array ? [...v] : v;
    return out;
  };
  const make = (query: string, params: unknown[] = []): D1Statement & { _run: () => unknown } => ({
    bind: (...values) => make(query, values),
    first: async <T = Record<string, unknown>>() => {
      const row = db.prepare(query).get(...(params as any[])) as Record<string, unknown> | undefined;
      return row ? (normalizeRow(row) as T) : null;
    },
    all: async <T = Record<string, unknown>>() => {
      const rows = db.prepare(query).all(...(params as any[])) as Record<string, unknown>[];
      return { results: rows.map((r) => normalizeRow(r) as T) };
    },
    run: async () => db.prepare(query).run(...(params as any[])),
    _run: () => db.prepare(query).run(...(params as any[])),
  });
  return {
    prepare: (query) => make(query),
    batch: async (statements) => {
      db.exec("BEGIN");
      try {
        const results = statements.map((s) => (s as D1Statement & { _run: () => unknown })._run());
        db.exec("COMMIT");
        return results;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}

const freeThread = { id: "1001", name: "[LOOKS] Liquid Glass", parent_id: "free", owner_id: "maker", last_message_id: "1001", applied_tags: ["t-looks"], thread_metadata: { archived: false, create_timestamp: "2026-11-01T00:00:00Z" } };
const hiddenThread = { id: "3001", name: "Unlisted Thing", parent_id: "free", owner_id: "maker2", last_message_id: "3004", applied_tags: [], thread_metadata: { archived: false, create_timestamp: "2026-11-03T00:00:00Z" } };
const packThread = { id: "4001", name: "Spotify Pack", parent_id: "free", owner_id: "maker2", last_message_id: "4005", applied_tags: [], thread_metadata: { archived: false, create_timestamp: "2026-11-04T00:00:00Z" } };
const paidThread = { id: "2001", name: "Gold Glass", parent_id: "paid", owner_id: "maker", last_message_id: "2001", applied_tags: [], thread_metadata: { archived: true, create_timestamp: "2026-11-02T00:00:00Z" } };
const post = (id: string) => [{ id, content: "a glass for the bars", author: { id: "maker", username: "maker" }, attachments: [{ id: `a${id}`, filename: "look.zip", size: zipBytes.length, url: `https://cdn.test/${id}.zip` }] }];

// who each pretend access token belongs to, and their roles in the server; "outsider" isn't in it
const people: Record<string, { id: string; roles: string[] | null }> = {
  "token-member": { id: "u1", roles: [] },
  "token-buyer": { id: "u2", roles: ["buyer"] },
  "token-outsider": { id: "u3", roles: null },
  // the module makers and a mod, who sign in on the module form in the browser
  "token-maker": { id: "maker", roles: [] },
  "token-maker2": { id: "maker2", roles: [] },
  "token-mod": { id: "mod", roles: [] },
  "token-fan": { id: "fan", roles: [] },
};

const picture = (id: string) => ({ id, filename: `${id}.png`, size: 1000, url: `https://cdn.test/${id}.png`, content_type: "image/png" });
const zipFile = (id: string) => ({ id, filename: "look.zip", size: zipBytes.length, url: `https://cdn.test/${id}.zip` });
// messages the store commands point at: a zip with a picture, two pictures, and the hidden post's own
const withPicture = { id: "1004", content: "A glass for the bars.", author: { id: "maker", username: "maker" }, attachments: [picture("pic1"), zipFile("z1004")] };
const twoPictures = { id: "1005", content: "", author: { id: "maker", username: "maker" }, attachments: [picture("pic2"), picture("pic3")] };
const hiddenPublish = { id: "3004", content: "Fresh look.", author: { id: "maker2", username: "maker2" }, attachments: [picture("pic9"), zipFile("z3004")] };
// a message as discord sends it with message content intent off, and two that publish by link
const hidden = { id: "1006", content: "", author: { id: "maker", username: "maker" }, attachments: [] };
const githubLink = { id: "3005", content: "Get it here https://github.com/someone/glass-module and enjoy", author: { id: "maker2", username: "maker2", global_name: "Maker Two" }, attachments: [picture("pic7")] };
const webPage = { id: "3006", content: "Try it on <https://example.com/glass>.", author: { id: "maker2", username: "maker2" }, attachments: [picture("pic8")] };
let hideEverything = false;
// a pack: two zips, a named link and a bare one, and its banner; and a message with only one module
const packMessage = { id: "3007", content: "Two looks and more: [Neon Player](https://github.com/someone/neon) and https://example.com/x", author: { id: "maker2", username: "maker2" }, attachments: [picture("pic11"), zipFile("z1"), zipFile("z2")] };
const lonelyPack = { id: "3008", content: "just one", author: { id: "maker2", username: "maker2" }, attachments: [picture("pic12"), zipFile("z3")] };
const mochyPackFile = (id: string, filename = "spotify.mochypck", bytes = packBytes) => ({ id, filename, size: bytes.length, url: `https://cdn.test/${id}/${filename}` });
const mochyPackStarter = { id: "4001", content: "Stream from Spotify.", author: { id: "maker2", username: "maker2" }, attachments: [mochyPackFile("mp1")] };
const mochyPackBannerReply = { id: "4002", content: "", author: { id: "maker2", username: "maker2" }, attachments: [picture("picPack")] };
const mochyPackBigUpdate = { id: "4003", content: "v2.1", author: { id: "maker2", username: "maker2" }, attachments: [mochyPackFile("mp2", "spotify-big.mochypck", bigPackBytes)] };
const mochyPackSplitLink = { id: "4004", content: "Get it at https://github.com/ryukeicii/split-mod", author: { id: "maker2", username: "maker2" }, attachments: [] };
const mochyPackSplitBundle = { id: "4005", content: "Zip plus binary pack", author: { id: "maker2", username: "maker2" }, attachments: [zipFile("zb1"), mochyPackFile("mpBundle")] };
const rolesGiven: string[] = [];
let roleFails = false;

// an older zip still in the free post, for /update to pick; and what the bot answered each slash command
const olderZip = { id: "999", content: "older one", author: { id: "maker", username: "maker" }, attachments: [{ id: "a999", filename: "old.zip", size: zipBytes.length, url: "https://cdn.test/999.zip" }] };
const chatter = { id: "1002", content: "nice", author: { id: "fan", username: "fan" }, attachments: [] };
const answers: string[] = [];
// zips posted later, newest first, put at the top of the free post
const later: Array<typeof olderZip> = [];

const deletedMessages: string[] = [];
// what the module form changed on a post: its name, its tags
const postChanges: Array<{ post: string; change: { name?: string; applied_tags?: string[] } }> = [];
// every card the bot posts in a channel, like a publish card in its post, read like an answer: [title] words
const botPosts: Array<{ channel: string; card: string }> = [];
// what /embed posted as the bot: the card, and the files sent with it by name
const postedCards: Array<{ channel: string; embeds: any[]; attachments?: any[]; files: string[] }> = [];
let botCalls = 0;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  const auth = new Headers(init?.headers).get("Authorization") ?? "";
  const ok = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
  if (url.hostname === "cdn.test") {
    if (url.pathname.endsWith(".mochypck")) {
      const data = url.pathname.includes("big") ? bigPackBytes : packBytes;
      const range = new Headers(init?.headers).get("Range");
      const match = range?.match(/^bytes=(\d+)-(\d+)$/);
      if (match) {
        packDownloads.range++;
        const start = Number(match[1]);
        const end = Math.min(Number(match[2]), data.length - 1);
        return new Response(data.subarray(start, end + 1) as BodyInit, {
          status: 206,
          headers: { "Content-Range": `bytes ${start}-${end}/${data.length}` },
        });
      }
      packDownloads.full++;
      return new Response(data as BodyInit);
    }
    if (url.pathname.endsWith(".png")) return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { "Content-Type": "image/png" } });
    return new Response(zipBytes);
  }
  const path = url.pathname.replace("/api/v10", "");
  if (path === "/oauth2/token") {
    const code = new URLSearchParams(String(init?.body)).get("code") ?? "";
    return ok({ access_token: `token-${code}`, refresh_token: "r", expires_in: 3600 });
  }
  if (path.startsWith("/webhooks/client/")) {
    const method = init?.method ?? "GET";
    // a card shows as [its title] and its words, so tests can read it like a plain answer
    const sent = (init?.body ? JSON.parse(String(init.body)) : {}) as { content?: string; embeds?: Array<{ title: string; description?: string }> };
    const content = sent.embeds?.length ? sent.embeds.map((e) => `[${e.title}] ${e.description ?? ""}`).join(" ") : (sent.content ?? "");
    answers.push(method === "PATCH" ? content : method === "POST" ? `public: ${content}` : "private answer cleared");
    return ok({});
  }
  if (auth.startsWith("Bot ")) {
    botCalls++;
    if (init?.method === "DELETE" && path.includes("/messages/")) {
      deletedMessages.push(path);
      return new Response(null, { status: 204 });
    }
    if (init?.method === "POST" && typeof init.body === "string" && /^\/channels\/[^/]+\/messages$/.test(path)) {
      const sent = JSON.parse(init.body) as { embeds?: Array<{ title?: string; description?: string }> };
      if (sent.embeds?.length) botPosts.push({ channel: path.split("/")[2], card: sent.embeds.map((e) => `[${e.title}] ${e.description ?? ""}`).join(" ") });
    }
    // the cards channel takes the bot's posts, the closed one says no like a channel it can't send in
    const cardChannel = init?.method === "POST" ? path.match(/^\/channels\/(cards|closed)\/messages$/)?.[1] : undefined;
    if (cardChannel === "closed") return new Response('{"message": "Missing Permissions", "code": 50013}', { status: 403 });
    if (cardChannel) {
      const form = init?.body instanceof FormData ? init.body : null;
      const sent = JSON.parse(form ? String(form.get("payload_json")) : String(init?.body));
      const files = form ? [...form.entries()].filter(([key]) => key.startsWith("files[")).map(([, file]) => (file as File).name) : [];
      postedCards.push({ channel: cardChannel, embeds: sent.embeds, attachments: sent.attachments, files });
      return ok({ id: `m${postedCards.length}`, channel_id: cardChannel });
    }
    // a post renamed or tagged by the module form
    if (init?.method === "PATCH" && /^\/channels\/\d+$/.test(path)) {
      postChanges.push({ post: path.split("/")[2], change: JSON.parse(String(init.body)) });
      return ok({});
    }
    if (init?.method === "PUT" && path === "/applications/client/guilds/g/commands") {
      return ok([]);
    }
    if (init?.method === "PUT" && path.startsWith("/guilds/g/members/")) {
      if (roleFails) return new Response('{"message": "Missing Permissions"}', { status: 403 });
      rolesGiven.push(path);
      return new Response(null, { status: 204 });
    }
    const routes: Record<string, unknown> = {
      "/guilds/g": { id: "g", owner_id: "owner", roles: [{ id: "g", permissions: View }, { id: "buyer", permissions: "0" }] },
      "/guilds/g/threads/active": { threads: [freeThread, hiddenThread, packThread] },
      "/channels/free": { available_tags: [{ id: "t-looks", name: "Looks" }, { id: "t-ai", name: "Contains AI Assets" }, { id: "t-fullai", name: "Fully AI Generated" }], permission_overwrites: [] },
      "/channels/paid": { available_tags: [], permission_overwrites: [{ id: "g", type: 0, allow: "0", deny: View }, { id: "buyer", type: 0, allow: View, deny: "0" }] },
      "/channels/free/threads/archived/public": { threads: [], has_more: false },
      "/channels/paid/threads/archived/public": { threads: [paidThread], has_more: false },
      "/channels/1001/messages": hideEverything ? [{ ...hidden, id: "1001" }] : [...later, ...post("1001")],
      "/channels/2001/messages": post("2001"),
      "/channels/1001": freeThread,
      "/channels/1001/messages/1001": post("1001")[0],
      "/channels/1001/messages/999": olderZip,
      "/channels/1001/messages/1002": chatter,
      "/channels/1001/messages/1004": withPicture,
      "/channels/1001/messages/1005": twoPictures,
      "/channels/3001": hiddenThread,
      "/channels/3001/messages": [hiddenPublish, ...post("3001")],
      "/channels/3001/messages/3001": post("3001")[0],
      "/channels/3001/messages/3004": hiddenPublish,
      "/channels/3001/messages/3005": githubLink,
      "/channels/3001/messages/3006": webPage,
      "/channels/3001/messages/3007": packMessage,
      "/channels/3001/messages/3008": lonelyPack,
      "/channels/4001": packThread,
      "/channels/4001/messages": [mochyPackSplitBundle, mochyPackSplitLink, mochyPackBigUpdate, mochyPackBannerReply, mochyPackStarter],
      "/channels/4001/messages/4001": mochyPackStarter,
      "/channels/4001/messages/4002": mochyPackBannerReply,
      "/channels/4001/messages/4003": mochyPackBigUpdate,
      "/channels/4001/messages/4004": mochyPackSplitLink,
      "/channels/4001/messages/4005": mochyPackSplitBundle,
      "/channels/1001/messages/1006": hidden,
      "/channels/2001/messages/2001": post("2001")[0],
    };
    return path in routes ? ok(routes[path]) : new Response("{}", { status: 404 });
  }
  const person = people[auth.replace("Bearer ", "")];
  if (!person) return new Response("{}", { status: 401 });
  if (path === "/users/@me") return ok({ id: person.id, username: person.id, avatar: null });
  if (path === "/users/@me/guilds/g/member") return person.roles ? ok({ roles: person.roles }) : new Response("{}", { status: 404 });
  return new Response("{}", { status: 404 });
}) as typeof fetch;

// discord's half of the slash command signing, with a key made just for the tests
const keys = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
const publicKey = Buffer.from(await crypto.subtle.exportKey("raw", keys.publicKey)).toString("hex");

const env: Env = {
  DB: memoryD1(),
  PRESENCE: { idFromName: () => "bot", get: () => ({ fetch: async () => new Response("{}") }) },
  TALKER: { idFromName: () => "talker", get: () => ({ fetch: async () => new Response("ok") }) },
  BOT_TOKEN: "bot",
  CLIENT_SECRET: "secret",
  STORE_KEY: "test-store-key",
  CLIENT_ID: "client",
  PUBLIC_KEY: publicKey,
  GUILD_ID: "g",
  FORUMS: '[{"id": "free"}, {"id": "paid", "paid": true}]',
  INVITE_URL: "https://discord.gg/test",
  PUBLISHER_ROLE: "role-publisher",
  CHART_ROLES: "chart-role, other-chart-role",
  MOD_ROLES: "junior-role",
  APP_REDIRECT: "mochy-modules://signed-in",
};
const pending: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
// signs the way an official build does: over the time, the method, the path and the session, or the sign-in's state
async function sign(method: string, path: string, extra: string, key = env.STORE_KEY, time = Math.floor(Date.now() / 1000)) {
  const hmac = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = Buffer.from(await crypto.subtle.sign("HMAC", hmac, new TextEncoder().encode(`${time}\n${method}\n${path}\n${extra}`))).toString("hex");
  return { time: String(time), signature };
}

async function call(path: string, session?: string, method = "GET", signed = true, targetEnv = env): Promise<Response> {
  const url = new URL(`https://feed.test${path}`);
  const headers: Record<string, string> = session ? { Authorization: `Bearer ${session}` } : {};
  if (signed && url.pathname === "/login") {
    const { time, signature } = await sign("GET", "/login", url.searchParams.get("state") ?? "");
    url.searchParams.set("t", time);
    url.searchParams.set("sig", signature);
  } else if (signed) {
    const { time, signature } = await sign(method, url.pathname, session ?? "");
    headers["X-Mochy-Time"] = time;
    headers["X-Mochy-Sign"] = signature;
  }
  return worker.fetch(new Request(url, { method, headers }), targetEnv, ctx);
}

// signs in with a pretend discord code and digs the session out of the page that sends the browser back to the app
async function signIn(who: string): Promise<string> {
  const start = await call("/login?state=abcdefghijklmnop1234");
  assert.equal(start.status, 302);
  const location = start.headers.get("Location") ?? "";
  assert.match(location, /scope=identify\+guilds\.members\.read/);
  const oauthState = new URL(location).searchParams.get("state") ?? "";
  const page = await (await call(`/callback?code=${who}&state=${encodeURIComponent(oauthState)}`)).text();
  const session = page.match(/session=([0-9a-f]{64})/)?.[1];
  assert.ok(session, "the page back to the app carries a session");
  assert.match(page, /state=abcdefghijklmnop1234/);
  return session;
}

// what /publish leaves behind, for the two posts the round trip expects in the store
const listing = { publisher: "maker", description: "", banner: null, previews: [], icon: null, publishedAt: 1 };

test("the whole round trip", async () => {
  await putJson(env, "listing:1001", listing);
  await putJson(env, "listing:2001", listing);
  const member = await signIn("member");
  // nothing read yet: the first ask starts the cron's work and says to come back
  assert.equal((await call("/modules", member)).status, 503);
  await Promise.all(pending);
  await worker.scheduled({}, env, ctx);
  await Promise.all(pending);

  const listed = (await (await call("/modules", member)).json()) as { me: { name: string; member: boolean }; modules: Array<Record<string, unknown>> };
  assert.deepEqual([listed.me.name, listed.me.member], ["u1", true]);
  const byName = Object.fromEntries(listed.modules.map((m) => [m.id, m]));
  assert.equal(listed.modules.length, 2);
  assert.equal(byName["1001"].name, "Liquid Glass");
  assert.equal(byName["1001"].moduleId, "liquid-glass");
  assert.equal(byName["1001"].kind, "look");
  assert.equal(byName["1001"].locked, false);
  assert.equal(byName["2001"].paid, true);
  assert.equal(byName["2001"].locked, true);
  assert.equal(byName["1001"].icon, "https://feed.test/icons/1001");

  const icon = await call("/icons/1001");
  assert.equal(icon.headers.get("Content-Type"), "image/png");

  const free = await call("/modules/1001/zip", member);
  assert.equal(free.status, 200);
  assert.equal((await free.arrayBuffer()).byteLength, zipBytes.length);
  assert.equal((await call("/modules/2001/zip", member)).status, 403);

  const buyer = await signIn("buyer");
  const bought = (await (await call("/modules", buyer)).json()) as { modules: Array<Record<string, unknown>> };
  assert.equal(bought.modules.find((m) => m.id === "2001")?.locked, false);
  assert.equal((await call("/modules/2001/zip", buyer)).status, 200);

  const outsider = await signIn("outsider");
  const refused = await call("/modules", outsider);
  assert.equal(refused.status, 403);
  assert.equal(((await refused.json()) as { error: string }).error, "not_member");
  assert.equal((await call("/modules", "0".repeat(64))).status, 401);

  // a second run with nothing new in the posts reads no messages and no zips again
  const before = botCalls;
  await worker.scheduled({}, env, ctx);
  await Promise.all(pending);
  const perRun = botCalls - before;
  assert.ok(perRun <= 6, `an unchanged run asked discord ${perRun} times`);

  await call("/signout", member, "POST");
  assert.equal((await call("/modules", member)).status, 401);
});

// sends a slash command the way discord does, signed, and waits for the bot's answer
async function slash(body: Record<string, unknown>, sign = true): Promise<{ status: number; type?: number; data?: any; answer?: string }> {
  const text = JSON.stringify({ application_id: "client", token: "t", ...body });
  const timestamp = "1700000000";
  const signature = await crypto.subtle.sign({ name: "Ed25519" }, keys.privateKey, new TextEncoder().encode(timestamp + (sign ? text : "tampered")));
  const headers = { "X-Signature-Ed25519": Buffer.from(signature).toString("hex"), "X-Signature-Timestamp": timestamp };
  const answered = answers.length;
  const response = await worker.fetch(new Request("https://feed.test/interactions", { method: "POST", body: text, headers }), env, ctx);
  await Promise.all(pending);
  if (response.status !== 200) return { status: response.status };
  const reply = (await response.json()) as { type: number; data?: any };
  return { status: 200, type: reply.type, data: reply.data, answer: answers.slice(answered).join(" | ") };
}

// the id in a command's private answer, the link to its form on mochy.fun
const formId = (answer?: string) => answer?.match(/\/modulesubmissions\/([0-9a-f]{32})/)?.[1];

// signs in on a module form the way a browser does: discord's page, the callback, then the ticket swapped for the form's cookie
async function formSignIn(id: string, who: string): Promise<string> {
  const start = await worker.fetch(new Request(`https://mochy.fun/modulesubmissions/signin?s=${id}`), env, ctx);
  assert.equal(start.status, 302);
  const location = new URL(start.headers.get("Location") ?? "");
  assert.equal(location.searchParams.get("scope"), "identify");
  const back = await worker.fetch(new Request(`https://feed.test/callback?code=${who}&state=${encodeURIComponent(location.searchParams.get("state") ?? "")}`), env, ctx);
  const ticket = (back.headers.get("Location") ?? "").match(/\/modulesubmissions\/[0-9a-f]{32}#ticket=([0-9a-f]{48})$/)?.[1];
  assert.ok(ticket, "the callback sends the browser back to the form with a ticket");
  const session = await worker.fetch(new Request("https://mochy.fun/modulesubmissions/api/session", { method: "POST", body: JSON.stringify({ ticket }), headers: { "Content-Type": "application/json" } }), env, ctx);
  return (session.headers.get("Set-Cookie") ?? "").split(";")[0];
}

async function formCall(path: string, cookie: string, method = "GET", body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  const init: RequestInit = { method, headers: { Cookie: cookie, ...headers } };
  if (body instanceof Uint8Array) init.body = body as BodyInit;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)["Content-Type"] = "application/json";
  }
  return worker.fetch(new Request(`https://mochy.fun${path}`, init), env, ctx);
}

// the maker's half of a module command: open the form from its private answer, sign in, send it; done is what the form says, card what landed in the post
async function viaForm(ran: Promise<{ answer?: string }> | { answer?: string }, who: string, answers: Record<string, unknown> = {}): Promise<{ status: number; facts: any; done?: string; notes?: string[]; message?: string; card: string }> {
  const { answer } = await ran;
  const id = formId(answer);
  assert.ok(id, `a form link, not: ${answer}`);
  const cookie = await formSignIn(id, who);
  const facts = await (await formCall(`/modulesubmissions/api/${id}`, cookie)).json() as any;
  // a look needs a preview, so one goes up first like the maker would add it
  const previews = facts.previewsRequired && !facts.previews.length && !("previews" in answers)
    ? [((await (await formCall(`/modulesubmissions/api/${id}/picture`, cookie, "PUT", new Uint8Array([137, 80, 78, 71]), { "Content-Type": "image/png" })).json()) as { id: string }).id]
    : undefined;
  const before = botPosts.length;
  const sent = await formCall(`/modulesubmissions/api/${id}`, cookie, "POST", { ai: "none", ...(facts.kind === "publish" ? { name: facts.name } : {}), ...(previews ? { previews } : {}), ...answers });
  await Promise.all(pending);
  const body = await sent.json() as { done?: string; notes?: string[]; message?: string; error?: string };
  if (sent.status !== 200) console.log(`form ${id} for ${who} said ${sent.status}: ${JSON.stringify(body)} (facts: ${JSON.stringify(facts).slice(0, 300)})`);
  return { status: sent.status, facts, ...body, card: botPosts.slice(before).map((p) => p.card).join(" | ") };
}

// what a done command looks like: the private answer, the public message, and the private answer cleared away
const done = (text: string) => `${text} | public: ${text} | private answer cleared`;
// a publish or an update says it privately in words, then posts its card for everyone
const carded = (text: string, card: string) => `${text} | public: ${card} | private answer cleared`;
const updated = carded("Updated **Liquid Glass** to 2.2.", "[⬆️ Liquid Glass 2.2] ");
// what the form says once an update is sent, and the card it leaves in the post
const updatedNow = ["Updated Liquid Glass to 2.2.", "[⬆️ Liquid Glass 2.2] "];
const sentAndCard = (sent: { done?: string; card: string }) => [sent.done, sent.card];

const command = (name: string, who: string, message: string, permissions = "0", channel = "1001") =>
  slash({ type: 2, channel_id: channel, data: { name, options: [{ name: "message", value: message }] }, member: { user: { id: who }, permissions } });
const update = (who: string, message: string, permissions = "0", channel = "1001") => command("update", who, message, permissions, channel);

test("/update picks a message's zip and keeps it", async () => {
  assert.equal((await slash({ type: 1 }, false)).status, 401);
  assert.equal((await slash({ type: 1 })).type, 1);

  // the command answers privately with the form, and the post only takes the new zip once the form is sent
  const asked = await update("maker", "https://discord.com/channels/916351383341522994/1001/999");
  assert.equal(asked.type, 5);
  assert.match(asked.answer ?? "", /^Finish this update on this form: https:\/\/mochy\.fun\/modulesubmissions\/[0-9a-f]{32}\n/);
  assert.deepEqual(sentAndCard(await viaForm(asked, "maker")), updatedNow);
  assert.deepEqual(sentAndCard(await viaForm(update("maker", "999"), "maker")), updatedNow);
  assert.equal((await getJson<{ modules: Array<{ id: string; zip: { message: string } }> }>(env, "index"))?.modules.find((m) => m.id === "1001")?.zip.message, "999");

  // the next cron run keeps the pick even though a newer zip from the author sits in the post
  freeThread.last_message_id = "1003";
  await worker.scheduled({}, env, ctx);
  await Promise.all(pending);
  assert.equal((await getJson<{ modules: Array<{ id: string; zip: { message: string } }> }>(env, "index"))?.modules.find((m) => m.id === "1001")?.zip.message, "999");

  // but a zip the author posts after the pick takes over
  later.unshift({ ...olderZip, id: String(1n << 62n), attachments: [{ ...olderZip.attachments[0], id: "a-new" }] });
  freeThread.last_message_id = String(1n << 62n);
  await worker.scheduled({}, env, ctx);
  await Promise.all(pending);
  assert.equal((await getJson<{ modules: Array<{ id: string; zip: { message: string } }> }>(env, "index"))?.modules.find((m) => m.id === "1001")?.zip.message, String(1n << 62n));

  assert.match((await update("fan", "999")).answer ?? "", /Only the person who made this post can change it/);
  assert.deepEqual(sentAndCard(await viaForm(update("mod", "999", String(1n << 34n)), "mod")), updatedNow);
  assert.match((await update("maker", "1002")).answer ?? "", /couldn't find a \.zip/);
  assert.match((await update("maker", "999", "0", "elsewhere")).answer ?? "", /isn't in a module post/);
  assert.match((await update("maker", "not a link")).answer ?? "", /copy its link/);
});

test("publishing fills the store page", async () => {
  const listed = async () => {
    const member = await signIn("member");
    const body = (await (await call("/modules", member)).json()) as { modules: Array<Record<string, any>> };
    return Object.fromEntries(body.modules.map((m) => [m.id, m]));
  };
  const asMaker = { user: { id: "maker" }, permissions: "0" };
  assert.equal((await listed())["3001"], undefined, "a post nobody published stays out of the store");
  assert.match((await command("update", "maker2", "3004", "0", "3001")).answer ?? "", /Run \/publish on it first/);
  assert.match((await command("publish", "maker2", "1002", "0", "1001")).answer ?? "", /Only the person who made this post/);

  // the command only offers the form; the store page is made once the form is sent, with the picture from the post as its banner
  const asked = await command("publish", "maker2", "3004", "0", "3001");
  assert.match(asked.answer ?? "", /^Finish publishing on this form: https:\/\/mochy\.fun\/modulesubmissions\/[0-9a-f]{32}\n/);
  assert.equal((await listed())["3001"], undefined, "nothing is published before the form is sent");
  const published = await viaForm(asked, "maker2", { ai: "contains" });
  assert.equal(published.facts.version, "2.2");
  assert.equal(published.facts.versionFixed, true, "a zip's version comes from its manifest");
  assert.deepEqual(sentAndCard(published), ["Published Unlisted Thing 2.2.", "[📦 Unlisted Thing 2.2] Fresh look."]);
  assert.deepEqual(rolesGiven, ["/guilds/g/members/maker2/roles/role-publisher"]);
  // the ai answer puts the forum's own tag on the post
  assert.deepEqual(postChanges.at(-1), { post: "3001", change: { applied_tags: ["t-ai"] } });
  let store = await listed();
  assert.equal(store["3001"].name, "Unlisted Thing");
  assert.equal(store["3001"].description, "Fresh look.");
  assert.equal(store["3001"].banner, "https://feed.test/pictures/3001/pic9");
  assert.equal(store["3001"].ai, "contains");
  assert.equal(typeof store["3001"].updated, "number");

  // the liquid glass post's pictures go on the /edit form: previews uploaded in the order picked, a banner from a link, an icon uploaded
  const editing = await slash({ type: 2, channel_id: "1001", data: { name: "edit" }, member: asMaker });
  const form = formId(editing.answer) ?? "";
  const cookie = await formSignIn(form, "maker");
  const send = async (type = "image/webp", bytes = new Uint8Array([1, 2, 3])) => formCall(`/modulesubmissions/api/${form}/picture`, cookie, "PUT", bytes, { "Content-Type": type });
  const upload = async () => (await (await send()).json()) as { id: string; url: string };
  const [first, second, icon, leftOut] = [await upload(), await upload(), await upload(), await upload()];
  assert.match(first.url, /^https:\/\/mochy\.fun\/pictures\/1001\/u[0-9a-f]{16}$/);
  const linked = (await (await formCall(`/modulesubmissions/api/${form}/picture-link`, cookie, "POST", { url: "https://cdn.test/pic1.png" })).json()) as { id: string };
  assert.ok(linked.id, "a picture from a link is copied in");
  assert.equal((await send("text/plain")).status, 415, "only pictures");
  assert.equal((await send("image/png", new Uint8Array(2 * 1024 * 1024 + 1))).status, 413, "pictures are shrunk before they're sent");
  assert.equal((await formCall(`/modulesubmissions/api/${form}/picture-link`, cookie, "POST", { url: "http://cdn.test/pic1.png" })).status, 400, "only https links");
  const saved = await formCall(`/modulesubmissions/api/${form}`, cookie, "POST", { ai: "none", previews: [second.id, first.id], banner: linked.id, icon: icon.id });
  assert.equal(((await saved.json()) as { done: string }).done, "Saved your changes to Liquid Glass.");
  store = await listed();
  assert.deepEqual(store["1001"].previews, [`https://feed.test/pictures/1001/${second.id}`, `https://feed.test/pictures/1001/${first.id}`]);
  assert.equal(store["1001"].banner, `https://feed.test/pictures/1001/${linked.id}`);
  assert.equal(store["1001"].icon, `https://feed.test/pictures/1001/${icon.id}`);
  const served = await call(`/pictures/1001/${first.id}`);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get("Content-Type"), "image/webp");
  assert.equal((await call(`/pictures/1001/${leftOut.id}`)).status, 404, "a picture sent but left out is cleared away");
  assert.equal((await formCall(`/modulesubmissions/api/${form}`, cookie)).status, 404, "a sent form is done");

  // a form only opens for the one who ran the command, and the page asks anyone else to sign in
  const other = formId((await slash({ type: 2, channel_id: "1001", data: { name: "edit" }, member: asMaker })).answer) ?? "";
  assert.equal((await formCall(`/modulesubmissions/api/${other}`, "")).status, 401);
  assert.equal(((await (await formCall(`/modulesubmissions/api/${other}`, "")).json()) as { signIn: string }).signIn, `/modulesubmissions/signin?s=${other}`);
  assert.equal((await formCall(`/modulesubmissions/api/${other}`, await formSignIn(other, "fan"))).status, 403);
  const page = await worker.fetch(new Request(`https://mochy.fun/modulesubmissions/${other}`), env, ctx);
  assert.equal(page.headers.get("Content-Type"), "text/html; charset=utf-8");
  assert.match(await page.text(), new RegExp(`data-id="${other}"`));
  // a look needs at least one preview
  const empty = await formCall(`/modulesubmissions/api/${other}`, await formSignIn(other, "maker"), "POST", { ai: "none", previews: [] });
  assert.equal(empty.status, 422);
  assert.match(((await empty.json()) as { message: string }).message, /at least one preview/);

  // a new zip with a picture next to it keeps the banner the store page already has
  assert.deepEqual(sentAndCard(await viaForm(command("update", "maker", "1004"), "maker")), updatedNow);
  assert.equal((await listed())["1001"].banner, `https://feed.test/pictures/1001/${linked.id}`);

  // renaming the forum post renames the module at the next cron run
  hiddenThread.name = "[LOOKS] Renamed Thing";
  await worker.scheduled({}, env, ctx);
  await Promise.all(pending);
  assert.equal((await listed())["3001"].name, "Renamed Thing");
  // and a new name on the form renames the post, the [TAG] in front kept
  await viaForm(command("publish", "maker2", "3004", "0", "3001"), "maker2", { name: "Brand New Thing", ai: "none" });
  assert.deepEqual(postChanges.at(-1), { post: "3001", change: { name: "[LOOKS] Brand New Thing" } });

  // without the right to hand out roles the publish still goes through, and only the publisher hears about the role
  roleFails = true;
  const again = await viaForm(command("publish", "maker2", "3004", "0", "3001"), "maker2", { ai: "none" });
  assert.deepEqual(again.notes, ["Published, but I couldn't hand out the publisher role. The bot needs Manage Roles, with its own role above that one."]);
  assert.equal(again.card, "[📦 Renamed Thing 2.2] Fresh look.");
});

test("publishing by link or as a web page, and hidden messages", async () => {
  const member = await signIn("member");
  const listed = async () => Object.fromEntries(((await (await call("/modules", member)).json()) as { modules: Array<Record<string, any>> }).modules.map((m) => [m.id, m]));

  assert.match((await command("publish", "maker", "1006")).answer ?? "", /Turn on Message Content Intent/);

  roleFails = false;
  // publishing again keeps the banner it has, unless the form picks the picture in the post
  assert.equal((await viaForm(command("publishlink", "maker2", "3005", "0", "3001"), "maker2", { banner: "post" })).card, "[📦 Renamed Thing] Get it here and enjoy");
  let store = await listed();
  assert.equal(store["3001"].install, "link");
  assert.equal(store["3001"].link, "https://github.com/someone/glass-module");
  assert.equal(store["3001"].description, "Get it here and enjoy");
  assert.equal(store["3001"].author, "Maker Two");
  assert.equal(store["3001"].banner, "https://feed.test/pictures/3001/pic7");
  assert.ok(Math.abs(store["3001"].updated - Date.now()) < 60_000, "a linked module was updated when it was published");
  assert.equal((await call("/modules/3001/zip", member)).status, 404, "a linked module has no zip to hand out");
  assert.match((await command("update", "maker2", "3004", "0", "3001")).answer ?? "", /published as a link/);

  assert.equal((await viaForm(command("publishweb", "maker2", "3006", "0", "3001"), "maker2")).card, "[📦 Renamed Thing] Try it on .");
  assert.match((await command("publishweb", "maker2", "3004", "0", "3001")).answer ?? "", /message with the web page's link\. You'll pick its pictures on the form/);

  // the cron keeps a web module as it is, and a post whose messages all come back hidden keeps its zip instead of leaving the store
  hideEverything = true;
  freeThread.last_message_id = "1007";
  await worker.scheduled({}, env, ctx);
  await Promise.all(pending);
  store = await listed();
  assert.equal(store["3001"].install, "web");
  assert.equal(store["3001"].link, "https://example.com/glass");
  assert.equal(store["1001"].install, "zip");
  assert.ok(store["1001"].size > 0, "the hidden post kept its zip");
  hideEverything = false;
});

test("the chart keepers fill best from community", async () => {
  const member = await signIn("member");
  const setChart = (who: string, lvl: number, post: string) =>
    slash({ type: 2, channel_id: "elsewhere", data: { name: "setchart", options: [{ name: "lvl", value: lvl }, { name: "post", value: post }] }, member: { user: { id: who }, permissions: who === "owner" ? String(1n << 3n) : "0", roles: who === "keeper" ? ["chart-role"] : who === "other-keeper" ? ["other-chart-role"] : [] } });
  const store = async () => (await (await call("/modules", member)).json()) as { chart: string[]; categories: string[] };

  assert.match((await setChart("maker", 1, "1001")).answer ?? "", /Only the chart keepers and the server's admins/);
  // the owner and admins have administrator, which is enough on its own
  assert.equal((await setChart("owner", 4, "1001")).answer, done("**Liquid Glass** is #4 on the chart."));
  assert.equal((await setChart("keeper", 1, "https://discord.com/channels/916351383341522994/1001")).answer, done("**Liquid Glass** is #1 on the chart."));
  assert.equal((await setChart("other-keeper", 3, "3001")).answer, done("**Renamed Thing** is #3 on the chart."));
  assert.deepEqual((await store()).chart, ["1001", "3001"]);
  // moving a module clears its old spot, and clear empties one
  await setChart("keeper", 2, "1001");
  assert.deepEqual(await getJson(env, "chart"), [null, "1001", "3001", null, null]);
  assert.equal((await setChart("keeper", 3, "clear")).answer, done("Spot 3 on the chart is empty now."));
  assert.deepEqual((await store()).chart, ["1001"]);
  assert.match((await setChart("keeper", 6, "1001")).answer ?? "", /from 1 to 5/);
  assert.match((await setChart("keeper", 1, "nonsense")).answer ?? "", /its link, or its id/);
  assert.deepEqual((await store()).categories, ["Looks"], "the forum tags are the store's categories");
});

test("only official builds get in", async () => {
  const member = await signIn("member");
  const turnedAway = async (response: Response) => {
    assert.equal(response.status, 403);
    assert.equal(((await response.json()) as { error: string }).error, "unofficial_build");
  };
  await turnedAway(await call("/modules", member, "GET", false));
  await turnedAway(await call("/login?state=abcdefghijklmnop1234", undefined, "GET", false));
  // jumping straight to /callback without a signed /login, or replaying a used state, is turned away
  await turnedAway(await call("/callback?code=member&state=forgedstate12345678", undefined, "GET", false));
  await turnedAway(await call("/callback?code=member&state=abcdefghijklmnop1234", undefined, "GET", false));
  // signing out also requires an official build signature
  await turnedAway(await call("/signout", member, "POST", false));
  // a fork's own key, a signature for another path, and one from ten minutes ago are all turned away
  const forged = await sign("GET", "/modules", member, "a-fork-key");
  await turnedAway(await worker.fetch(new Request("https://feed.test/modules", { headers: { Authorization: `Bearer ${member}`, "X-Mochy-Time": forged.time, "X-Mochy-Sign": forged.signature } }), env, ctx));
  const elsewhere = await sign("GET", "/me", member);
  await turnedAway(await worker.fetch(new Request("https://feed.test/modules", { headers: { Authorization: `Bearer ${member}`, "X-Mochy-Time": elsewhere.time, "X-Mochy-Sign": elsewhere.signature } }), env, ctx));
  const stale = await sign("GET", "/modules", member, env.STORE_KEY, Math.floor(Date.now() / 1000) - 600);
  await turnedAway(await worker.fetch(new Request("https://feed.test/modules", { headers: { Authorization: `Bearer ${member}`, "X-Mochy-Time": stale.time, "X-Mochy-Sign": stale.signature } }), env, ctx));
  assert.equal((await call("/modules", member)).status, 200, "an official build still gets in");
  // pictures need no signature so coil can load store art directly; signed /signout still works
  const art = (await getJson<{ banner: { id: string } }>(env, "listing:3001"))?.banner.id;
  assert.equal((await call(`/pictures/3001/${art}`, undefined, "GET", false)).status, 200);
  assert.equal((await call("/signout", member, "POST", true)).status, 200);
});

test("a module pack holds several zips and links", async () => {
  const member = await signIn("member");
  const listed = async () => Object.fromEntries(((await (await call("/modules", member)).json()) as { modules: Array<Record<string, any>> }).modules.map((m) => [m.id, m]));
  assert.match((await command("modulepack", "maker2", "3008", "0", "3001")).answer ?? "", /at least two modules/);
  assert.equal((await viaForm(command("modulepack", "maker2", "3007", "0", "3001"), "maker2")).card, "[📦 Renamed Thing] Two looks and more: and");
  const pack = (await listed())["3001"];
  assert.equal(pack.install, "pack");
  assert.equal(pack.description, "Two looks and more: and");
  assert.equal(pack.size, zipBytes.length * 2);
  assert.deepEqual(pack.pack.map((item: { kind: string; name: string }) => [item.kind, item.name]), [["zip", "Liquid Glass"], ["zip", "Liquid Glass"], ["link", "Neon Player"], ["link", "example.com"]]);
  assert.equal(pack.pack[0].icon, "https://feed.test/pictures/3001/iz1");
  assert.equal(pack.pack[2].link, "https://github.com/someone/neon");
  // each zip comes down on its own, and a pack has none of its own
  assert.equal((await call("/modules/3001/zip?item=z2", member)).status, 200);
  assert.equal((await call("/modules/3001/zip?item=nope", member)).status, 404);
  assert.equal((await call("/modules/3001/zip", member)).status, 404);
  assert.match((await command("update", "maker2", "3004", "0", "3001")).answer ?? "", /This one is a pack/);
});

// a command that answers straight away, with what it said and whether everyone sees it
async function quick(name: string, onlyYou = false): Promise<string> {
  const text = JSON.stringify({ application_id: "client", token: "t", type: 2, data: { name } });
  const signature = await crypto.subtle.sign({ name: "Ed25519" }, keys.privateKey, new TextEncoder().encode("1" + text));
  const response = await worker.fetch(new Request("https://feed.test/interactions", { method: "POST", body: text, headers: { "X-Signature-Ed25519": Buffer.from(signature).toString("hex"), "X-Signature-Timestamp": "1" } }), env, ctx);
  const body = (await response.json()) as { type: number; data: { content: string; flags?: number } };
  assert.equal(body.type, 4);
  assert.equal(body.data.flags, onlyYou ? 1 << 6 : undefined);
  return body.data.content;
}

test("/whatis, /src and /web answer everyone with their links", async () => {
  assert.equal(await quick("whatis"), "here son https://realidkroo.github.io/Mochy-Music/wiki/#modules-types");
  assert.equal(await quick("src"), "https://github.com/ryukeicii/mochy-modulebot");
  assert.equal(await quick("web"), "Here's Mochy for PC (Linux, Windows, macOS) and Android, all on our website: https://mochy.fun");
});

test("/help lists every command, only for whoever asked", async () => {
  const help = await quick("help", true);
  for (const command of CommandList) assert.equal(help.includes(`\`/${command.name}\``), !command.ownerOnly, `/help ${command.ownerOnly ? "leaves out" : "mentions"} /${command.name}`);
  assert.ok(help.length < 2000, "fits in one discord message");
  for (const command of CommandList) assert.ok(command.description.length <= 100, `/${command.name}'s description fits discord`);
});

test("/publish with a separate module arg and /unpublish remove a post cleanly", async () => {
  const member = await signIn("member");
  const listed = async () => (await (await call("/modules", member)).json()) as { chart: string[]; modules: Array<Record<string, any>> };

  // /publish accepts a forum post link (2 ids -> starter message) paired with a full message link for the zip
  const postLinkPublish = await slash({
    type: 2,
    channel_id: "elsewhere",
    data: {
      name: "publish",
      options: [
        { name: "message", value: "https://discord.com/channels/916351383341522994/3001" },
        { name: "module", value: "https://discord.com/channels/916351383341522994/3001/3004" },
      ],
    },
    member: { user: { id: "maker2" }, permissions: "0" },
  });
  assert.equal((await viaForm(postLinkPublish, "maker2")).card, "[📦 Renamed Thing 2.2] a glass for the bars");

  // /publish [msg with description + picture] [msg with zip]
  const splitZip = await slash({
    type: 2,
    channel_id: "3001",
    data: { name: "publish", options: [{ name: "message", value: "3005" }, { name: "module", value: "3001" }] },
    member: { user: { id: "maker2" }, permissions: "0" },
  });
  assert.equal((await viaForm(splitZip, "maker2", { banner: "post" })).card, "[📦 Renamed Thing 2.2] Get it here https://github.com/someone/glass-module and enjoy");
  let store = await listed();
  let mod = store.modules.find((m) => m.id === "3001");
  assert.equal(mod?.install, "zip");
  assert.equal(mod?.banner, "https://feed.test/pictures/3001/pic7");

  // /publish [msg with picture] [direct github link]
  const splitLink = await slash({
    type: 2,
    channel_id: "3001",
    data: { name: "publish", options: [{ name: "message", value: "3005" }, { name: "module", value: "https://github.com/someone/other-module" }] },
    member: { user: { id: "maker2" }, permissions: "0" },
  });
  assert.equal((await viaForm(splitLink, "maker2")).card, "[📦 Renamed Thing] Get it here https://github.com/someone/glass-module and enjoy");
  store = await listed();
  mod = store.modules.find((m) => m.id === "3001");
  assert.equal(mod?.install, "link");
  assert.equal(mod?.link, "https://github.com/someone/other-module");

  // discord cdn file links are refused because they expire
  const cdnReject = await slash({
    type: 2,
    channel_id: "3001",
    data: { name: "publish", options: [{ name: "message", value: "3005" }, { name: "module", value: "https://cdn.discordapp.com/attachments/1/2/mod.zip" }] },
    member: { user: { id: "maker2" }, permissions: "0" },
  });
  assert.match(cdnReject.answer ?? "", /expire after a day/);

  // put it on the chart, confirm outsiders can't unpublish, then unpublish it and check both store and chart
  await slash({
    type: 2,
    channel_id: "elsewhere",
    data: { name: "setchart", options: [{ name: "lvl", value: 1 }, { name: "post", value: "3001" }] },
    member: { user: { id: "owner" }, permissions: String(1n << 3n), roles: [] },
  });
  assert.ok((await listed()).chart.includes("3001"));

  const denied = await slash({
    type: 2,
    channel_id: "3001",
    data: { name: "unpublish", options: [] },
    member: { user: { id: "fan" }, permissions: "0" },
  });
  assert.match(denied.answer ?? "", /Only the person who made this post can remove it/);

  const removed = await slash({
    type: 2,
    channel_id: "3001",
    data: { name: "unpublish", options: [] },
    member: { user: { id: "maker2" }, permissions: "0" },
  });
  assert.equal(removed.answer, done("Unpublished **Renamed Thing**. It's off the store now."));
  store = await listed();
  assert.equal(store.modules.find((m) => m.id === "3001"), undefined);
  assert.ok(!store.chart.includes("3001"));
  assert.equal(await getText(env, "listing:3001"), null);

  // running /unpublish again reports it isn't published
  const again = await slash({
    type: 2,
    channel_id: "elsewhere",
    data: { name: "unpublish", options: [{ name: "post", value: "https://discord.com/channels/916351383341522994/3001" }] },
    member: { user: { id: "mod" }, permissions: String(1n << 34n) },
  });
  assert.match(again.answer ?? "", /isn't in the store yet/);
});

test("d1 store chunks large blobs and expires timed keys", async () => {
  const big = new Uint8Array(BlobChunkBytes * 2 + 12345);
  for (let i = 0; i < big.length; i++) big[i] = (i * 31) & 0xff;
  await putBlob(env, "picture:9999:big", big, "image/webp");
  const loaded = await getBlob(env, "picture:9999:big");
  assert.ok(loaded);
  assert.equal(loaded.type, "image/webp");
  assert.equal(loaded.bytes.byteLength, big.byteLength);
  assert.deepEqual(loaded.bytes, big);

  // replacing a large blob with a smaller one drops the leftover chunks
  const small = new Uint8Array([1, 2, 3, 4]);
  await putBlob(env, "picture:9999:big", small, "image/png");
  const replaced = await getBlob(env, "picture:9999:big");
  assert.ok(replaced);
  assert.equal(replaced.type, "image/png");
  assert.deepEqual(replaced.bytes, small);

  // expired keys read as null and pruneExpired deletes them
  await putText(env, "session:expired", "old", -10);
  assert.equal(await getText(env, "session:expired"), null);
  await pruneExpired(env);
  const raw = await env.DB.prepare("SELECT key FROM kv WHERE key = ?").bind("session:expired").first();
  assert.equal(raw, null);
});

test("prompt buttons publish, update, dismiss and reject outsiders", async () => {
  const click = (who: string, customId: string, channel = "3001", promptMsg = "7777", permissions = "0") =>
    slash({
      type: 3,
      channel_id: channel,
      message: { id: promptMsg },
      data: { component_type: 2, custom_id: customId },
      member: { user: { id: who }, permissions },
    });

  // outsider cannot use the buttons
  const denied = await click("fan", "prompt:publish:3001:3004");
  assert.match(denied.answer ?? "", /Only the person who made this post/);
  assert.equal(deletedMessages.length, 0);

  // author clicks Publish -> publishes and deletes the prompt message
  const pub = await click("maker2", "prompt:publish:3001:3004");
  assert.equal((await viaForm(pub, "maker2")).card, "[📦 Renamed Thing 2.2] Fresh look.");
  assert.equal(deletedMessages.at(-1), "/channels/3001/messages/7777");

  // author clicks Update -> updates and deletes the prompt message
  const upd = await click("maker", "prompt:update:1001:999", "1001", "7778");
  assert.equal((await viaForm(upd, "maker")).card, "[⬆️ Liquid Glass 2.2] ");
  assert.equal(deletedMessages.at(-1), "/channels/1001/messages/7778");

  // author clicks Nah/Dismiss -> deletes prompt silently
  const dismissed = await click("maker2", "prompt:dismiss:3001:3004", "3001", "7779");
  assert.equal(dismissed.answer, "Dismissed. | private answer cleared");
  assert.equal(deletedMessages.at(-1), "/channels/3001/messages/7779");
});

test("/autoreply adds, changes, lists and removes, only for mods, devs and admins", async () => {
  const pokes: string[] = [];
  const presence = env.PRESENCE;
  env.PRESENCE = { idFromName: () => "bot", get: () => ({ fetch: async (url: string) => (pokes.push(url), new Response("{}")) }) };
  const autoreply = (sub: string, options: Array<{ name: string; value: string }> = [], roles = ["chart-role"]) =>
    slash({ type: 2, channel_id: "elsewhere", data: { name: "autoreply", options: [{ name: sub, type: 1, options }] }, member: { user: { id: "mod" }, permissions: String(1n << 13n), roles } });
  const add = (trigger: string, reply: string, type: string, more: string[] = []) =>
    autoreply("add", [{ name: "trigger", value: trigger }, { name: "reply", value: reply }, { name: "type", value: type }, ...more.map((value, i) => ({ name: `reply${i + 2}`, value }))]);

  assert.match((await autoreply("list", [], [])).answer ?? "", /Only mods, devs and the server's admins/, "managing messages alone isn't enough");
  assert.equal((await autoreply("list")).answer, "No auto replies yet. Add one with /autoreply add.");
  assert.equal((await add("  want ", "same", "exact")).answer, "Done. When someone sends just **want**, I'll answer.");
  assert.equal((await add("how to install", "open settings\\nthen modules", "anywhere")).answer, "Done. When someone says **how to install** anywhere in a message, I'll answer.");
  assert.equal((await add("WANT", "me too", "exact", ["", "same", " "])).answer, "Changed. When someone sends just **WANT**, I'll answer with one of 2 replies, picked at random.");
  assert.deepEqual(await getJson(env, "autoreplies"), [
    { trigger: "WANT", replies: ["me too", "same"], match: "exact", by: "mod" },
    { trigger: "how to install", replies: ["open settings\nthen modules"], match: "anywhere", by: "mod" },
  ]);
  assert.equal(pokes.length, 3, "every change tells the bot");
  assert.equal(pokes[0], "https://presence/autoreplies");
  assert.equal((await autoreply("list")).answer, "**WANT** (exact): me too (+1 more, random)\n**how to install** (anywhere): open settings then modules");

  const typing = await slash({ type: 4, data: { name: "autoreply", options: [{ name: "remove", type: 1, options: [{ name: "trigger", value: "inst", focused: true }] }] } });
  assert.equal(typing.type, 8);
  assert.deepEqual(typing.data.choices, [{ name: "how to install", value: "how to install" }]);

  assert.equal((await autoreply("remove", [{ name: "trigger", value: "nope" }])).answer, "There's no auto reply for **nope**.");
  assert.equal((await autoreply("remove", [{ name: "trigger", value: "want" }])).answer, "Removed the auto reply for **WANT**.");
  assert.equal((await getJson<AutoReply[]>(env, "autoreplies"))?.length, 1);
  env.PRESENCE = presence;
});

function memoryR2(): { bucket: R2Bucket; objects: Map<string, { bytes: Uint8Array; httpMetadata?: { contentType?: string; cacheControl?: string } }> } {
  const objects = new Map<string, { bytes: Uint8Array; httpMetadata?: { contentType?: string; cacheControl?: string } }>();
  const bucket: R2Bucket = {
    head: async (key) => (objects.has(key) ? { key } : null),
    list: async () => ({ objects: [...objects].map(([key, entry]) => ({ key, size: entry.bytes.length })), truncated: false }),
    get: async (key) => {
      const entry = objects.get(key);
      if (!entry) return null;
      return {
        httpMetadata: entry.httpMetadata,
        arrayBuffer: async () => entry.bytes.buffer.slice(entry.bytes.byteOffset, entry.bytes.byteOffset + entry.bytes.byteLength) as ArrayBuffer,
      };
    },
    put: async (key, value, options) => {
      const bytes = value instanceof Uint8Array
        ? new Uint8Array(value)
        : value instanceof ArrayBuffer
          ? new Uint8Array(value)
          : ArrayBuffer.isView(value)
            ? new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength))
            : new TextEncoder().encode(value);
      objects.set(key, { bytes, httpMetadata: options?.httpMetadata });
    },
    delete: async (key) => {
      objects.delete(key);
    },
  };
  return { bucket, objects };
}

test("r2 stores icons and pictures, migrates legacy d1 blobs, and switches /modules to ASSETS_URL once done", async () => {
  const { bucket, objects } = memoryR2();
  const r2Env: Env = { ...env, ASSETS: bucket, ASSETS_URL: "https://cdn.mochy.fun/" };

  // legacy blobs still live in d1 from earlier tests, so /modules keeps serving through the worker until migration finishes
  assert.equal(await assetsMigrated(r2Env), false);
  const member = await signIn("member");
  const before = (await (await call("/modules", member, "GET", true, r2Env)).json()) as { modules: Array<{ id: string; icon: string | null; banner: string | null }> };
  const glassBefore = before.modules.find((m) => m.id === "1001");
  assert.ok(glassBefore?.banner?.startsWith("https://feed.test/pictures/1001/"));

  // new writes go directly to r2 with proper object keys and cache headers
  await putBlob(r2Env, "picture:5555:abc", new Uint8Array([9, 8, 7]), "image/webp");
  const written = objects.get("pictures/5555/abc");
  assert.ok(written);
  assert.equal(written.httpMetadata?.contentType, "image/webp");
  assert.equal(written.httpMetadata?.cacheControl, "public, max-age=31536000, immutable");
  assert.deepEqual((await getBlob(r2Env, "picture:5555:abc"))?.bytes, new Uint8Array([9, 8, 7]));
  await deleteBlob(r2Env, "picture:5555:abc");
  assert.equal(objects.has("pictures/5555/abc"), false);

  // drain all legacy d1 blobs into r2 in batches
  let moved = 0;
  for (let i = 0; i < 20; i++) {
    const batch = await migrateBlobsToR2(r2Env, 3);
    moved += batch;
    if (batch === 0) break;
  }
  assert.ok(moved > 0, "migrated legacy blobs from d1 to r2");
  assert.equal(await assetsMigrated(r2Env), true);
  assert.equal(await r2Env.DB.prepare("SELECT COUNT(*) AS n FROM blobs").first<{ n: number }>().then((r) => r?.n), 0);
  assert.ok([...objects.keys()].some((key) => key.startsWith("pictures/1001/")), "pictures moved to r2 under pictures/<post>/<id>");

  // once migration completes, /modules switches icons and pictures straight to ASSETS_URL
  const after = (await (await call("/modules", member, "GET", true, r2Env)).json()) as { modules: Array<{ id: string; icon: string | null; banner: string | null; previews: string[] }> };
  const glassAfter = after.modules.find((m) => m.id === "1001");
  assert.match(glassAfter?.banner ?? "", /^https:\/\/cdn\.mochy\.fun\/pictures\/1001\/[0-9a-z]+$/);
  assert.match(glassAfter?.icon ?? "", /^https:\/\/cdn\.mochy\.fun\/pictures\/1001\/[0-9a-z]+$/);
  assert.ok(glassAfter?.previews.every((u) => u.startsWith("https://cdn.mochy.fun/pictures/1001/")));

  // worker fallback routes (/pictures/... and /icons/...) still serve from r2 for older clients
  const fallback = await call(new URL(glassAfter?.banner ?? "").pathname, undefined, "GET", false, r2Env);
  assert.equal(fallback.status, 200);
});

test("free zips are copied to r2 and listed with their cdn address, paid ones stay behind the worker, and direct downloads are counted", async () => {
  resetZipCopiesForTest();
  const { bucket, objects } = memoryR2();
  const r2Env: Env = { ...env, ASSETS: bucket, ASSETS_URL: "https://cdn.mochy.fun/" };
  const index = (await loadIndex(r2Env))!;

  // a few per run until every free zip has a copy
  for (let i = 0; i < 20 && (await syncZipCopies(r2Env, 2)) > 0; i++);
  const copies = (await getJson<Record<string, { key: string | null }>>(r2Env, "zip_copies")) ?? {};
  const glass = index.modules.find((m) => m.id === "1001")!;
  const key = copies[glass.zip!.attachment]?.key ?? "";
  assert.match(key, /^zips\/1001\/[0-9a-f]{32}\/[\w.-]+$/);
  assert.equal(objects.get(key)?.bytes.length, zipBytes.length);
  assert.equal(objects.get(key)?.httpMetadata?.cacheControl, "public, max-age=31536000, immutable");
  const paid = index.modules.find((m) => m.id === "2001")!;
  assert.equal(copies[paid.zip!.attachment], undefined, "a paid zip never goes in the public bucket");

  // the list hands out the copy for free modules only
  const member = await signIn("member");
  const listed = (await (await call("/modules", member, "GET", true, r2Env)).json()) as { modules: Array<{ id: string; zip: string | null }> };
  assert.equal(listed.modules.find((m) => m.id === "1001")?.zip, `https://cdn.mochy.fun/${key}`);
  assert.equal(listed.modules.find((m) => m.id === "2001")?.zip, null);

  // a download the app got from r2 is counted on its next visit to the list, but never one it can't open
  resetDownloadsForTest();
  const countOf = async (post: string) =>
    (await r2Env.DB.prepare("SELECT count FROM module_downloads WHERE post_id = ?").bind(post).first<{ count: number }>())?.count ?? 0;
  const [glassBefore, paidBefore] = [await countOf("1001"), await countOf("2001")];
  const { time, signature } = await sign("GET", "/modules", member);
  const visit = await worker.fetch(
    new Request("https://feed.test/modules", {
      headers: { Authorization: `Bearer ${member}`, "X-Mochy-Time": time, "X-Mochy-Sign": signature, "X-Mochy-Added": "1001, 2001,nope,1001" },
    }),
    r2Env,
    ctx,
  );
  assert.equal(visit.status, 200);
  await Promise.all(pending);
  await flushDownloads(r2Env);
  assert.equal(await countOf("1001"), glassBefore + 1);
  assert.equal(await countOf("2001"), paidBefore);

  // older apps asking the worker get the copy, and the worker doesn't ask discord for it
  const before = botCalls;
  const old = await call("/modules/1001/zip", member, "GET", true, r2Env);
  assert.equal(old.status, 200);
  assert.equal((await old.arrayBuffer()).byteLength, zipBytes.length);
  assert.equal(botCalls, before);

  // unpublishing retires the copy on the next run
  await putJson(r2Env, "index", { ...index, modules: index.modules.filter((m) => m.id !== "1001") });
  await syncZipCopies(r2Env);
  assert.equal(objects.has(key), false);
  assert.equal((await getJson<Record<string, unknown>>(r2Env, "zip_copies"))?.[glass.zip!.attachment], undefined);
  await putJson(r2Env, "index", index);

  // a limit of 0 turns the copies off: no cdn links, and nothing is copied
  const off: Env = { ...r2Env, ZIP_COPY_LIMIT_GB: "0" };
  const offList = (await (await call("/modules", member, "GET", true, off)).json()) as { modules: Array<{ zip: string | null }> };
  assert.ok(offList.modules.every((m) => m.zip === null));
  assert.equal(await syncZipCopies(off), 0);

  // past the limit nothing more is copied and the staff hear it once; with room again it carries on
  const logged: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (init?.method === "POST" && url.pathname.endsWith("/channels/banlog/messages")) {
      logged.push(JSON.parse(String(init.body)).embeds[0].title);
      return new Response(JSON.stringify({ id: "l" }), { headers: { "Content-Type": "application/json" } });
    }
    return original(input, init);
  }) as typeof fetch;
  try {
    const full: Env = { ...r2Env, ZIP_COPY_LIMIT_GB: "0.000001", BAN_LOG_CHANNEL: "banlog" };
    await putJson(full, "zip_copies", {});
    resetZipCopiesForTest();
    await syncZipCopies(full);
    await syncZipCopies(full);
    assert.deepEqual(logged, ["📦 Zip storage is full"]);
    assert.deepEqual(await getJson(full, "zip_copies"), {});
    assert.ok(await getText(full, "zip_storage_full"));
    await syncZipCopies({ ...full, ZIP_COPY_LIMIT_GB: "6" });
    const resumed = (await getJson<Record<string, { key: string | null }>>(full, "zip_copies")) ?? {};
    assert.ok(Object.values(resumed).some((copy) => copy.key));
    assert.equal(await getText(full, "zip_storage_full"), null);
  } finally {
    globalThis.fetch = original;
  }
  resetZipCopiesForTest();
});

test(".mochypck publishes, updates via range fetch, serves octet-stream, and works with split-message prompt buttons", async () => {
  const click = (customId: string, promptMsg: string) =>
    slash({
      type: 3,
      channel_id: "4001",
      message: { id: promptMsg },
      data: { component_type: 2, custom_id: customId },
      member: { user: { id: "maker2" }, permissions: "0" },
    });

  // 1. split-message Publish button (starter has .mochypck + description, reply has banner)
  const pub = await click("prompt:publish:4001:4001:4002", "8001");
  assert.equal((await viaForm(pub, "maker2")).card, "[📦 Spotify Pack 2.0.0] Stream from Spotify.");
  assert.equal(deletedMessages.at(-1), "/channels/4001/messages/8001");

  const member = await signIn("member");
  const listed = (await (await call("/modules", member)).json()) as { modules: Array<Record<string, unknown>> };
  const spotify = listed.modules.find((m) => m.id === "4001");
  assert.ok(spotify);
  assert.equal(spotify.moduleId, "com.mochyy.pack.spotify");
  assert.equal(spotify.version, "2.0.0");
  assert.equal(spotify.author, "Mochy Dev");
  assert.equal(spotify.description, "Stream from Spotify.");
  assert.equal(spotify.kind, "source");
  assert.equal(spotify.install, "zip");
  assert.equal(spotify.icon, "https://feed.test/icons/4001");
  assert.equal(spotify.banner, "https://feed.test/pictures/4001/picPack");

  // extracted icon from the .mochypck's embedded payload zip is served from /icons/:id
  const iconRes = await call("/icons/4001");
  assert.equal(iconRes.status, 200);
  assert.equal(iconRes.headers.get("Content-Type"), "image/png");
  assert.deepEqual(new Uint8Array(await iconRes.arrayBuffer()), SamplePng);

  // downloading the .mochypck returns exact binary bytes with octet-stream and .mochypck filename
  const dl = await call("/modules/4001/zip", member);
  assert.equal(dl.status, 200);
  assert.equal(dl.headers.get("Content-Type"), "application/octet-stream");
  assert.equal(dl.headers.get("Content-Disposition"), 'attachment; filename="spotify.mochypck"');
  assert.deepEqual(new Uint8Array(await dl.arrayBuffer()), packBytes);

  // 2. Update button with a 200 KB iconless .mochypck reads only the 128 KB range prefix (0 full fetches)
  const beforeRange = packDownloads.range;
  const beforeFull = packDownloads.full;
  const upd = await click("prompt:update:4001:4003", "8002");
  assert.equal((await viaForm(upd, "maker2")).card, "[⬆️ Spotify Pack 2.1.0] Was 2.0.0 before.");
  assert.equal(packDownloads.range, beforeRange + 1, "used range request for .mochypck header");
  assert.equal(packDownloads.full, beforeFull, "skipped full payload download when pack has no icon");

  // 3. split-message Publish Link button (link message + banner reply)
  const pubLink = await click("prompt:publishlink:4001:4004:4002", "8003");
  assert.equal((await viaForm(pubLink, "maker2")).card, "[📦 Spotify Pack] Get it at");

  // 4. split-message Publish Pack button (mixed .zip + .mochypck message + banner reply)
  const pubPack = await click("prompt:modulepack:4001:4005:4002", "8004");
  assert.equal((await viaForm(pubPack, "maker2")).card, "[📦 Spotify Pack] Zip plus binary pack");
  const afterPack = (await (await call("/modules", member)).json()) as { modules: Array<Record<string, unknown>> };
  const bundle = afterPack.modules.find((m) => m.id === "4001") as { install: string; description: string; pack: Array<Record<string, unknown>> };
  assert.equal(bundle.install, "pack");
  assert.equal(bundle.description, "Zip plus binary pack");
  assert.equal(bundle.pack.length, 2);
  assert.equal(bundle.pack[0].moduleId, "liquid-glass");
  assert.equal(bundle.pack[1].moduleId, "com.mochyy.pack.spotify");
  assert.equal(bundle.pack[1].version, "2.0.0");
  const packItemDl = await call("/modules/4001/zip?item=mpBundle", member);
  assert.equal(packItemDl.status, 200);
  assert.equal(packItemDl.headers.get("Content-Type"), "application/octet-stream");
  assert.equal(packItemDl.headers.get("Content-Disposition"), 'attachment; filename="spotify.mochypck"');
});

test("/chart add, remove, review, sync and download tracking with dedupe and coalesced flushes", async () => {
  resetDownloadsForTest();
  // earlier tests download the same modules into this shared database, so the counts start from zero here
  await env.DB.prepare("DELETE FROM module_downloads").run();
  const member = await signIn("member");
  const buyer = await signIn("buyer");

  // a regular member cannot run /chart
  const denied = await slash({
    type: 2,
    channel_id: "1001",
    data: { name: "chart", options: [{ name: "add", type: 1, options: [{ name: "list", value: "must_have" }, { name: "post", value: "1001" }] }] },
    member: { user: { id: "someone" }, permissions: "0", roles: [] },
  });
  assert.equal(denied.answer, "Only mods, devs and the server's admins can manage store charts.");

  // mods can add a published post to must_have, hi_res and top_picks
  const addMust = await slash({
    type: 2,
    channel_id: "1001",
    data: { name: "chart", options: [{ name: "add", type: 1, options: [{ name: "list", value: "must_have" }] }] },
    member: { user: { id: "keeper" }, permissions: "0", roles: ["chart-role"] },
  });
  assert.equal(addMust.answer, done("Added **Liquid Glass** to **Must have**."));

  const addHiRes = await slash({
    type: 2,
    channel_id: "elsewhere",
    data: { name: "chart", options: [{ name: "add", type: 1, options: [{ name: "list", value: "hi_res" }, { name: "post", value: "4001" }] }] },
    member: { user: { id: "keeper" }, permissions: "0", roles: ["chart-role"] },
  });
  assert.equal(addHiRes.answer, done("Added **Spotify Pack** to **Hi-Res**."));

  // download zip twice as the same user -> counted once; second user -> counted twice
  let dl1 = await call("/modules/1001/zip", member);
  assert.equal(dl1.status, 200);
  await dl1.arrayBuffer();
  let dl1Again = await call("/modules/1001/zip", member);
  assert.equal(dl1Again.status, 200);
  await dl1Again.arrayBuffer();
  let dl2 = await call("/modules/1001/zip", buyer);
  assert.equal(dl2.status, 200);
  await dl2.arrayBuffer();

  // link/web download tracking ping counts once per user too
  const ping1 = await call("/modules/4001/download", member, "POST");
  assert.equal(ping1.status, 200);
  const ping1Again = await call("/modules/4001/download", member, "POST");
  assert.equal(ping1Again.status, 200);

  await flushDownloads(env);

  const feed = (await (await call("/modules", member)).json()) as {
    collections: { must_have: string[]; hi_res: string[]; minigame: string[] };
    popular: string[];
    modules: Array<{ id: string; downloads: number; flairs: string[] }>;
  };
  assert.ok(feed.collections.must_have.includes("1001"), "must_have contains mod-added post");
  assert.ok(feed.collections.hi_res.includes("4001"), "hi_res contains mod-added post");
  const glass = feed.modules.find((m) => m.id === "1001");
  const spotify = feed.modules.find((m) => m.id === "4001");
  assert.equal(glass?.downloads, 2, "two unique users counted once each");
  assert.equal(spotify?.downloads, 1, "one unique ping counted once");
  assert.equal(feed.popular[0], "1001", "highest download count ranks #1 in popular");

  // /chart review summarizes every chart and popular counts
  const review = await slash({
    type: 2,
    channel_id: "elsewhere",
    data: { name: "chart", options: [{ name: "review", type: 1, options: [] }] },
    member: { user: { id: "keeper" }, permissions: "0", roles: ["chart-role"] },
  });
  assert.ok(review.answer.includes("Store Charts Review"), "review header shown");
  assert.ok(review.answer.includes("Liquid Glass"), "review includes curated & popular module");
  assert.ok(review.answer.includes("2 downloads"), "review shows live download counts");

  // /chart remove hides a module from its collection
  const rem = await slash({
    type: 2,
    channel_id: "elsewhere",
    data: { name: "chart", options: [{ name: "remove", type: 1, options: [{ name: "list", value: "must_have" }, { name: "post", value: "1001" }] }] },
    member: { user: { id: "keeper" }, permissions: "0", roles: ["chart-role"] },
  });
  assert.ok(rem.answer.includes("Removed **Liquid Glass** from **Must have**"));

  // /chart sync rebuilds and syncs existing discord flairs immediately
  const synced = await slash({
    type: 2,
    channel_id: "elsewhere",
    data: { name: "chart", options: [{ name: "sync", type: 1, options: [] }] },
    member: { user: { id: "keeper" }, permissions: "0", roles: ["chart-role"] },
  });
  assert.ok(synced.answer.includes("Synced"), "sync confirms module and discord flair sync");

  const afterRemove = (await (await call("/modules", member)).json()) as {
    collections: { must_have: string[]; hi_res: string[]; minigame: string[] };
  };
  assert.ok(!afterRemove.collections.must_have.includes("1001"), "removed module is out of must_have");
});

test("subcategories come from the manifest, then discord flairs, then what the manifest brings", () => {
  // the manifest's own word wins when the app knows that row
  assert.equal(subcategoryOf("looks", ["Player"], {}, "whole app"), "theme");
  // an unknown word falls back to the flairs
  assert.equal(subcategoryOf("looks", ["Nav bar"], {}, "sparkly"), "bar");
  // no word and no flair: the manifest's parts decide
  assert.equal(subcategoryOf("looks", [], { player: {} }, null), "player");
  assert.equal(subcategoryOf("looks", [], { look: {} }, null), "theme");
  assert.equal(subcategoryOf("sources", ["Hi-Res"], {}, null), "stream");
  assert.equal(subcategoryOf("audio_fx", ["Equalizer"], {}, null), "eq");
  assert.equal(subcategoryOf("audio_fx", [], {}, null), "effects");
  // lyrics and song info are their own rows under sources
  assert.equal(subcategoryOf("lyrics", [], {}, null), "lyrics");
  // tiles without rows have none
  assert.equal(subcategoryOf("minigames", ["Player"], {}, "player"), null);
});

test("/ban, /mute, /warn and /lock with their revokes: dms, the ban log, the steps, the dropdowns and the timers, only for mods", async () => {
  const original = globalThis.fetch;
  const dms: string[] = [];
  const logs: string[] = [];
  const notices: string[] = [];
  const publicCards: Array<{ title: string; color: number; fields?: unknown[]; thumbnail?: { url: string } }> = [];
  let lastButtons: Array<{ label: string; style: number; custom_id: string }> = [];
  let lastPatchComponents: unknown[] | undefined;
  // a card flattened to its title, words and fields, which is all the log and the channel notices are
  const flat = (card: { title: string; description: string; fields?: Array<{ name: string; value: string }> }) =>
    [card.title, card.description, ...(card.fields ?? []).map((f) => `${f.name}: ${f.value}`)].join(" | ");
  const reasons: string[] = [];
  const banned = new Map<string, unknown>();
  const banReasons = new Map<string, string>();
  const timeouts = new Map<string, string | null>();
  const Send = String(1n << 11n);
  const startingOverwrites = [["g", { type: 0, allow: "0", deny: "0" }], ["regulars", { type: 0, allow: Send, deny: "0" }]] as const;
  const overwrites = new Map<string, { type: number; allow: string; deny: string }>(startingOverwrites);
  let channelsListed = 0;
  const users: Record<string, { id: string; username: string; global_name: string | null; avatar: string | null }> = Object.fromEntries(
    ["naughty", "closed", "vip", "staffer", "junior", "boss", "owner", "shielded", "brat", "temp", "gone", "12345", "client", "mod"]
      .map((id) => [id, { id, username: id, global_name: id === "naughty" ? "Naughty Nat" : null, avatar: id === "naughty" ? "a1" : null }]),
  );
  // the part of discord the mod tools talk to; everything else, the slash command answers included, goes to the usual pretend discord
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const path = url.pathname.replace("/api/v10", "");
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const ok = (data: unknown) => new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });
    const none = () => new Response(null, { status: 204 });
    const reason = new Headers(init?.headers).get("X-Audit-Log-Reason");
    if (reason) reasons.push(decodeURIComponent(reason));
    if (method === "GET" && path === "/guilds/g") {
      return ok({ id: "g", owner_id: "owner", roles: [
        { id: "g", position: 0, permissions: "0" },
        { id: "junior-role", position: 4, permissions: "0" },
        { id: "chart-role", position: 5, permissions: "0" },
        { id: "vip", position: 7, permissions: "0" },
        { id: "admins", position: 9, permissions: String(1n << 3n) },
      ] });
    }
    if (method === "POST" && path === "/users/@me/channels") {
      return body.recipient_id === "closed" ? new Response('{"code": 50007}', { status: 403 }) : ok({ id: `dm-${body.recipient_id}` });
    }
    if (path.startsWith("/channels/dm-")) {
      if (method === "DELETE") return (dms.push(`unsent ${path}`), none());
      dms.push(`${path.split("/")[2]}: ${body.content}`);
      return ok({ id: `m${dms.length}` });
    }
    const banOf = (id: string) => ({ user: users[id] ?? { id, username: id }, reason: banReasons.get(id) ?? null });
    if (method === "GET" && path === "/guilds/g/bans") return ok([...banned.keys()].map(banOf));
    const ban = path.match(/^\/guilds\/g\/bans\/(\w+)$/);
    if (ban && method === "PUT") {
      if (ban[1] === "shielded") return new Response('{"message": "Missing Permissions"}', { status: 403 });
      banned.set(ban[1], body);
      banReasons.set(ban[1], decodeURIComponent(reason ?? ""));
      return none();
    }
    if (ban && method === "DELETE") return banned.delete(ban[1]) ? none() : new Response("{}", { status: 404 });
    if (ban) return banned.has(ban[1]) ? ok(banOf(ban[1])) : new Response("{}", { status: 404 });
    const member = path.match(/^\/guilds\/g\/members\/(\w+)$/);
    if (member && method === "PATCH") return (timeouts.set(member[1], body.communication_disabled_until), ok({}));
    if (method === "GET" && path === "/guilds/g/channels") return (channelsListed++, ok([{ id: "general", name: "general", type: 0 }]));
    if (method === "POST" && path === "/guilds/g/channels") {
      assert.equal(body.name, "mochy-ban-log");
      assert.deepEqual(body.permission_overwrites.map((o: { id: string }) => o.id), ["g", "chart-role", "other-chart-role", "junior-role", "client"], "hidden from everyone but the mods and the bot");
      return ok({ id: "banlog" });
    }
    if (method === "POST" && path === "/channels/banlog/messages") return (logs.push(flat(body.embeds[0])), ok({ id: "l" }));
    if (method === "GET" && path === "/channels/general") {
      return ok({ id: "general", name: "general", type: 0, permission_overwrites: [...overwrites].map(([id, o]) => ({ id, ...o })) });
    }
    const permission = path.match(/^\/channels\/general\/permissions\/([\w-]+)$/);
    if (permission && method === "PUT") return (overwrites.set(permission[1], { type: body.type, allow: body.allow, deny: body.deny }), none());
    if (permission && method === "DELETE") return (overwrites.delete(permission[1]), none());
    if (method === "POST" && path === "/channels/general/messages") return (notices.push(flat(body.embeds[0])), ok({ id: "n" }));
    if (method === "PATCH" && path.startsWith("/webhooks/")) {
      lastPatchComponents = body?.components;
      if (body?.components?.length) lastButtons = body.components[0]?.components ?? [];
    }
    if (method === "POST" && path.startsWith("/webhooks/") && body?.embeds) publicCards.push(body.embeds[0]);
    return original(input, init);
  }) as typeof fetch;

  try {
    const inAnHour = new Date(Date.now() + 3_600_000).toISOString();
    const here: Record<string, { roles: string[]; communication_disabled_until?: string | null }> = {
      naughty: { roles: [] }, closed: { roles: [] }, vip: { roles: ["vip"] }, staffer: { roles: ["other-chart-role"] }, junior: { roles: ["junior-role"] }, boss: { roles: ["admins"] },
      owner: { roles: [] }, shielded: { roles: [] }, brat: { roles: [] }, temp: { roles: [] }, client: { roles: [] }, mod: { roles: ["chart-role"] },
    };
    const mod = { user: { id: "mod", username: "moddy", global_name: "Moddy" }, permissions: "0", roles: ["chart-role"] };
    // a done mod command says it publicly where it ran; anything only the mod should hear stays private next to it
    const said = (title: string, text: string, note?: string) => (note ? `${note} | public: [${title}] ${text}` : `${text} | public: [${title}] ${text} | private answer cleared`);
    const juniorMod = { user: { id: "junior", username: "junior", global_name: null }, permissions: "0", roles: ["junior-role"] };
    const suggest = async (name: string, options: Array<{ name: string; value: unknown; focused?: boolean }>, member: unknown = mod) =>
      (await slash({ type: 4, channel_id: "general", data: { name, options }, member })).data?.choices;
    const run = async (name: string, options: Record<string, unknown> = {}, member: unknown = mod, channel = "general") =>
      (await slash({
        type: 2,
        channel_id: channel,
        data: { name, options: Object.entries(options).map(([key, value]) => ({ name: key, value })), resolved: { users, members: here } },
        member,
      })).answer;

    assert.equal(await run("ban", { user: "naughty", duration: "3d", reason: "spam" }, { user: { id: "rando" }, permissions: String(1n << 2n), roles: [] }), "Only the mods and the server's admins can do that.");
    assert.equal(await run("ban", { user: "naughty", duration: "soon", reason: "spam" }), "I couldn't read that duration. Try something like 30m, 2h, 3d, 1w or forever.");

    // a timed ban: the dm goes out first, then the ban with the messages wiped, and a timer for the cron
    assert.equal(await run("ban", { user: "naughty", duration: "3d", reason: "spamming", deletemessage: 86400 }), said("🔨 Banned", "**Naughty Nat** was banned by moderator **Moddy** because spamming"));
    assert.match(dms[0], /^dm-naughty: .*(banned you for 3 days|banned for 3 days|yeeted for 3 days).* because spamming$/);
    assert.match(dms[0], /Moddy/);
    assert.deepEqual(banned.get("naughty"), { delete_message_seconds: 86400 });
    assert.ok(reasons.includes("Moddy: spamming"), "the audit log says who and why");
    assert.equal(logs[0], "🔨 Banned | **Naughty Nat** was banned by moderator **Moddy** because spamming | Member: <@naughty> | Moderator: <@mod> | Duration: 3 days | Messages deleted: Last day | DM: Sent");
    assert.equal(publicCards[0].title, "🔨 Banned");
    assert.equal(publicCards[0].color, 0xed4245);
    assert.deepEqual(publicCards[0].fields, [{ name: "Duration", value: "3 days", inline: true }], "the channel only sees how long, the log gets the rest");
    assert.equal(publicCards[0].thumbnail?.url, "https://cdn.discordapp.com/avatars/naughty/a1.png?size=128");
    const timer = await getJson<{ until: number }>(env, "tempban:naughty");
    assert.ok(timer && Math.abs(timer.until - (Date.now() + 3 * 86_400_000)) < 5000);

    // closed dms don't stop a mute, and the log channel is only looked up once
    assert.equal(await run("mute", { user: "closed", duration: "1h", reason: "rude" }), said("🔇 Muted", "**closed** was muted for 1 hour by moderator **Moddy** because rude", "I couldn't DM them, their DMs are probably closed."));
    assert.ok(Math.abs(Date.parse(timeouts.get("closed")!) - (Date.now() + 3_600_000)) < 5000);
    assert.equal(channelsListed, 1);
    assert.equal(await run("mute", { user: "naughty", duration: "30d", reason: "x" }), "A mute can last up to 28 days. For longer, use /ban.");
    assert.equal(await run("mute", { user: "naughty", duration: "forever", reason: "x" }), "A mute can last up to 28 days. For longer, use /ban.");
    assert.equal(await run("mute", { user: "gone", duration: "1h", reason: "x" }), "**gone** isn't in the server.");

    // who can't be touched
    assert.equal(await run("ban", { user: "vip", duration: "1d", reason: "x" }), "**vip** has a role as high as yours.");
    assert.equal(await run("ban", { user: "staffer", duration: "1d", reason: "x" }), "**staffer** is staff too. Ask an admin.");
    assert.equal(await run("ban", { user: "junior", duration: "1d", reason: "x" }), "**junior** is staff too. Ask an admin.");
    assert.equal(await run("ban", { user: "boss", duration: "1d", reason: "x" }), "**boss** is an admin, so I can't touch them.");
    assert.equal(await run("ban", { user: "owner", duration: "1d", reason: "x" }), "That's the server's owner. Absolutely not.");
    assert.equal(await run("ban", { user: "mod", duration: "1d", reason: "x" }), "You can't do that to yourself, silly.");
    assert.equal(await run("ban", { user: "client", duration: "1d", reason: "x" }), "Nice try, but I'm not doing that to myself.");
    assert.equal(await run("ban", { user: "vip", duration: "1d", reason: "x" }, { user: { id: "admin", username: "admin" }, permissions: String(1n << 3n), roles: [] }), said("🔨 Banned", "**vip** was banned by moderator **admin** because x"), "admins outrank everyone but other admins");

    // junior mods only ban through /warn
    assert.equal(await run("ban", { user: "naughty", duration: "1d", reason: "x" }, juniorMod), "Junior mods can't ban by hand. Use /warn, the third warning bans for 2 weeks.");
    assert.equal(await run("revokeban", { user: "naughty" }, juniorMod), "Junior mods can't revoke bans. Ask a mod.");
    assert.deepEqual(await suggest("revokeban", [{ name: "user", value: "", focused: true }], juniorMod), []);

    // when discord says no, the dm is taken back so nobody hears about a ban that didn't happen
    const sentBefore = dms.length;
    assert.equal(await run("ban", { user: "shielded", duration: "forever", reason: "x" }), "Discord won't let me ban **shielded**. I need the Ban Members permission, and my role has to sit above theirs.");
    assert.match(dms[sentBefore], /^dm-shielded: /);
    assert.equal(dms[sentBefore + 1], `unsent /channels/dm-shielded/messages/m${sentBefore + 1}`);

    // someone who already left can still be banned, and a short ban never cuts a permanent one down
    assert.equal(await run("ban", { user: "gone", duration: "forever", reason: "alt" }), said("🔨 Banned", "**gone** was banned by moderator **Moddy** because alt", "They're not in the server, so I couldn't DM them."));
    assert.equal(await run("ban", { user: "gone", duration: "1d", reason: "alt" }), "**gone** is already banned for good.");

    // helper to click a warn confirmation button on the ephemeral slash prompt
    const confirmWarn = async (choice: "punish" | "only" | "cancel", member: unknown = mod, message: { id: string; flags?: number } = { id: "confirm-msg", flags: 1 << 6 }) => {
      const button = lastButtons.find((b) => b.custom_id.startsWith(`warn:${choice}:`));
      assert.ok(button, `expected warn:${choice} button`);
      return slash({ type: 3, channel_id: "general", message, data: { custom_id: button.custom_id }, member });
    };
    const warnCard = (title: string, text: string, note?: string) => `${note ?? text} | public: [${title}] ${text}`;

    // warnings ask for confirmation first and step up: 30m mute, 3d mute, 2w ban, 3h mute, then perma ban
    assert.equal(await run("warnings", { user: "brat" }), "**brat** has no warnings.");
    const noticesBefore = notices.length;
    assert.equal(
      await run("warn", { user: "brat", reason: "spam 1" }, juniorMod),
      "Warning **brat** (first warning) for: spam 1\nDo you also want to mute them for 30 minutes according to the warn cycle?",
      "junior mods get /warn confirmation",
    );
    assert.deepEqual(lastButtons.map((b) => [b.label, b.style]), [["Warn & mute (30m)", 1], ["Warn only", 2], ["Cancel", 2]]);
    assert.equal(timeouts.get("brat"), undefined, "not muted before confirming");
    assert.equal(await getJson(env, "warns:brat"), null, "warning not stored before confirming");

    // another mod can't confirm someone else's prompt, and it stays clickable for the original mod
    const wrongMod = await confirmWarn("punish", mod);
    assert.equal(wrongMod.type, 6);
    assert.equal(wrongMod.answer, "public: Only **junior** can confirm this warning.");
    assert.equal(await getJson(env, "warns:brat"), null);

    const w1 = await confirmWarn("punish", juniorMod);
    assert.equal(w1.type, 6);
    assert.deepEqual(lastPatchComponents, [], "buttons cleared after confirming");
    assert.equal(w1.answer, warnCard("⚠️ Warned", "**brat** was warned by moderator **junior** because spam 1. That's their first warning, so they're muted for 30 minutes."));
    assert.equal(notices.length, noticesBefore, "only the public answer, no second message");
    assert.equal(dms.at(-1), "dm-brat: You have been warned for the first time! By junior, with reason: spam 1. You will be muted for 30 minutes.");
    assert.ok(Math.abs(Date.parse(timeouts.get("brat")!) - (Date.now() + 30 * 60_000)) < 5000);
    // clicking the same button a second time fails cleanly as expired
    assert.equal((await confirmWarn("punish", juniorMod)).answer, "That warning confirmation expired or was already used.");

    // warn 2: mute for 3 days (not ban!)
    assert.equal(
      await run("warn", { user: "brat", reason: "spam 2" }),
      "Warning **brat** (second warning) for: spam 2\nDo you also want to mute them for 3 days according to the warn cycle?",
    );
    assert.deepEqual(lastButtons.map((b) => [b.label, b.style]), [["Warn & mute (3d)", 1], ["Warn only", 2], ["Cancel", 2]]);
    assert.equal((await confirmWarn("punish")).answer, warnCard("⚠️ Warned", "**brat** was warned by moderator **Moddy** because spam 2. That's their second warning, so they're muted for 3 days."));
    assert.equal(dms.at(-1), "dm-brat: You have been warned for the second time! By Moddy, with reason: spam 2. You will be muted for 3 days.");
    assert.ok(Math.abs(Date.parse(timeouts.get("brat")!) - (Date.now() + 3 * 86_400_000)) < 5000);
    assert.equal(banned.has("brat"), false);

    // warn 3: ban for 2 weeks
    assert.equal(
      await run("warn", { user: "brat", reason: "spam 3" }),
      "Warning **brat** (third warning) for: spam 3\nDo you also want to ban them for 2 weeks according to the warn cycle?",
    );
    assert.deepEqual(lastButtons.map((b) => [b.label, b.style]), [["Warn & ban (2w)", 4], ["Warn only", 2], ["Cancel", 2]]);
    assert.equal((await confirmWarn("punish")).answer, warnCard("🔨 Banned", "**brat** was banned by moderator **Moddy** because spam 3. That's their third warning, so they're banned for 2 weeks."));
    assert.equal(dms.at(-1), "dm-brat: You have been warned for the third time! By Moddy, with reason: spam 3. You will be banned for 2 weeks.");
    const bratTempBan = await getJson<{ until: number; span: number }>(env, "tempban:brat");
    assert.ok(bratTempBan && Math.abs(bratTempBan.until - (Date.now() + 14 * 86_400_000)) < 5000);

    // warn 4: mute for 3 hours
    timeouts.delete("brat");
    assert.equal(
      await run("warn", { user: "brat", reason: "spam 4" }),
      "Warning **brat** (4th warning) for: spam 4\nDo you also want to mute them for 3 hours according to the warn cycle?",
    );
    assert.deepEqual(lastButtons.map((b) => [b.label, b.style]), [["Warn & mute (3h)", 1], ["Warn only", 2], ["Cancel", 2]]);
    assert.equal((await confirmWarn("punish")).answer, warnCard("⚠️ Warned", "**brat** was warned by moderator **Moddy** because spam 4. That's their 4th warning, so they're muted for 3 hours."));
    assert.equal(dms.at(-1), "dm-brat: You have been warned for the 4th time! By Moddy, with reason: spam 4. You will be muted for 3 hours.");
    assert.ok(Math.abs(Date.parse(timeouts.get("brat")!) - (Date.now() + 3 * 3_600_000)) < 5000);

    // warn 5: perma ban
    assert.equal(
      await run("warn", { user: "brat", reason: "spam 5" }),
      "Warning **brat** (5th warning) for: spam 5\nDo you also want to ban them forever according to the warn cycle?",
    );
    assert.deepEqual(lastButtons.map((b) => [b.label, b.style]), [["Warn & ban forever", 4], ["Warn only", 2], ["Cancel", 2]]);
    assert.equal((await confirmWarn("punish")).answer, warnCard("🔨 Banned", "**brat** was banned by moderator **Moddy** because spam 5. That's their 5th warning, so they're banned forever."));
    assert.equal(dms.at(-1), "dm-brat: You have been warned for the 5th time! By Moddy, with reason: spam 5. You will be banned forever.");
    assert.equal(await getJson(env, "tempban:brat"), null, "a ban for good drops the old timer");
    assert.equal(logs.at(-1), "🔨 Banned | **brat** was banned by moderator **Moddy** because spam 5. That's their 5th warning, so they're banned forever. | Member: <@brat> | Moderator: <@mod> | Warning: 5th | So they're: banned forever | DM: Sent");
    assert.match(await run("warnings", { user: "brat" }) ?? "", /^\*\*brat\*\* has 5 warnings:\n1\. <t:\d+:d> by <@junior>: spam 1\n2\. .*spam 2\n3\. .*spam 3\n4\. .*spam 4\n5\. .*spam 5$/);

    // Cancel leaves warnings, mutes and bans untouched
    const warnsBeforeCancel = await getJson<Array<{ reason: string }>>(env, "warns:brat");
    await run("warn", { user: "brat", reason: "nevermind" });
    assert.equal((await confirmWarn("cancel")).answer, "Warning cancelled.");
    assert.deepEqual(lastPatchComponents, []);
    assert.deepEqual(await getJson(env, "warns:brat"), warnsBeforeCancel);

    // Warn only records the warning and DMs without muting or banning
    timeouts.delete("temp");
    banned.delete("temp");
    assert.equal(
      await run("warn", { user: "temp", reason: "gentle reminder" }),
      "Warning **temp** (first warning) for: gentle reminder\nDo you also want to mute them for 30 minutes according to the warn cycle?",
    );
    assert.equal((await confirmWarn("only")).answer, warnCard("⚠️ Warned", "**temp** was warned by moderator **Moddy** because gentle reminder. That's their first warning (warn only)."));
    assert.equal(dms.at(-1), "dm-temp: You have been warned for the first time! By Moddy, with reason: gentle reminder.");
    assert.equal(timeouts.get("temp"), undefined, "warn only does not mute");
    assert.equal(banned.has("temp"), false, "warn only does not ban");
    assert.equal(logs.at(-1), "⚠️ Warned | **temp** was warned by moderator **Moddy** because gentle reminder. That's their first warning (warn only). | Member: <@temp> | Moderator: <@mod> | Warning: First | So they're: warned only | DM: Sent");

    // /revokewarn's dropdown lists their warnings newest first, and takes back the picked one or the latest
    const picks = await suggest("revokewarn", [{ name: "user", value: "brat" }, { name: "warning", value: "", focused: true }]);
    assert.deepEqual(picks.map((c: { value: number }) => c.value), [5, 4, 3, 2, 1]);
    assert.match(picks[4].name, /^1\. spam 1 \(\d{4}-\d{2}-\d{2}\)$/);
    assert.deepEqual(await suggest("revokewarn", [{ name: "user", value: "brat" }, { name: "warning", value: "", focused: true }], { user: { id: "rando" }, permissions: "0", roles: [] }), [], "nobody else sees them");
    assert.equal(await run("revokewarn", { user: "brat", warning: 1 }), said("↩️ Warning revoked", "**brat**'s warning 1 (spam 1) was revoked by moderator **Moddy**. They have 4 left.", "A mute or ban it brought stays, so lift that with /revokemute or /revokeban."));
    assert.equal(await run("revokewarn", { user: "brat" }), said("↩️ Warning revoked", "**brat**'s warning 4 (spam 5) was revoked by moderator **Moddy**. They have 3 left.", "A mute or ban it brought stays, so lift that with /revokemute or /revokeban."));
    assert.deepEqual((await getJson<Array<{ reason: string }>>(env, "warns:brat"))?.map((w) => w.reason), ["spam 2", "spam 3", "spam 4"]);
    assert.equal(await run("revokewarn", { user: "brat", warning: 5 }), "**brat** only has 3 warnings. Pick one from the list.");

    // a warning's short mute never shortens a longer one
    here.closed.communication_disabled_until = new Date(Date.now() + 86_400_000).toISOString();
    await run("warn", { user: "closed", reason: "again" });
    await confirmWarn("punish");
    assert.ok(Date.parse(timeouts.get("closed")!) > Date.now() + 86_000_000);

    // /revokeban's dropdown lists who's banned, matching names or ids as they're typed
    assert.deepEqual(await suggest("revokeban", [{ name: "user", value: "nat", focused: true }]), [{ name: "Naughty Nat (@naughty): Moddy: spamming", value: "naughty" }]);
    assert.ok((await suggest("revokeban", [{ name: "user", value: "", focused: true }])).length >= 4, "everyone banned when nothing's typed yet");
    assert.deepEqual(await suggest("revokeban", [{ name: "user", value: "", focused: true }], { user: { id: "rando" }, permissions: "0", roles: [] }), []);
    assert.equal(await run("revokeban", { user: "naughty", reason: "appealed" }), said("✅ Ban revoked", "**Naughty Nat**'s ban was revoked by moderator **Moddy** because appealed. They can come back in."), "a typed name works too");
    assert.equal(await getJson(env, "tempban:naughty"), null);
    assert.equal(logs.at(-1), "✅ Ban revoked | **Naughty Nat**'s ban was revoked by moderator **Moddy** because appealed. They can come back in. | Member: <@naughty> | Moderator: <@mod>");
    assert.equal(await run("revokeban", { user: "naughty" }), "I can't find a ban for **naughty**. Pick them from the list.");
    assert.equal(await run("ban", { user: "12345", duration: "1w", reason: "alt" }), said("🔨 Banned", "**12345** was banned by moderator **Moddy** because alt", "They're not in the server, so I couldn't DM them."));
    assert.equal(await run("revokeban", { user: "12345" }), said("✅ Ban revoked", "**12345**'s ban was revoked by moderator **Moddy**. They can come back in."), "a picked id");
    assert.equal(await run("revokemute", { user: "closed" }), said("🔊 Mute revoked", "**closed**'s mute was revoked by moderator **Moddy**. They can talk again."));
    assert.equal(timeouts.get("closed"), null);
    assert.equal(await run("revokemute", { user: "naughty" }), "**Naughty Nat** isn't muted.");

    // the cron lifts a temp ban once its time is up
    assert.equal(await run("ban", { user: "temp", duration: "1h", reason: "cool off" }), said("🔨 Banned", "**temp** was banned by moderator **Moddy** because cool off"));
    await liftEndedBans(env);
    assert.ok(banned.has("temp"), "not before its time");
    await putJson(env, "tempban:temp", { until: Date.now() - 1, span: 3_600_000, name: "temp" });
    await liftEndedBans(env);
    assert.ok(!banned.has("temp"));
    assert.equal(await getJson(env, "tempban:temp"), null);
    assert.equal(logs.at(-1), "✅ Ban ran out | **temp**'s ban ran out after 1 hour. They can come back in. | Member: <@temp>");

    // a lock quiets @everyone and anyone allowed to talk, keeps staff and the bot talking, and puts it all back after
    const before = JSON.stringify([...overwrites]);
    assert.equal(await run("lock", { duration: "1h", reason: "calm down" }), said("🔒 Channel locked", "<#general> was locked for 1 hour by moderator **Moddy** because calm down."));
    const bits = (id: string, key: "allow" | "deny") => BigInt(overwrites.get(id)?.[key] ?? "0") & (1n << 11n);
    assert.equal(bits("g", "deny"), 1n << 11n);
    assert.equal(bits("regulars", "allow"), 0n);
    for (const id of ["chart-role", "other-chart-role", "client"]) assert.equal(bits(id, "allow"), 1n << 11n, `${id} keeps talking`);
    assert.equal(overwrites.get("client")?.type, 1);
    assert.equal(notices.length, 0, "locked from inside, the public answer is the notice");
    assert.equal(await run("lock"), "<#general> is already locked. /unlock it first.");
    assert.equal(await run("unlock"), said("🔓 Channel unlocked", "<#general> was unlocked by moderator **Moddy**. Chat away!"));
    assert.equal(JSON.stringify([...overwrites]), before);
    assert.equal(notices.length, 0);
    assert.equal(await run("unlock"), "<#general> isn't locked.");

    // locked from another channel, the channel itself hears it; and the cron opens a timed lock once it runs out
    assert.equal(await run("lock", { channel: "general", duration: "30m" }, mod, "elsewhere"), said("🔒 Channel locked", "<#general> was locked for 30 minutes by moderator **Moddy**."));
    assert.equal(notices.at(-1), "🔒 Channel locked | This channel is locked for 30 minutes. Hang tight.");
    await liftEndedLocks(env);
    assert.notEqual(JSON.stringify([...overwrites]), before, "not before its time");
    const lock = await getJson<{ until: number }>(env, "lock:general");
    await putJson(env, "lock:general", { ...lock, until: Date.now() - 1 });
    await liftEndedLocks(env);
    assert.equal(JSON.stringify([...overwrites]), before);
    assert.equal(logs.at(-1), "🔓 Lock ran out | <#general>'s lock ran out after 30 minutes. | Channel: <#general>");
    assert.equal(notices.at(-1), "🔓 Channel unlocked | Unlocked, chat away!");

    // a log channel set by id is used as it is, never looked up by name
    env.BAN_LOG_CHANNEL = "banlog";
    await deleteKey(env, "ban_log_channel");
    const listedBefore = channelsListed;
    await run("warn", { user: "temp", reason: "late" });
    await confirmWarn("punish");
    assert.equal(channelsListed, listedBefore);
    assert.match(logs.at(-1) ?? "", /^⚠️ Warned \| \*\*temp\*\* was warned/);
    delete env.BAN_LOG_CHANNEL;
  } finally {
    globalThis.fetch = original;
  }
});

test("short names like /b, /ub and /uw run the real mod commands, dropdowns included", async () => {
  const payloads = commandPayloads() as Array<{ name: string; description: string; options?: unknown[] }>;
  const named = (name: string) => payloads.find((c) => c.name === name);
  for (const [short, full] of [["b", "ban"], ["m", "mute"], ["w", "warn"], ["ub", "revokeban"], ["uban", "revokeban"], ["unban", "revokeban"], ["um", "revokemute"], ["umute", "revokemute"], ["unmute", "revokemute"], ["uw", "revokewarn"], ["uwarn", "revokewarn"], ["unwarn", "revokewarn"]]) {
    assert.deepEqual(named(short)?.options, named(full)?.options, `/${short} takes what /${full} takes`);
    assert.match(named(short)?.description ?? "", new RegExp(`\\(short for /${full}\\)$`));
  }
  const junior = { user: { id: "junior" }, permissions: "0", roles: ["junior-role"] };
  const keeper = { user: { id: "keeper" }, permissions: "0", roles: ["chart-role"] };
  assert.equal((await slash({ type: 2, channel_id: "c", data: { name: "b", options: [] }, member: junior })).answer, "Junior mods can't ban by hand. Use /warn, the third warning bans for 2 weeks.");
  assert.equal((await slash({ type: 2, channel_id: "c", data: { name: "ub", options: [] }, member: junior })).answer, "Junior mods can't revoke bans. Ask a mod.");
  await putJson(env, "warns:someone", [{ reason: "loud", by: "keeper", at: 0 }]);
  const typing = await slash({ type: 4, data: { name: "uw", options: [{ name: "user", value: "someone" }, { name: "warning", value: "", focused: true }] }, member: keeper });
  assert.deepEqual(typing.data.choices, [{ name: "1. loud (1970-01-01)", value: 1 }]);
});

test("/embed posts a card as the bot with a picture, typed or in a box, only for mods", async () => {
  const mod = { user: { id: "mod" }, permissions: "0", roles: ["junior-role"] };
  const banner = { id: "pic", filename: "My Banner.png", size: 1000, url: "https://cdn.test/banner.png", content_type: "image/png" };
  const embed = (options: Array<{ name: string; value: string }>, who: Record<string, unknown> = mod, attachments: Record<string, unknown> = {}) =>
    slash({ type: 2, id: "i1", channel_id: "cards", data: { name: "embed", options, resolved: { attachments } }, member: who });
  const box = (key: string, title: string, text: string) =>
    slash({ type: 5, channel_id: "cards", data: { custom_id: `embed:${key}`, components: [{ type: 1, components: [{ type: 4, custom_id: "title", value: title }] }, { type: 1, components: [{ type: 4, custom_id: "text", value: text }] }] }, member: mod });

  // someone who isn't a mod gets a no, and nothing is posted
  assert.equal((await embed([{ name: "title", value: "hi" }], { user: { id: "fan" }, permissions: "0" })).answer, "Only the mods and the server's admins can do that.");
  assert.equal(postedCards.length, 0);

  // typed words make a green card, \n making a new line, and the private answer links to it
  const typed = await embed([{ name: "title", value: "Mochy 10.3.2" }, { name: "text", value: "lyrics fixed\\nfaster skips" }]);
  assert.equal(typed.answer, "Posted it in <#cards>: https://discord.com/channels/g/cards/m1");
  assert.deepEqual(postedCards[0], { channel: "cards", embeds: [{ color: 0x57f287, title: "Mochy 10.3.2", description: "lyrics fixed\nfaster skips" }], attachments: undefined, files: [] });

  // a picture goes up with the message under a plain name the card points at, in the colour asked for
  await embed([{ name: "title", value: "New look" }, { name: "image", value: "pic" }, { name: "color", value: "#f80" }], mod, { pic: banner });
  assert.deepEqual(postedCards[1].embeds, [{ color: 0xff8800, title: "New look", image: { url: "attachment://My_Banner.png" } }]);
  assert.deepEqual(postedCards[1].attachments, [{ id: 0, filename: "My_Banner.png" }]);
  assert.deepEqual(postedCards[1].files, ["My_Banner.png"]);

  // what it can't use is said plainly
  assert.match((await embed([{ name: "title", value: "x" }, { name: "color", value: "mint" }])).answer ?? "", /couldn't read that colour/);
  assert.match((await embed([{ name: "title", value: "x" }, { name: "image", value: "z" }], mod, { z: { ...banner, filename: "notes.txt", content_type: "text/plain" } })).answer ?? "", /isn't a picture/);
  assert.match((await embed([{ name: "title", value: "x" }, { name: "channel", value: "closed" }])).answer ?? "", /I can't post in <#closed>/);

  // without a title or words a box opens, and the picture sent with the command waits for it
  const opened = await embed([{ name: "image", value: "pic" }], mod, { pic: banner });
  assert.equal(opened.type, 9);
  assert.equal(opened.data.custom_id, "embed:i1");
  assert.equal((await box("i1", "Patch notes", "line one\nline two")).answer, "Posted it in <#cards>: https://discord.com/channels/g/cards/m3");
  assert.deepEqual(postedCards[2].embeds, [{ color: 0x57f287, title: "Patch notes", description: "line one\nline two", image: { url: "attachment://My_Banner.png" } }]);
  // a box answered twice, or after its wait ran out, finds nothing to post
  assert.match((await box("i1", "again", "")).answer ?? "", /open too long/);
  assert.equal(postedCards.length, 3);
});

test("the list says how a module was made, how it's trending this week and who saved it", async () => {
  resetDownloadsForTest();
  resetFavouritesForTest();
  await env.DB.prepare("DELETE FROM module_downloads_daily").run();
  await env.DB.prepare("DELETE FROM favourites").run();
  await putJson(env, "listing:1001", listing);
  await putJson(env, "listing:2001", listing);
  // two linked modules, so their tags are all that's read
  const linked = { ...listing, install: "link", link: "https://github.com/maker/thing" };
  await putJson(env, "listing:4001", linked);
  await putJson(env, "listing:3001", linked);
  const before = packThread.applied_tags;
  packThread.applied_tags = ["t-ai"] as never[];
  hiddenThread.applied_tags = ["t-ai", "t-fullai"] as never[];
  try {
    await worker.scheduled({}, env, ctx);
    await Promise.all(pending);
    const member = await signIn("member");
    const buyer = await signIn("buyer");

    // this week is today and the six days before it, last week the seven before that, older days count for neither
    const today = Math.floor(Date.now() / 86_400_000);
    for (const [post, day, count] of [["1001", today, 3], ["1001", today - 6, 2], ["1001", today - 9, 4], ["4001", today - 8, 6], ["4001", today - 20, 50]] as const) {
      await env.DB.prepare("INSERT INTO module_downloads_daily (post_id, day, count) VALUES (?, ?, ?)").bind(post, day, count).run();
    }

    // a heart from two people, then one takes theirs back
    assert.deepEqual(await (await call("/favourites/1001", member, "PUT")).json(), { favourite: true, favourites: 1 });
    assert.deepEqual(await (await call("/favourites/1001", buyer, "PUT")).json(), { favourite: true, favourites: 2 });
    assert.deepEqual(await (await call("/favourites/4001", buyer, "PUT")).json(), { favourite: true, favourites: 1 });
    assert.deepEqual(await (await call("/favourites/4001", buyer, "PUT")).json(), { favourite: true, favourites: 1 }, "saving twice is still one heart");
    assert.deepEqual(await (await call("/favourites/4001", buyer, "DELETE")).json(), { favourite: false, favourites: 0 });
    assert.equal((await call("/favourites/9999", member, "PUT")).status, 404, "only modules in the store can be saved");
    assert.deepEqual(await (await call("/favourites", buyer)).json(), { favourites: ["1001"] });

    const list = (await (await call("/modules", member)).json()) as { trending: string[]; favourited: string[]; categories: string[]; modules: Array<{ id: string; ai: string; weekly: number; lastWeek: number; favourites: number; favourite: boolean }> };
    const byId = Object.fromEntries(list.modules.map((m) => [m.id, m]));
    assert.deepEqual([byId["1001"].weekly, byId["1001"].lastWeek], [5, 4]);
    assert.deepEqual([byId["4001"].weekly, byId["4001"].lastWeek], [0, 6]);
    assert.deepEqual(list.trending, ["1001"], "only this week's downloads trend");
    assert.deepEqual(list.favourited, ["1001"]);
    assert.deepEqual([byId["1001"].favourites, byId["1001"].favourite], [2, true]);
    assert.equal(byId["4001"].favourite, false);
    // the ai tags become a note, fully generated winning over contains, and never a store category
    assert.equal(byId["1001"].ai, "none");
    assert.equal(byId["4001"].ai, "contains");
    assert.equal(byId["3001"].ai, "full");
    assert.ok(!list.categories.some((c) => /ai/i.test(c)), "ai tags aren't categories");
  } finally {
    packThread.applied_tags = before;
    hiddenThread.applied_tags = [];
  }
});

test("the page after sign-in has a token to paste in mochy, good once and for ten minutes", async () => {
  resetTokenTriesForTest();
  const start = await call("/login?state=abcdefghijklmnop1234");
  const oauthState = new URL(start.headers.get("Location") ?? "").searchParams.get("state") ?? "";
  const back = await call(`/callback?code=member&state=${encodeURIComponent(oauthState)}`);
  const page = await back.text();
  assert.equal(back.headers.get("Cache-Control"), "no-store");
  assert.match(page, /Copy Token here if unsuccessful/);
  assert.match(page, /Continue to mochy/);
  const session = page.match(/session=([0-9a-f]{64})/)?.[1];
  const token = page.match(/<code id="token">([A-Z0-9]{4}-[A-Z0-9]{4})<\/code>/)?.[1] ?? "";
  assert.ok(session && token, "the page carries the app link and the token");

  const redeem = async (typed: string, ip = "1.2.3.4") => {
    const { time, signature } = await sign("POST", "/redeem", "");
    return worker.fetch(new Request("https://feed.test/redeem", { method: "POST", body: JSON.stringify({ token: typed }), headers: { "Content-Type": "application/json", "X-Mochy-Time": time, "X-Mochy-Sign": signature, "CF-Connecting-IP": ip } }), env, ctx);
  };
  // typed in lowercase without the dash still works, once
  const got = await redeem(token.toLowerCase().replace("-", ""));
  assert.deepEqual(await got.json(), { session });
  assert.equal((await redeem(token)).status, 400, "a token works once");
  assert.equal((await call("/me", session)).status, 200, "the session it handed over is signed in");
  // only official builds can redeem one
  assert.equal((await worker.fetch(new Request("https://feed.test/redeem", { method: "POST", body: JSON.stringify({ token }) }), env, ctx)).status, 403);
  // guessing runs out of tries
  for (let i = 0; i < 8; i++) await redeem("AAAA-AAAA", "6.6.6.6");
  assert.equal((await redeem("AAAA-AAAA", "6.6.6.6")).status, 429);
  // and a token runs out after ten minutes
  await env.DB.prepare("UPDATE kv SET expires_at = ? WHERE key LIKE 'paste:%'").bind(Date.now() - 1).run();
  const stale = (await (await call(`/callback?code=member&state=${encodeURIComponent(oauthState)}`)).text()).match(/<code id="token">([A-Z0-9-]+)<\/code>/)?.[1] ?? "";
  await env.DB.prepare("UPDATE kv SET expires_at = ? WHERE key LIKE 'paste:%'").bind(Date.now() - 1).run();
  assert.equal((await redeem(stale)).status, 400);

  // socials signs in on its own app; its page shows discord's code and links back to mochy
  const socials = await (await call("/socials/signed-in?code=abcdefghij1234567890&state=st4te1234567890ab", undefined, "GET", false)).text();
  assert.match(socials, /<code id="token">abcdefghij1234567890<\/code>/);
  assert.match(socials, /mochy-socials:\/\/signed-in\?state=st4te1234567890ab&amp;code=abcdefghij1234567890/);
  const cancelled = await (await call("/socials/signed-in?error=access_denied&state=st4te1234567890ab", undefined, "GET", false)).text();
  assert.doesNotMatch(cancelled, /id="token"/);
  assert.match(cancelled, /didn't finish/);
});

// mochy's module feed: discord sign-in for the app, the module list for people in the server, and the zips; a cron and the module commands keep the list fresh, and the bot stays online

import { commandPayloads } from "./catalog.ts";
import { attachmentsOf, bot, botWrite, tokens, type Message } from "./discord.ts";
import type { Context, Env } from "./env.ts";
import { buildIndex, isMochyPack, isZip, loadIndex, type FeedIndex, type FeedModule } from "./feed.ts";
import { interaction } from "./interactions.ts";
import { liftEndedLocks } from "./lock.ts";
import { liftEndedBans } from "./moderation.ts";
import type { Picture } from "./listing.ts";
import { loadChart, loadCollections, resolveCollections } from "./chart.ts";
import { allowDownloadPing, flushDownloads, loadDownloadCounts, recordDownload } from "./downloads.ts";
import { signedByOfficialBuild } from "./official.ts";
import { canView } from "./permissions.ts";
import { forget, fromTokens, load, newSessionId, save, type Session } from "./session.ts";
import { assetsMigrated, getBlob, getText, migrateBlobsToR2, pruneExpired, putText } from "./store.ts";
import { loadZipCopies, storedZip, syncZipCopies, zipCopiesOn, zipUrl, type ZipCopies } from "./zips.ts";

export { Presence } from "./presence.ts";
export { Talker } from "./disgrace.ts";

// who they are, and which roles they have in the server, which is all the paid forum's lock needs
const Scopes = "identify guilds.members.read";
let commandsCheckedAt = 0;

export default {
  async fetch(request: Request, env: Env, ctx: Context): Promise<Response> {
    const url = new URL(request.url);
    if (commandsCheckedAt === 0 || (commandsCheckedAt > 0 && Date.now() - commandsCheckedAt > 60_000)) {
      commandsCheckedAt = Date.now();
      ctx.waitUntil(syncCommands(env));
    }
    try {
      if (request.method === "POST" && url.pathname === "/interactions") return await interaction(request, env, ctx);
      if (request.method === "GET" && url.pathname === "/login") {
        const state = url.searchParams.get("state") ?? "";
        if (!(await signedByOfficialBuild(env, url.searchParams.get("t"), url.searchParams.get("sig"), "GET", "/login", state))) return unofficial();
        return await login(url, env);
      }
      if (request.method === "GET" && url.pathname === "/callback") return await callback(url, env);
      if (request.method === "GET" && url.pathname.startsWith("/icons/")) return await icon(url.pathname.slice(7), request, env, ctx);
      if (request.method === "GET" && url.pathname.startsWith("/pictures/")) return await picture(url.pathname.slice(10), request, env, ctx);
      // check the official build signature before touching d1 or discord, so unsigned traffic can't trigger session lookups or token refreshes
      const bearer = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "").trim() ?? "";
      const signature = [request.headers.get("X-Mochy-Time"), request.headers.get("X-Mochy-Sign")] as const;
      if (!(await signedByOfficialBuild(env, signature[0], signature[1], request.method, url.pathname, bearer))) return unofficial();
      const signedIn = await load(env, request);
      if (request.method === "POST" && url.pathname === "/signout") {
        if (signedIn) await forget(env, signedIn.id);
        return json({ ok: true });
      }
      if (!signedIn) return json({ error: "signed_out" }, 401);
      const { session } = signedIn;
      if (request.method === "GET" && url.pathname === "/me") return json(me(session, env));
      if (!session.member) return json({ error: "not_member", invite: env.INVITE_URL, ...me(session, env) }, 403);
      const index = await loadIndex(env);
      if (!index) {
        ctx.waitUntil(buildIndex(env));
        return json({ error: "warming_up" }, 503);
      }
      if (request.method === "GET" && url.pathname === "/modules") {
        const assetBase = env.ASSETS && env.ASSETS_URL && (await assetsMigrated(env))
          ? env.ASSETS_URL.replace(/\/+$/, "")
          : url.origin;
        countDirectDownloads(request.headers.get("X-Mochy-Added"), index, session, env, ctx);
        const [savedChart, savedCollections, counts, copies] = await Promise.all([
          loadChart(env),
          loadCollections(env),
          loadDownloadCounts(env),
          loadZipCopies(env),
        ]);
        const zipBase = zipCopiesOn(env) && env.ASSETS_URL ? env.ASSETS_URL.replace(/\/+$/, "") : null;
        const modules = listFor(index, session, assetBase, counts, copies, zipBase);
        // only spots holding a module this person can see; the app keeps them in chart order
        const shown = new Set(modules.map((m) => m.id));
        const chart = savedChart.filter((id): id is string => !!id && shown.has(id));
        const visibleFeed = index.modules.filter((m) => shown.has(m.id));
        const collections = resolveCollections(visibleFeed, savedCollections);
        // popular ranks every visible module with recorded downloads, highest first (newest wins a tie)
        const popular = modules
          .filter((m) => m.downloads > 0)
          .sort((a, b) => b.downloads - a.downloads || (b.updated ?? 0) - (a.updated ?? 0))
          .map((m) => m.id);
        return json({ updated: index.updated, me: me(session, env), chart, collections, popular, categories: index.categories ?? [], modules });
      }
      const zip = url.pathname.match(/^\/modules\/(\d+)\/zip$/);
      if (request.method === "GET" && zip) return await download(zip[1], index, session, env, ctx, url.searchParams.get("item"));
      const hit = url.pathname.match(/^\/modules\/(\d+)\/download$/);
      if (request.method === "POST" && hit) return trackDownload(hit[1], index, session, env, ctx);
      return json({ error: "not_found" }, 404);
    } catch (e) {
      console.log(`${url.pathname} failed: ${(e as Error).stack ?? e}`);
      return json({ error: "server" }, 500);
    }
  },

  async scheduled(_event: unknown, env: Env, ctx: Context): Promise<void> {
    ctx.waitUntil(syncCommands(env));
    ctx.waitUntil(buildIndex(env));
    ctx.waitUntil(flushDownloads(env).catch((e) => console.log(`couldn't flush download counts: ${(e as Error).message}`)));
    ctx.waitUntil(keepOnline(env));
    ctx.waitUntil(pruneExpired(env).catch((e) => console.log(`couldn't prune expired entries: ${(e as Error).message}`)));
    ctx.waitUntil(migrateBlobsToR2(env).catch((e) => console.log(`couldn't migrate blobs to r2: ${(e as Error).message}`)));
    ctx.waitUntil(syncZipCopies(env).catch((e) => console.log(`couldn't copy zips to r2: ${(e as Error).message}`)));
    // temp bans and timed locks end here, so they can be up to 10 minutes late
    ctx.waitUntil(liftEndedBans(env).catch((e) => console.log(`couldn't lift ended bans: ${(e as Error).message}`)));
    ctx.waitUntil(liftEndedLocks(env).catch((e) => console.log(`couldn't lift ended locks: ${(e as Error).message}`)));
  },
};

// pushes changed slash commands to discord using the worker's own bot token, skipping when the hash already matches
async function syncCommands(env: Env): Promise<void> {
  try {
    const payload = commandPayloads();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(payload)));
    const hash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
    if ((await getText(env, "commands_hash")) === hash) {
      commandsCheckedAt = -1;
      return;
    }
    await botWrite(env, "PUT", `/applications/${env.CLIENT_ID}/guilds/${env.GUILD_ID}/commands`, payload);
    commandsCheckedAt = -1;
    await putText(env, "commands_hash", hash).catch((e) => console.log(`couldn't store commands_hash: ${(e as Error).message}`));
  } catch (e) {
    console.log(`couldn't sync slash commands: ${(e as Error).message}`);
  }
}

// wakes the bot's gateway connection if it ever stopped, so it's never offline for more than a cron run
async function keepOnline(env: Env): Promise<void> {
  try {
    await env.PRESENCE.get(env.PRESENCE.idFromName("bot")).fetch("https://presence/");
  } catch (e) {
    console.log(`couldn't wake the bot: ${(e as Error).message}`);
  }
}

// a pack's size is all its zips together, null when it's only links
function packSize(m: FeedModule): number | null {
  const sizes = (m.listing.pack ?? []).map((item) => item.size).filter((size): size is number => size != null);
  return sizes.length ? sizes.reduce((a, b) => a + b, 0) : null;
}

// discord ids carry the time they were made, in milliseconds since the start of 2015
function snowflakeTime(id: string): number {
  return Number(BigInt(id) >> 22n) + 1420070400000;
}

// what a fork or a changed copy gets; the app shows its "you're using a fork" page for it
function unofficial(): Response {
  return json({ error: "unofficial_build" }, 403);
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
}

function me(session: Session, env: Env) {
  return { name: session.name, avatar: session.avatar, member: session.member, invite: env.INVITE_URL };
}

// stateless hmac-signed oauth state so /callback only accepts sign-ins that started at a signed /login, with zero kv writes
const LoginStateTtlSeconds = 600;
const StatePattern = /^[A-Za-z0-9_-]{16,128}$/;

async function signOAuthState(env: Env, state: string, time: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.STORE_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`oauth\n${time}\n${state}`));
  const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${state}.${time}.${hex}`;
}

async function verifyOAuthState(env: Env, raw: string): Promise<string | null> {
  const parts = raw.split(".");
  if (parts.length !== 3 || !env.STORE_KEY) return null;
  const [state, timeStr, sigHex] = parts;
  if (!StatePattern.test(state) || !/^\d+$/.test(timeStr) || !/^[0-9a-f]{64}$/i.test(sigHex)) return null;
  if (Math.abs(Date.now() / 1000 - Number(timeStr)) > LoginStateTtlSeconds) return null;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.STORE_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const given = new Uint8Array(sigHex.match(/../g)!.map((pair) => parseInt(pair, 16)));
  const ok = await crypto.subtle.verify("HMAC", key, given, new TextEncoder().encode(`oauth\n${timeStr}\n${state}`));
  return ok ? state : null;
}

// the app's own state comes back with the session, so the app knows the sign-in it gets back is the one it started
async function login(url: URL, env: Env): Promise<Response> {
  const state = url.searchParams.get("state") ?? "";
  if (!StatePattern.test(state)) return json({ error: "bad_state" }, 400);
  const signedState = await signOAuthState(env, state, Math.floor(Date.now() / 1000));
  const authorize = new URL("https://discord.com/oauth2/authorize");
  authorize.search = new URLSearchParams({
    client_id: env.CLIENT_ID,
    response_type: "code",
    redirect_uri: `${url.origin}/callback`,
    scope: Scopes,
    state: signedState,
    prompt: "none",
  }).toString();
  return Response.redirect(authorize.toString(), 302);
}

async function callback(url: URL, env: Env): Promise<Response> {
  const state = await verifyOAuthState(env, url.searchParams.get("state") ?? "");
  if (!state) return unofficial();
  const code = url.searchParams.get("code");
  const back = new URL(env.APP_REDIRECT);
  back.searchParams.set("state", state);
  if (!code) {
    back.searchParams.set("error", url.searchParams.get("error") ?? "cancelled");
    return backToApp(back);
  }
  const granted = await tokens(env, { grant_type: "authorization_code", code, redirect_uri: `${url.origin}/callback` });
  const id = newSessionId();
  await save(env, id, await fromTokens(env, granted));
  back.searchParams.set("session", id);
  return backToApp(back);
}

// a page rather than a bare redirect: some browsers won't follow a redirect into an app on their own, so there's a button too
function backToApp(target: URL): Response {
  const link = target.toString().replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  const page = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="0;url=${link}"><title>Back to Mochy</title>
<body style="background:#000;color:#fff;font:16px system-ui;display:grid;place-items:center;height:100vh;margin:0">
<a href="${link}" style="color:#000;background:#fff;padding:14px 22px;border-radius:999px;text-decoration:none;font-weight:600">Back to Mochy</a>
<script>location.replace(${JSON.stringify(target.toString())})</script></body>`;
  return new Response(page, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

// a forum they can't see in discord isn't listed, except a paid one, which shows locked so people know it's there
function lockedFor(module: FeedModule, index: FeedIndex, session: Session): boolean | null {
  const forum = index.forums[module.forum];
  if (!forum) return null;
  const visible = canView(index.guild, session.userId, session.roles, forum.overwrites);
  if (visible) return false;
  return module.paid ? true : null;
}

function listFor(index: FeedIndex, session: Session, origin: string, counts: Map<string, number>, copies: ZipCopies, zipBase: string | null) {
  return index.modules.flatMap((m) => {
    const locked = lockedFor(m, index, session);
    if (locked === null) return [];
    const picture = (p: Picture) => `${origin}/pictures/${m.id}/${p.id}`;
    // a free zip comes straight from r2 once it's copied; until then the app asks /modules/<post>/zip
    const direct = (attachment: string | null | undefined) => (m.paid ? null : zipUrl(copies, zipBase, attachment));
    return [{
      id: m.id,
      name: m.name,
      moduleId: m.moduleId,
      version: m.version,
      author: m.author,
      description: m.listing.description || m.description,
      kind: m.kind,
      category: m.category ?? null,
      subcategory: m.subcategory ?? null,
      tags: m.tags,
      flairs: m.flairs ?? m.tags,
      downloads: counts.get(m.id) ?? 0,
      paid: m.paid,
      locked,
      install: m.listing.install ?? "zip",
      link: m.listing.link ?? null,
      icon: m.listing.icon ? picture(m.listing.icon) : m.hasIcon ? `${origin}/icons/${m.id}` : null,
      banner: m.listing.banner ? picture(m.listing.banner) : null,
      previews: m.listing.previews.map(picture),
      postUrl: m.postUrl,
      size: m.zip?.size ?? packSize(m),
      zip: direct(m.zip?.attachment),
      // a pack's modules, each added on its own; a zip comes from /modules/<post>/zip?item=<its id>
      pack: (m.listing.pack ?? []).map((item) => ({
        id: item.id,
        kind: item.kind,
        name: item.name,
        moduleId: item.moduleId,
        version: item.version,
        size: item.size,
        icon: item.icon ? picture(item.icon) : null,
        link: item.link,
        zip: item.kind === "zip" ? direct(item.id) : null,
      })),
      // when it last changed, in milliseconds: the zip's message for a zip, the last publish for a link
      updated: m.zip ? snowflakeTime(m.zip.message) : (m.listing.updatedAt ?? m.listing.publishedAt),
    }];
  });
}

// lightweight counter ping for link and web modules (zip downloads are already counted on /zip with zero extra requests)
function trackDownload(postId: string, index: FeedIndex, session: Session, env: Env, ctx: Context): Response {
  if (!allowDownloadPing(session.userId)) return new Response(null, { status: 204 });
  const module = index.modules.find((m) => m.id === postId);
  if (!module) return json({ error: "not_found" }, 404);
  const locked = lockedFor(module, index, session);
  if (locked === null) return json({ error: "not_found" }, 404);
  if (locked) return json({ error: "locked" }, 403);
  recordDownload(env, ctx, postId, session.userId);
  return json({ ok: true });
}

// zips the app fetched straight from r2 ride along on its next visit to the list, so counting them costs no request of their own
function countDirectDownloads(header: string | null, index: FeedIndex, session: Session, env: Env, ctx: Context): void {
  if (!header) return;
  const ids = new Set(header.split(",").map((id) => id.trim()).filter((id) => /^\d+$/.test(id)).slice(0, 20));
  for (const postId of ids) {
    const module = index.modules.find((m) => m.id === postId);
    if (module && lockedFor(module, index, session) === false) recordDownload(env, ctx, postId, session.userId);
  }
}

// older apps still fetch zips through here: from the r2 copy when there is one, or else from discord, whose file links run out after a day so a fresh one is asked for every time
async function download(postId: string, index: FeedIndex, session: Session, env: Env, ctx: Context, item: string | null): Promise<Response> {
  const module = index.modules.find((m) => m.id === postId);
  if (!module) return json({ error: "not_found" }, 404);
  const locked = lockedFor(module, index, session);
  if (locked === null) return json({ error: "not_found" }, 404);
  if (locked) return json({ error: "locked" }, 403);
  // a linked module is added from its link, so there's no zip to hand over
  // a pack's zip is one of its items; anything else has one zip of its own, or none for a link
  const packed = item ? module.listing.pack?.find((p) => p.kind === "zip" && p.id === item) : null;
  if (item && !packed) return json({ error: "not_found" }, 404);
  const zip = packed?.message ? { message: packed.message, attachment: packed.id } : module.zip;
  if (!zip) return json({ error: "not_a_zip" }, 404);
  const stored = await storedZip(env, zip.attachment);
  if (stored) {
    recordDownload(env, ctx, postId, session.userId);
    return zipResponse(stored.body, stored.type, stored.filename);
  }
  const message = await bot<Message>(env, `/channels/${postId}/messages/${zip.message}`);
  const files = attachmentsOf(message);
  const attachment = files.find((a) => a.id === zip.attachment) ?? files.find(isZip);
  if (!attachment) return json({ error: "gone" }, 410);
  const file = await fetch(attachment.url);
  if (!file.ok || !file.body) return json({ error: "gone" }, 502);
  recordDownload(env, ctx, postId, session.userId);
  return zipResponse(file.body, isMochyPack(attachment) ? "application/octet-stream" : "application/zip", attachment.filename);
}

function zipResponse(body: BodyInit, contentType: string, filename: string): Response {
  return new Response(body, {
    headers: {
      "Content-Type": contentType,
      "Content-Disposition": `attachment; filename="${filename.replace(/[^\w.-]/g, "_")}"`,
      "Cache-Control": "no-store",
    },
  });
}

// cloudflare's built-in cache api when running on a custom domain (no-op on workers.dev and absent in node tests)
interface EdgeCache {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

function edgeCache(): EdgeCache | null {
  return (globalThis as { caches?: { default?: EdgeCache } }).caches?.default ?? null;
}

// a store page's banner, previews or icon; each picture's address carries its own id, so it can be kept for good
async function picture(path: string, request: Request, env: Env, ctx: Context): Promise<Response> {
  const parts = path.match(/^(\d+)\/(\w+)$/);
  if (!parts) return json({ error: "not_found" }, 404);
  const cache = edgeCache();
  const cached = cache ? await cache.match(request) : undefined;
  if (cached) return cached;
  const blob = await getBlob(env, `picture:${parts[1]}:${parts[2]}`);
  if (!blob) return json({ error: "not_found" }, 404);
  const response = new Response(blob.bytes as BodyInit, {
    headers: { "Content-Type": blob.type, "Cache-Control": "public, max-age=31536000, immutable" },
  });
  if (cache) ctx.waitUntil(cache.put(request, response.clone()));
  return response;
}

async function icon(postId: string, request: Request, env: Env, ctx: Context): Promise<Response> {
  if (!/^\d+$/.test(postId)) return json({ error: "not_found" }, 404);
  const cache = edgeCache();
  const cached = cache ? await cache.match(request) : undefined;
  if (cached) return cached;
  const blob = await getBlob(env, `icon:${postId}`);
  if (!blob) return json({ error: "not_found" }, 404);
  const response = new Response(blob.bytes as BodyInit, {
    headers: { "Content-Type": blob.type, "Cache-Control": "public, max-age=3600" },
  });
  if (cache) ctx.waitUntil(cache.put(request, response.clone()));
  return response;
}

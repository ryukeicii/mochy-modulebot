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
import { allowDownloadPing, flushDownloads, loadDownloadCounts, loadWeeklyCounts, pruneDailyDownloads, recordDownload, type Week } from "./downloads.ts";
import { allowFavouriteChange, favouriteCounts, favouritesOf, setFavourite } from "./favourites.ts";
import { signedByOfficialBuild } from "./official.ts";
import { finishWebSignIn, isWebState, submissionRoutes, sweepSubmissions } from "./submissions.ts";
import { redeem, TokenSeconds, tokenFor } from "./signinTokens.ts";
import { tokenPage } from "./submissionPage.ts";
import { canView } from "./permissions.ts";
import { aiOf, moreAi } from "./posts.ts";
import { forget, fromTokens, load, newSessionId, save, signOAuthState, StatePattern, verifyOAuthState, type Session } from "./session.ts";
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
      if (request.method === "GET" && url.pathname === "/socials/signed-in") return socialsSignedIn(url);
      if (request.method === "GET" && url.pathname.startsWith("/icons/")) return await icon(url.pathname.slice(7), request, env, ctx);
      if (request.method === "GET" && url.pathname.startsWith("/pictures/")) return await picture(url.pathname.slice(10), request, env, ctx);
      // the module form on mochy.fun signs people in on its own, through discord in the browser
      const form = await submissionRoutes(request, env, url);
      if (form) return form;
      // check the official build signature before touching d1 or discord, so unsigned traffic can't trigger session lookups or token refreshes
      const bearer = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "").trim() ?? "";
      const signature = [request.headers.get("X-Mochy-Time"), request.headers.get("X-Mochy-Sign")] as const;
      if (!(await signedByOfficialBuild(env, signature[0], signature[1], request.method, url.pathname, bearer))) return unofficial();
      // a token pasted in the app, for a phone that didn't open mochy from the sign-in page
      if (request.method === "POST" && url.pathname === "/redeem") {
        const typed = String(((await request.json().catch(() => ({}))) as { token?: unknown }).token ?? "");
        const got = await redeem(env, typed, request.headers.get("CF-Connecting-IP") ?? "someone");
        if (got === "slow_down") return json({ error: "slow_down" }, 429);
        if (!got) return json({ error: "bad_token" }, 400);
        return json({ session: got.session });
      }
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
        const [savedChart, savedCollections, counts, copies, weekly, hearts, mine] = await Promise.all([
          loadChart(env),
          loadCollections(env),
          loadDownloadCounts(env),
          loadZipCopies(env),
          loadWeeklyCounts(env),
          favouriteCounts(env),
          favouritesOf(env, session.userId),
        ]);
        const zipBase = zipCopiesOn(env) && env.ASSETS_URL ? env.ASSETS_URL.replace(/\/+$/, "") : null;
        const modules = listFor(index, session, assetBase, { counts, weekly, hearts, mine: new Set(mine) }, copies, zipBase);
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
        // this week's downloads, highest first; the app draws the arrow from last week's
        const trending = modules
          .filter((m) => m.weekly > 0)
          .sort((a, b) => b.weekly - a.weekly || b.downloads - a.downloads)
          .map((m) => m.id);
        const favourited = modules
          .filter((m) => m.favourites > 0)
          .sort((a, b) => b.favourites - a.favourites || b.downloads - a.downloads)
          .map((m) => m.id);
        return json({ updated: index.updated, me: me(session, env), chart, collections, popular, trending, favourited, categories: index.categories ?? [], modules });
      }
      if (request.method === "GET" && url.pathname === "/favourites") return json({ favourites: await favouritesOf(env, session.userId) });
      const heart = url.pathname.match(/^\/favourites\/(\d+)$/);
      if (heart && (request.method === "PUT" || request.method === "DELETE")) return await favourite(heart[1], request.method === "PUT", index, session, env);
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
    ctx.waitUntil(pruneDailyDownloads(env).catch((e) => console.log(`couldn't prune old daily downloads: ${(e as Error).message}`)));
    ctx.waitUntil(sweepSubmissions(env).catch((e) => console.log(`couldn't sweep old module forms: ${(e as Error).message}`)));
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
  if (isWebState(state)) return finishWebSignIn(env, url, state);
  const code = url.searchParams.get("code");
  const back = new URL(env.APP_REDIRECT);
  back.searchParams.set("state", state);
  if (!code) {
    back.searchParams.set("error", url.searchParams.get("error") ?? "cancelled");
    return page(tokenPage(back.toString(), null, StoreWhere, 0));
  }
  const granted = await tokens(env, { grant_type: "authorization_code", code, redirect_uri: `${url.origin}/callback` });
  const id = newSessionId();
  await save(env, id, await fromTokens(env, granted));
  back.searchParams.set("session", id);
  const token = await tokenFor(env, id, state);
  return page(tokenPage(back.toString(), token, StoreWhere, Date.now() + TokenSeconds * 1000));
}

// where the token goes in the app, said on the page
const StoreWhere = "the module store's Sign in, then Paste a token";
const SocialsWhere = "Socials, Sign in with Discord, then Paste a token";

// socials signs in on its own discord app, which sends the browser here; the code is useless without the secret the app kept, so it's safe to show
function socialsSignedIn(url: URL): Response {
  const code = url.searchParams.get("code") ?? "";
  const state = url.searchParams.get("state") ?? "";
  const back = new URL("mochy-socials://signed-in");
  if (/^[A-Za-z0-9_-]{1,128}$/.test(state)) back.searchParams.set("state", state);
  if (!/^[A-Za-z0-9]{10,100}$/.test(code)) {
    back.searchParams.set("error", url.searchParams.get("error")?.slice(0, 40) ?? "cancelled");
    return page(tokenPage(back.toString(), null, SocialsWhere, 0));
  }
  back.searchParams.set("code", code);
  return page(tokenPage(back.toString(), code, SocialsWhere, Date.now() + TokenSeconds * 1000));
}

function page(html: string): Response {
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY" } });
}

// a forum they can't see in discord isn't listed, except a paid one, which shows locked so people know it's there
function lockedFor(module: FeedModule, index: FeedIndex, session: Session): boolean | null {
  const forum = index.forums[module.forum];
  if (!forum) return null;
  const visible = canView(index.guild, session.userId, session.roles, forum.overwrites);
  if (visible) return false;
  return module.paid ? true : null;
}

// what the list says about how people use each module: all-time downloads, this week against last, and the hearts
interface Usage {
  counts: Map<string, number>;
  weekly: Map<string, Week>;
  hearts: Map<string, number>;
  mine: Set<string>;
}

function listFor(index: FeedIndex, session: Session, origin: string, usage: Usage, copies: ZipCopies, zipBase: string | null) {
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
      downloads: usage.counts.get(m.id) ?? 0,
      weekly: usage.weekly.get(m.id)?.week ?? 0,
      lastWeek: usage.weekly.get(m.id)?.last ?? 0,
      favourites: usage.hearts.get(m.id) ?? 0,
      favourite: usage.mine.has(m.id),
      ai: moreAi(aiOf(m.tags), m.listing.ai),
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

// a heart on a module this person can see; a locked paid one can be saved too, so it's there once they buy it
async function favourite(postId: string, on: boolean, index: FeedIndex, session: Session, env: Env): Promise<Response> {
  const module = index.modules.find((m) => m.id === postId);
  if (!module || lockedFor(module, index, session) === null) return json({ error: "not_found" }, 404);
  if (!allowFavouriteChange(session.userId)) return json({ error: "slow_down" }, 429);
  if ((await setFavourite(env, session.userId, postId, on)) === "full") return json({ error: "too_many" }, 409);
  const hearts = await favouriteCounts(env);
  return json({ favourite: on, favourites: hearts.get(postId) ?? 0 });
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

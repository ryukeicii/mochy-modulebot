// the form on mochy.fun/modulesubmissions/<id>: /publish, /update and /edit hand the maker a private link, they sign in with discord there, answer the questions and send it, and this finishes what the command started

import type { Outcome } from "./commands.ts";
import { asUser, attachmentsOf, bot, botWrite, tokens, type Attachment, type Message, type Thread } from "./discord.ts";
import type { Env } from "./env.ts";
import { adoptZip, dropParkedIcon, refreshPost, type PostRead } from "./feed.ts";
import { publishedCard, updatedCard } from "./announce.ts";
import { changeListing, dropPictures, loadListing, MaxDescription, MaxPictureBytes, MaxPreviews, picturesOf, savePicture, type Listing, type Picture } from "./listing.ts";
import { aiOf, cleanTitle, isAiTag, moreAi, needsPreviews, type AiUse } from "./posts.ts";
import { signOAuthState } from "./session.ts";
import { deleteBlob, deleteKey, getJson, listJsonByPrefix, putBlob, putJson } from "./store.ts";
import { submissionPage } from "./submissionPage.ts";

export type SubmissionKind = "publish" | "update" | "edit";

export interface Submission {
  id: string;
  kind: SubmissionKind;
  postId: string;
  userId: string;
  createdAt: number;
  // the store page the command worked out, before the form's words and pictures
  base: Listing;
  // the zip the command read, made the post's zip once the form is sent so the store doesn't switch to it before; its icon waits to the side
  read: PostRead | null;
  // what the zip says, shown on the form; the manifest is the only place to change it
  version: string | null;
  // the version before an update, for the update card
  oldVersion: string | null;
  // a picture already in the post, offered as the banner until another one is picked
  postPicture: Attachment | null;
  // pictures sent through the form so far, cleared away when the form doesn't use them
  uploads: Picture[];
}

interface WebUser {
  userId: string;
  name: string;
  avatar: string | null;
}

// what the form sends back
interface Answers {
  name?: string;
  description?: string;
  version?: string;
  note?: string;
  icon?: string | null;
  banner?: string | null;
  previews?: string[];
  ai?: AiUse;
}

// a day to fill it in, like the old discord picture links lasted
const SubmissionSeconds = 24 * 60 * 60;
const TicketSeconds = 5 * 60;
const WebSessionSeconds = 2 * 60 * 60;
// the browser shrinks pictures before they're sent, so anything bigger than this wasn't shrunk
const MaxUploadBytes = 2 * 1024 * 1024;
const MaxUploads = 24;
const MaxName = 90;
const MaxVersion = 40;
const MaxNote = 1000;
const Cookie = "mochy_form";
const IdPattern = /^[0-9a-f]{32}$/;
const PostPicture = "post";
const AiAnswers: AiUse[] = ["none", "contains", "full"];
// the cron runs every 10 minutes, so a form that runs out before the next run is swept now
const SweepAheadMs = 11 * 60 * 1000;

// the private answer a command gives: a button to the form, open for a day
export async function offerForm(env: Env, fields: Omit<Submission, "id" | "createdAt" | "uploads">): Promise<Outcome> {
  const id = randomHex(16);
  const submission: Submission = { ...fields, id, createdAt: Date.now(), uploads: [] };
  await putJson(env, `submission:${id}`, submission, SubmissionSeconds);
  const url = `${formOrigin(env)}/modulesubmissions/${id}`;
  const what = { publish: "publishing", update: "this update", edit: "your changes" }[fields.kind];
  return {
    text: `Finish ${what} on this form: ${url}\nSign in with Discord there. The link works for 24 hours and only for you.`,
    components: [{ type: 1, components: [{ type: 2, style: 5, label: "Open the form", url }] }],
  };
}

// every /modulesubmissions address: the page, discord sign-in, and the form's own calls
export async function submissionRoutes(request: Request, env: Env, url: URL): Promise<Response | null> {
  const path = url.pathname.replace(/\/+$/, "");
  if (!path.startsWith("/modulesubmissions")) return null;
  const method = request.method;
  if (method === "GET" && path === "/modulesubmissions/signin") return startSignIn(env, url);
  const page = path.match(/^\/modulesubmissions\/([0-9a-f]{32})$/);
  if (method === "GET" && page) return html(submissionPage(page[1], env));
  // the form's calls only come from its own page, so a request from another site is turned away
  const origin = request.headers.get("Origin");
  if (method !== "GET" && origin && origin !== url.origin && origin !== formOrigin(env)) return json({ error: "wrong_origin" }, 403);
  if (method === "POST" && path === "/modulesubmissions/api/session") return startWebSession(request, env, url);
  const call = path.match(/^\/modulesubmissions\/api\/([0-9a-f]{32})(\/picture|\/picture-link)?$/);
  if (!call) return json({ error: "not_found" }, 404);
  const user = await webUser(request, env);
  if (!user) return json({ error: "signed_out", signIn: `/modulesubmissions/signin?s=${call[1]}` }, 401);
  const submission = await getJson<Submission>(env, `submission:${call[1]}`);
  if (!submission) return json({ error: "expired" }, 404);
  if (submission.userId !== user.userId) return json({ error: "not_yours", name: user.name }, 403);
  if (method === "GET" && !call[2]) return json(await formFacts(env, submission, user, url));
  if (method === "PUT" && call[2] === "/picture") return upload(request, env, submission, url);
  if (method === "POST" && call[2] === "/picture-link") return importLink(request, env, submission, url);
  if (method === "POST" && !call[2]) return send(request, env, submission);
  return json({ error: "not_found" }, 404);
}

// discord's sign-in, back on the worker's registered /callback, which hands over here
async function startSignIn(env: Env, url: URL): Promise<Response> {
  const id = url.searchParams.get("s") ?? "";
  if (!IdPattern.test(id)) return json({ error: "bad_form" }, 400);
  const state = `web-${id}-${randomHex(8)}`;
  const authorize = new URL("https://discord.com/oauth2/authorize");
  authorize.search = new URLSearchParams({
    client_id: env.CLIENT_ID,
    response_type: "code",
    redirect_uri: `${callbackOrigin(env, url)}/callback`,
    scope: "identify",
    state: await signOAuthState(env, state, Math.floor(Date.now() / 1000)),
    prompt: "none",
  }).toString();
  return Response.redirect(authorize.toString(), 302);
}

export function isWebState(state: string): boolean {
  return /^web-[0-9a-f]{32}-[0-9a-f]{16}$/.test(state);
}

// the callback for a form's sign-in: who they are goes into a one-time ticket, and the form trades it for its own cookie
export async function finishWebSignIn(env: Env, url: URL, state: string): Promise<Response> {
  const id = state.split("-")[1];
  const back = `${formOrigin(env)}/modulesubmissions/${id}`;
  const code = url.searchParams.get("code");
  if (!code) return Response.redirect(back, 302);
  const granted = await tokens(env, { grant_type: "authorization_code", code, redirect_uri: `${url.origin}/callback` });
  const me = (await (await asUser(granted.access_token, "/users/@me")).json()) as { id: string; username: string; global_name?: string | null; avatar?: string | null };
  const ticket = randomHex(24);
  const user: WebUser = {
    userId: me.id,
    name: me.global_name ?? me.username,
    avatar: me.avatar ? `https://cdn.discordapp.com/avatars/${me.id}/${me.avatar}.png?size=96` : null,
  };
  await putJson(env, `ticket:${ticket}`, user, TicketSeconds);
  // after the hash, so the ticket never reaches a server log on the way back
  return Response.redirect(`${back}#ticket=${ticket}`, 302);
}

async function startWebSession(request: Request, env: Env, url: URL): Promise<Response> {
  const ticket = String(((await request.json().catch(() => ({}))) as { ticket?: unknown }).ticket ?? "");
  if (!/^[0-9a-f]{48}$/.test(ticket)) return json({ error: "bad_ticket" }, 400);
  const user = await getJson<WebUser>(env, `ticket:${ticket}`);
  if (!user) return json({ error: "bad_ticket" }, 400);
  await deleteKey(env, `ticket:${ticket}`);
  const session = randomHex(32);
  await putJson(env, `websession:${await hash(session)}`, user, WebSessionSeconds);
  const secure = url.protocol === "https:" ? "; Secure" : "";
  return json({ name: user.name, avatar: user.avatar }, 200, {
    "Set-Cookie": `${Cookie}=${session}; Path=/modulesubmissions; Max-Age=${WebSessionSeconds}; HttpOnly; SameSite=Lax${secure}`,
  });
}

async function webUser(request: Request, env: Env): Promise<WebUser | null> {
  const cookie = (request.headers.get("Cookie") ?? "").split(/;\s*/).find((part) => part.startsWith(`${Cookie}=`))?.slice(Cookie.length + 1) ?? "";
  if (!/^[0-9a-f]{64}$/.test(cookie)) return null;
  return getJson<WebUser>(env, `websession:${await hash(cookie)}`);
}

// everything the form shows, worked out from the post as it is now
async function formFacts(env: Env, submission: Submission, user: WebUser, url: URL) {
  const thread = await bot<Thread>(env, `/channels/${submission.postId}`);
  const tags = await tagNamesOf(env, thread);
  const listing = (submission.kind === "publish" ? null : await loadListing(env, submission.postId)) ?? submission.base;
  const picture = (p: Picture | null) => (p ? { id: p.id, url: pictureUrl(env, url, submission.postId, p.id) } : null);
  return {
    kind: submission.kind,
    who: { name: user.name, avatar: user.avatar },
    name: cleanTitle(thread.name),
    install: listing.install ?? "zip",
    // a zip's version is in its manifest, so the form only shows it
    version: submission.version ?? listing.version ?? null,
    versionFixed: (listing.install ?? "zip") === "zip" || listing.install === "pack",
    oldVersion: submission.oldVersion,
    description: listing.description,
    ai: moreAi(aiOf(tags), listing.ai),
    previewsRequired: needsPreviews(tags),
    maxPreviews: MaxPreviews,
    maxDescription: MaxDescription,
    icon: picture(listing.icon),
    banner: picture(listing.banner),
    postPicture: submission.postPicture ? { id: PostPicture, url: submission.postPicture.url } : null,
    previews: listing.previews.map((p) => picture(p)),
    uploads: submission.uploads.map((p) => picture(p)),
  };
}

// a picture the browser already shrank, straight into the post's pictures
async function upload(request: Request, env: Env, submission: Submission, url: URL): Promise<Response> {
  const type = request.headers.get("Content-Type") ?? "";
  if (!/^image\/(png|jpeg|webp|gif)$/.test(type)) return json({ error: "not_a_picture" }, 415);
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (!bytes.length) return json({ error: "empty" }, 400);
  if (bytes.length > MaxUploadBytes) return json({ error: "too_big" }, 413);
  return keepUpload(env, submission, url, bytes, type);
}

// a picture from a link, discord's own included; copied once so a link that stops working doesn't take the picture with it
async function importLink(request: Request, env: Env, submission: Submission, url: URL): Promise<Response> {
  const given = String(((await request.json().catch(() => ({}))) as { url?: unknown }).url ?? "").trim();
  let link: URL;
  try {
    link = new URL(given);
  } catch {
    return json({ error: "bad_link" }, 400);
  }
  if (link.protocol !== "https:") return json({ error: "bad_link" }, 400);
  const response = await fetch(link.toString(), { redirect: "follow" }).catch(() => null);
  if (!response?.ok) return json({ error: "unreachable" }, 422);
  const type = (response.headers.get("Content-Type") ?? "").split(";")[0].trim();
  if (!/^image\/(png|jpeg|webp|gif)$/.test(type)) return json({ error: "not_a_picture" }, 415);
  if (Number(response.headers.get("Content-Length") ?? 0) > MaxPictureBytes) return json({ error: "too_big" }, 413);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > MaxPictureBytes) return json({ error: "too_big" }, 413);
  return keepUpload(env, submission, url, bytes, type);
}

async function keepUpload(env: Env, submission: Submission, url: URL, bytes: Uint8Array, type: string): Promise<Response> {
  if (submission.uploads.length >= MaxUploads) return json({ error: "too_many" }, 409);
  const picture: Picture = { id: `u${randomHex(8)}`, type };
  await putBlob(env, `picture:${submission.postId}:${picture.id}`, bytes, type);
  submission.uploads.push(picture);
  await putJson(env, `submission:${submission.id}`, submission, remainingSeconds(submission));
  return json({ id: picture.id, url: pictureUrl(env, url, submission.postId, picture.id) });
}

// the form's answers checked, then what the command would have done: the store page, the post's name and tags, its card
async function send(request: Request, env: Env, submission: Submission): Promise<Response> {
  const answers = (await request.json().catch(() => null)) as Answers | null;
  if (!answers) return json({ error: "bad_answers" }, 400);
  const thread = await bot<Thread>(env, `/channels/${submission.postId}`).catch(() => null);
  if (!thread) return json({ error: "post_gone", message: "The post is gone, so there's nothing to publish." }, 410);
  const old = await loadListing(env, submission.postId);
  if (submission.kind !== "publish" && !old) return json({ error: "not_published", message: "This post isn't in the store anymore. Run /publish on it first." }, 409);
  const tags = await tagNamesOf(env, thread);
  const problem = checkAnswers(answers, submission, tags);
  if (problem) return json({ error: "invalid", message: problem }, 422);

  let read: PostRead | undefined;
  const zip = submission.read?.zip;
  if (submission.read && zip) {
    // only checked to still be there, it was read when the command ran
    const message = await bot<Message>(env, `/channels/${thread.id}/messages/${zip.message}`).catch(() => null);
    if (!message || !attachmentsOf(message).some((a) => a.id === zip.attachment)) {
      return json({ error: "zip_gone", message: "The module file isn't in the post anymore. Post it again and run the command again." }, 409);
    }
    read = await adoptZip(env, thread, submission.read);
  }

  const base = submission.kind === "publish" ? submission.base : (old ?? submission.base);
  const known = new Map([...picturesOf(base), ...picturesOf(old), ...submission.uploads].filter((p): p is Picture => !!p).map((p) => [p.id, p]));
  const choose = async (id: string | null | undefined, current: Picture | null): Promise<Picture | null> => {
    if (id === undefined) return current;
    if (id === null || id === "") return null;
    if (id === PostPicture && submission.postPicture) return savePicture(env, submission.postId, submission.postPicture);
    return known.get(id) ?? current;
  };
  const answered = answers.ai ?? "none";
  const before = moreAi(aiOf(tags), old?.ai);
  // an update can add ai art but not take it away, the old files may still be in it; /edit can change it either way
  const ai = submission.kind === "update" ? moreAi(before, answered) : answered;
  const listing: Listing = {
    ...base,
    description: answers.description !== undefined ? answers.description.trim() : base.description,
    // a form sent without a banner choice takes the picture from the post, when there's no banner yet
    banner: await choose(answers.banner !== undefined ? answers.banner : !base.banner && submission.postPicture ? PostPicture : undefined, base.banner),
    icon: await choose(answers.icon, base.icon),
    previews: answers.previews ? answers.previews.map((id) => known.get(id)).filter((p): p is Picture => !!p) : base.previews,
    ai,
    ...(base.install === "link" || base.install === "web" ? { version: answers.version?.trim() || base.version || null, updatedAt: Date.now() } : {}),
  };
  await changeListing(env, submission.postId, old, listing);
  // pictures sent through the form but left out at the end
  await dropPictures(env, submission.postId, submission.uploads, picturesOf(listing));

  const name = submission.kind === "publish" && answers.name?.trim() ? answers.name.trim().slice(0, MaxName) : cleanTitle(thread.name);
  const notes: string[] = [];
  const renamed = await renameAndTag(env, thread, name, ai, notes);
  const module = await refreshPost(env, renamed, read);
  const shown = module?.name ?? name;
  const card = submission.kind === "publish"
    ? publishedCard(env, thread.id, shown, module, listing, submission.userId)
    : submission.kind === "update"
      ? updatedCard(env, thread.id, shown, module, listing, submission.oldVersion, answers.note ?? "")
      : null;
  if (card) {
    await botWrite(env, "POST", `/channels/${thread.id}/messages`, { embeds: [card], allowed_mentions: { parse: [] } })
      .catch((e) => console.log(`couldn't post the card in ${thread.id}: ${(e as Error).message}`));
  }
  if (submission.kind === "publish") {
    const role = await giveRole(env, thread.owner_id ?? submission.userId);
    if (role) notes.push(role);
  }
  await deleteKey(env, `submission:${submission.id}`);
  const done = { publish: `Published ${shown}${module?.version ? ` ${module.version}` : ""}.`, update: `Updated ${shown}${module?.version ? ` to ${module.version}` : ""}.`, edit: `Saved your changes to ${shown}.` }[submission.kind];
  return json({ done, notes, postUrl: `https://discord.com/channels/${env.GUILD_ID}/${thread.id}` });
}

// null when the answers are fine, otherwise what to fix, said the way the form shows it
export function checkAnswers(answers: Answers, submission: Submission, tags: string[]): string | null {
  if (answers.ai !== undefined && !AiAnswers.includes(answers.ai)) return "Pick an answer for the AI question.";
  if (submission.kind !== "update" && answers.ai === undefined) return "Answer the AI question before sending.";
  if (submission.kind === "publish" && !answers.name?.trim()) return "Give the module a name.";
  if ((answers.name ?? "").length > MaxName) return `Keep the name under ${MaxName} characters.`;
  if ((answers.description ?? "").length > MaxDescription) return `Keep the description under ${MaxDescription} characters.`;
  if ((answers.version ?? "").length > MaxVersion) return `Keep the version under ${MaxVersion} characters.`;
  if ((answers.note ?? "").length > MaxNote) return `Keep the update note under ${MaxNote} characters.`;
  if ((answers.previews ?? []).length > MaxPreviews) return `Up to ${MaxPreviews} previews.`;
  const previews = answers.previews ?? submission.base.previews.map((p) => p.id);
  if (needsPreviews(tags) && previews.length === 0) return "Looks and player themes need at least one preview, so people can see it before adding it.";
  return null;
}

// the store's name is the post's title, so a new name renames the post (its [TAG] in front kept), and the ai answer sets its ai tag
async function renameAndTag(env: Env, thread: Thread, name: string, ai: AiUse, notes: string[]): Promise<Thread> {
  const forum = await bot<{ available_tags?: Array<{ id: string; name: string }> }>(env, `/channels/${thread.parent_id}`).catch(() => null);
  const aiTags = (forum?.available_tags ?? []).filter((t) => isAiTag(t.name));
  const wanted = aiTags.find((t) => (ai === "full" ? /fully/i.test(t.name) : ai === "contains" ? /contains/i.test(t.name) : false));
  const current = thread.applied_tags ?? [];
  const tags = [...current.filter((id) => !aiTags.some((t) => t.id === id)), ...(wanted ? [wanted.id] : [])];
  const change: { name?: string; applied_tags?: string[] } = {};
  const oldName = cleanTitle(thread.name);
  if (name && name !== oldName) change.name = thread.name.includes(oldName) ? thread.name.replace(oldName, name) : name;
  if (tags.length > 5) {
    notes.push("Discord posts take 5 tags at most, so I couldn't add the AI tag. Take one off the post and run /edit to set it. The store shows it either way.");
  } else if (tags.join() !== current.join()) {
    change.applied_tags = tags;
  }
  if (!change.name && !change.applied_tags) return thread;
  try {
    await botWrite(env, "PATCH", `/channels/${thread.id}`, change, "Set from the module form");
    return { ...thread, ...(change.name ? { name: change.name } : {}), ...(change.applied_tags ? { applied_tags: change.applied_tags } : {}) };
  } catch (e) {
    console.log(`couldn't rename or tag ${thread.id}: ${(e as Error).message}`);
    notes.push("I couldn't change the post's name or tags. The bot needs Manage Threads in the forum.");
    return thread;
  }
}

async function tagNamesOf(env: Env, thread: Thread): Promise<string[]> {
  const forum = await bot<{ available_tags?: Array<{ id: string; name: string }> }>(env, `/channels/${thread.parent_id}`).catch(() => null);
  const names = new Map((forum?.available_tags ?? []).map((t) => [t.id, t.name]));
  return (thread.applied_tags ?? []).map((id) => names.get(id)).filter((n): n is string => !!n);
}

// publishing earns the post's maker a role; a missing permission only costs the role, never the publish
export async function giveRole(env: Env, userId: string): Promise<string | undefined> {
  try {
    await botWrite(env, "PUT", `/guilds/${env.GUILD_ID}/members/${userId}/roles/${env.PUBLISHER_ROLE}`);
    return undefined;
  } catch (e) {
    console.log(`couldn't give the publisher role: ${(e as Error).message}`);
    return "Published, but I couldn't hand out the publisher role. The bot needs Manage Roles, with its own role above that one.";
  }
}

// a submission that expires while pictures are being added keeps its own end, not a fresh day
function remainingSeconds(submission: Submission): number {
  return Math.max(60, Math.ceil((submission.createdAt + SubmissionSeconds * 1000 - Date.now()) / 1000));
}

function pictureUrl(env: Env, url: URL, postId: string, id: string): string {
  const base = env.ASSETS && env.ASSETS_URL ? env.ASSETS_URL.replace(/\/+$/, "") : url.origin;
  return `${base}/pictures/${postId}/${id}`;
}

export function formOrigin(env: Env): string {
  return (env.FORM_ORIGIN ?? "https://mochy.fun").replace(/\/+$/, "");
}

// discord only sends sign-ins back to the callback address it knows, which is the worker's own
function callbackOrigin(env: Env, url: URL): string {
  return (env.LOGIN_ORIGIN ?? url.origin).replace(/\/+$/, "");
}

function randomHex(bytes: number): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function hash(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers } });
}

function html(page: string): Response {
  return new Response(page, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer" } });
}

// run by the cron: a form that runs out within the next run, unsent, takes the pictures sent through it along, unless the store page uses them
export async function sweepSubmissions(env: Env, now = Date.now()): Promise<number> {
  let swept = 0;
  for (const [id, submission] of await listJsonByPrefix<Submission>(env, "submission:")) {
    if (submission.createdAt + SubmissionSeconds * 1000 - now > SweepAheadMs) continue;
    const listing = await loadListing(env, submission.postId);
    const kept = new Set(picturesOf(listing).filter((p): p is Picture => !!p).map((p) => p.id));
    for (const picture of submission.uploads) if (!kept.has(picture.id)) await deleteBlob(env, `picture:${submission.postId}:${picture.id}`);
    if (submission.read?.zip) await dropParkedIcon(env, submission.postId, submission.read.zip.message);
    await deleteKey(env, `submission:${id}`);
    swept++;
  }
  return swept;
}

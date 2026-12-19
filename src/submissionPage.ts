// the pages the worker shows on mochy.fun: the module form, one question at a time, and the sign-in page with a token to paste; both look like the site, header and dotted background included

import type { Env } from "./env.ts";

// the site's header: logo | github on the left, docs, download and community on the right
function header(): string {
  return `<header class="top"><div class="left"><a class="logo" href="https://mochy.fun/" aria-label="Mochy home"><img src="https://mochy.fun/assets/img/logo.svg" alt="" width="28" height="31"></a><span class="sep" aria-hidden="true"></span><a class="gh" href="https://github.com/realidkroo/Mochy-Music" aria-label="Mochy on GitHub" target="_blank" rel="noopener noreferrer"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.27-.01-1.18-.02-2.14-3.2.7-3.88-1.36-3.88-1.36-.52-1.33-1.28-1.68-1.28-1.68-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.68 0-1.25.45-2.28 1.18-3.08-.12-.29-.51-1.46.11-3.04 0 0 .97-.31 3.16 1.18a10.98 10.98 0 0 1 5.76 0c2.19-1.49 3.16-1.18 3.16-1.18.62 1.58.23 2.75.11 3.04.74.8 1.18 1.83 1.18 3.08 0 4.41-2.69 5.38-5.26 5.67.41.36.78 1.06.78 2.14 0 1.54-.01 2.79-.01 3.17 0 .31.21.68.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z"/></svg></a></div><nav class="links"><a href="https://mochy.fun/wiki/index.html">Docs</a><span aria-hidden="true"></span><a href="https://mochy.fun/download.html">Download</a><span aria-hidden="true"></span><a href="https://mochy.fun/index.html#community">Community</a></nav></header>`;
}

// the site's colours and font, and the dotted background of its pages
const BaseStyle = `
:root{--bg:#0e0e0f;--panel:#1b1b1d;--card:#161618;--line:#2a2a2e;--dot:rgba(255,255,255,.07);--fg:#fff;--soft:#a6a6ad;--faint:#6c6c74;--chip:#232327;--green:#30d158;--amber:#ffb340;--red:#ff6b5e;--font:"Inter",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
*{box-sizing:border-box}html,body{margin:0;background:var(--bg);color:var(--fg);font-family:var(--font);-webkit-font-smoothing:antialiased}
body{min-height:100vh;display:flex;flex-direction:column}
.top{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:22px clamp(16px,4vw,48px);background:#151516;border-bottom:1px solid var(--line)}
.left{display:flex;align-items:center;gap:18px}.logo img{display:block;opacity:.85}.sep{width:1.5px;height:30px;background:var(--faint)}
.gh svg{width:28px;height:28px;fill:var(--soft);display:block}.links{display:flex;align-items:center;gap:22px;font-weight:600}
.links a{color:var(--soft);text-decoration:none;font-size:15px}.links a:hover{color:var(--fg)}.links span{width:1.5px;height:12px;background:var(--soft)}
main{flex:1;padding:clamp(28px,7vw,90px) clamp(16px,4vw,48px);background-image:radial-gradient(var(--dot) 1.2px,transparent 1.2px);background-size:24px 24px}
h1{font-size:clamp(28px,5vw,40px);letter-spacing:-.04em;line-height:1.05;margin:0 0 10px}
.soft{color:var(--soft)}.faint{color:var(--faint);font-size:13px}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;border:0;border-radius:999px;padding:15px 28px;font:600 17px var(--font);letter-spacing:-.02em;background:#5b5b5f;color:#fff;cursor:pointer;text-decoration:none}
.btn:hover{background:#6a6a6e}.btn.light{background:#fff;color:#000}.btn.ghost{background:var(--chip)}.btn:disabled{opacity:.45;cursor:default}
@media (max-width:560px){.top{padding:16px}.left{gap:12px}.sep{height:24px}.links{gap:12px}.links a{font-size:13px}.btn{padding:14px 22px;font-size:16px}}
`;

export function pageShell(title: string, body: string, style: string, script: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex"><title>${title}</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400..800&display=swap">
<style>${BaseStyle}${style}</style></head><body>${header()}<main>${body}</main><script>${script}</script></body></html>`;
}

const FormStyle = `
.wrap{max-width:980px;margin:0 auto;display:grid;gap:28px}@media (min-width:900px){.wrap{grid-template-columns:minmax(0,1fr) 320px;align-items:start}}
.card{background:rgba(27,27,29,.92);border:1px solid var(--line);border-radius:26px;padding:clamp(20px,4vw,32px);backdrop-filter:blur(6px)}
.steps{display:flex;gap:6px;margin:0 0 22px}.steps i{flex:1;height:4px;border-radius:4px;background:var(--line)}.steps i.on{background:#fff}
.q{font-size:clamp(22px,3.6vw,28px);font-weight:700;letter-spacing:-.03em;margin:0 0 8px}
input[type=text],input[type=url],textarea{width:100%;background:#2a2a2d;border:1px solid transparent;border-radius:18px;color:#fff;font:16px var(--font);padding:15px 18px;outline:none}
input:focus,textarea:focus{border-color:#7a7a80}textarea{min-height:180px;resize:vertical;line-height:1.45}
.count{text-align:right;margin-top:6px}.row{display:flex;flex-wrap:wrap;gap:10px;margin-top:18px}.row.end{justify-content:space-between}
.note{margin-top:14px;padding:14px 16px;border-radius:16px;background:#232327;color:var(--soft);font-size:14px;line-height:1.45}.note b{color:#fff}
.warn{border:1px solid rgba(255,179,64,.35);color:#ffd9a0}.bad{color:var(--red);font-size:14px;margin-top:12px;min-height:1em}
.choice{display:block;width:100%;text-align:left;margin-top:10px;padding:16px 18px;border-radius:18px;background:#232327;border:1.5px solid transparent;color:#fff;font:600 16px var(--font);cursor:pointer}
.choice small{display:block;font-weight:400;color:var(--soft);margin-top:3px}.choice.on{border-color:#fff;background:#2c2c30}
.pics{display:grid;grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:12px;margin-top:14px}
.tile{position:relative;border-radius:18px;overflow:hidden;background:#232327;aspect-ratio:9/16}.tile img{width:100%;height:100%;object-fit:cover;display:block}
.tile.wide{aspect-ratio:16/9;grid-column:1/-1}.tile.icon{aspect-ratio:1;max-width:120px}
.tile .x{position:absolute;top:6px;right:6px;width:30px;height:30px;border-radius:50%;border:0;background:rgba(0,0,0,.65);color:#fff;font-size:16px;cursor:pointer}
.tile .mv{position:absolute;bottom:6px;left:6px;right:6px;display:flex;justify-content:space-between}.tile .mv button{border:0;border-radius:10px;background:rgba(0,0,0,.6);color:#fff;padding:4px 9px;cursor:pointer}
.empty{display:grid;place-items:center;color:var(--faint);font-size:13px;text-align:center;padding:10px}
.side .store{border-radius:24px;overflow:hidden;background:#1d1d20;border:1px solid var(--line)}
.side .ban{aspect-ratio:16/10;background:#2a2a2d center/cover}.side .meta{display:flex;gap:12px;align-items:center;padding:14px}
.side .ico{width:46px;height:46px;border-radius:13px;background:#3a3a3e center/cover;flex:none}.side .nm{font-weight:700;letter-spacing:-.02em}
.side .tag{display:inline-block;margin:0 14px 14px;padding:5px 10px;border-radius:999px;background:#2b2b2f;color:var(--soft);font-size:11px;font-weight:700;letter-spacing:.04em}
.who{display:flex;align-items:center;gap:10px;margin-top:14px}.who img{width:28px;height:28px;border-radius:50%}
.center{max-width:560px;margin:0 auto;text-align:center}.center .row{justify-content:center}
@media (max-width:899px){.side{order:-1}.side .store{display:grid;grid-template-columns:96px 1fr}.side .ban{aspect-ratio:auto;min-height:96px}.side .tag{grid-column:2;margin:0 14px 12px;justify-self:start}}
`;

// the form's own code, no libraries: it reads the post's facts, walks the questions, shrinks pictures before sending them, and sends the answers
const FormScript = String.raw`
const ID = document.body.dataset.id, API = "/modulesubmissions/api/" + ID, main = document.querySelector("main");
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter(k => k != null)); return n; };
let facts, answers, step = 0, steps = [];
const AI_PUBLISH = [["none", "No", "Everything in it was made by people"], ["contains", "Yes, some of it", "It has AI-generated pictures, sounds or other assets"], ["full", "Yes, it's fully AI generated", "Most or all of it was made with AI"]];
const AI_UPDATE = [["none", "No new AI assets", "Nothing in this update was made with AI"], ["contains", "Yes, it adds some", "This update adds AI-generated assets"], ["full", "It's now fully AI generated", "Most or all of it is made with AI now"]];

async function start() {
  const ticket = location.hash.match(/ticket=([0-9a-f]{48})/);
  if (ticket) {
    history.replaceState(null, "", location.pathname);
    await fetch("/modulesubmissions/api/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ticket: ticket[1] }) });
  }
  const res = await fetch(API, { credentials: "same-origin" });
  const body = await res.json().catch(() => ({}));
  if (res.status === 401) return message("Sign in to continue", "This form is only for the person who ran the command in Discord.", el("a", { className: "btn light", href: body.signIn, textContent: "Sign in with Discord" }));
  if (res.status === 403) return message("This form isn't yours", "You're signed in as " + (body.name || "someone else") + ". Only the person who ran the command can fill it in.");
  if (res.status === 404) return message("This form ran out", "Forms work for 24 hours. Run the command again in your module's post to get a new one.");
  if (!res.ok) return message("Something went wrong", "Try again in a minute.");
  facts = body;
  answers = { name: facts.name, description: facts.description || "", version: facts.version || "", note: "", icon: facts.icon?.id ?? null, banner: facts.banner?.id ?? facts.postPicture?.id ?? null, previews: facts.previews.map(p => p.id), ai: facts.kind === "update" ? "none" : facts.kind === "publish" ? null : facts.ai };
  facts.pictures = new Map([facts.icon, facts.banner, facts.postPicture, ...facts.previews, ...facts.uploads].filter(Boolean).map(p => [p.id, p.url]));
  steps = { publish: [nameStep, descriptionStep, versionStep, picturesStep, previewsStep, aiStep, reviewStep], update: [noteStep, previewsStep, aiStep, reviewStep], edit: [descriptionStep, picturesStep, previewsStep, aiStep, reviewStep] }[facts.kind];
  render();
}

function message(title, text, ...extra) {
  main.replaceChildren(el("div", { className: "center" }, el("h1", { textContent: title }), el("p", { className: "soft", textContent: text }), el("div", { className: "row" }, ...extra)));
}

function render() {
  const card = el("section", { className: "card" });
  const bar = el("div", { className: "steps" }, ...steps.map((_, i) => el("i", { className: i <= step ? "on" : "" })));
  const error = el("div", { className: "bad", role: "alert" });
  const body = steps[step](error);
  const last = step === steps.length - 1;
  const back = el("button", { className: "btn ghost", type: "button", textContent: "Back", disabled: step === 0, onclick: () => { step--; render(); } });
  const next = el("button", { className: "btn light", type: "button", textContent: last ? { publish: "Publish", update: "Send update", edit: "Save changes" }[facts.kind] : "Next" });
  next.onclick = async () => {
    const problem = body.check?.();
    if (problem) { error.textContent = problem; return; }
    if (!last) { step++; render(); return; }
    next.disabled = true; next.textContent = "Sending...";
    const res = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sendable()) });
    const done = await res.json().catch(() => ({}));
    if (!res.ok) { error.textContent = done.message || "Couldn't send it. Try again in a minute."; next.disabled = false; next.textContent = "Try again"; return; }
    message(done.done, (done.notes || []).join(" ") || "It's in the store now. Mochy picks it up within a few minutes.", el("a", { className: "btn light", href: done.postUrl, textContent: "Open the post" }));
  };
  card.append(bar, body, error, el("div", { className: "row end" }, back, next));
  main.replaceChildren(el("div", { className: "wrap" }, card, preview()));
}

function sendable() {
  const out = { previews: answers.previews, ai: answers.ai, icon: answers.icon, banner: answers.banner };
  if (facts.kind === "publish") out.name = answers.name;
  if (facts.kind !== "update") out.description = answers.description;
  if (!facts.versionFixed) out.version = answers.version;
  if (facts.kind === "update") out.note = answers.note;
  return out;
}

function question(title, hint, ...content) {
  return el("div", {}, el("p", { className: "q", textContent: title }), hint ? el("p", { className: "soft", textContent: hint }) : null, ...content);
}

function nameStep() {
  const input = el("input", { type: "text", value: answers.name, maxLength: 90, oninput: () => { answers.name = input.value; refreshPreview(); } });
  const q = question("What's it called?", "This is its name in the store. Saving it renames your Discord post too.", input);
  q.check = () => (answers.name.trim() ? null : "Give it a name.");
  return q;
}

function descriptionStep() {
  const max = facts.maxDescription, count = el("div", { className: "count faint" });
  const area = el("textarea", { value: answers.description, maxLength: max, oninput: () => { answers.description = area.value; count.textContent = area.value.length + " / " + max; } });
  count.textContent = area.value.length + " / " + max;
  return question("Describe it", "What it does and what it looks like. Line breaks and Discord formatting carry over to the store.", area, count);
}

function versionStep() {
  if (facts.versionFixed) {
    return question("Version " + (facts.version || "not set"), null, el("div", { className: "note", innerHTML: "The version comes from your module's <b>manifest.json</b>. To change it, edit <b>\"version\"</b> there, post the new file in your post and run <b>/update</b> on it." }));
  }
  const input = el("input", { type: "text", value: answers.version, maxLength: 40, placeholder: "1.0.0", oninput: () => { answers.version = input.value; } });
  return question("Which version is it?", null, input, el("div", { className: "note", textContent: "To change it later, run /edit in your post and type the new one here." }));
}

function noteStep() {
  const area = el("textarea", { value: answers.note, maxLength: 1000, placeholder: "Fixed the glass on older phones...", oninput: () => { answers.note = area.value; } });
  const from = facts.oldVersion ? facts.oldVersion + " → " + (facts.version || "new") : (facts.version || "New version");
  return question("What changed?", from + ". This shows on the update card in Discord, and you can leave it empty.", area);
}

function picturesStep() {
  const box = el("div");
  const draw = () => box.replaceChildren(
    el("p", { className: "soft", textContent: "Icon" }), picker("icon", "icon", 512),
    el("p", { className: "soft", textContent: "Banner, shown big at the top of its store page" }), picker("banner", "wide", 1600, facts.postPicture),
  );
  draw();
  return question("Icon and banner", "Upload a picture or paste a link to one, a Discord image link works too.", box);

  function picker(key, shape, side, fromPost) {
    const tile = el("div", { className: "tile " + shape });
    const url = facts.pictures.get(answers[key]);
    if (url) tile.append(el("img", { src: url, alt: "" }), el("button", { className: "x", type: "button", textContent: "×", ariaLabel: "Remove", onclick: () => { answers[key] = null; draw(); refreshPreview(); } }));
    else tile.append(el("div", { className: "empty", textContent: "None yet" }));
    const status = el("div", { className: "bad" });
    const file = el("input", { type: "file", accept: "image/*", hidden: true, onchange: async () => { if (!file.files[0]) return; status.textContent = "Uploading..."; const got = await sendPicture(file.files[0], side, status); if (got) { answers[key] = got.id; draw(); refreshPreview(); } } });
    const link = el("input", { type: "url", placeholder: "https://...", style: "flex:1;min-width:180px" });
    const add = el("button", { className: "btn ghost", type: "button", textContent: "Use link", onclick: async () => { status.textContent = "Getting it..."; const got = await linkPicture(link.value, status); if (got) { answers[key] = got.id; draw(); refreshPreview(); } } });
    const buttons = el("div", { className: "row" }, el("button", { className: "btn ghost", type: "button", textContent: "Upload", onclick: () => file.click() }), link, add, file);
    if (fromPost && answers[key] !== fromPost.id) buttons.prepend(el("button", { className: "btn ghost", type: "button", textContent: "Use the one in my post", onclick: () => { answers[key] = fromPost.id; draw(); refreshPreview(); } }));
    return el("div", { style: "margin-bottom:22px" }, tile, buttons, status);
  }
}

function previewsStep() {
  const box = el("div"), status = el("div", { className: "bad" });
  const file = el("input", { type: "file", accept: "image/*", multiple: true, hidden: true });
  file.onchange = async () => {
    for (const f of [...file.files]) {
      if (answers.previews.length >= facts.maxPreviews) break;
      status.textContent = "Uploading...";
      const got = await sendPicture(f, 1600, status);
      if (got) answers.previews.push(got.id);
      draw();
    }
    status.textContent = "";
  };
  const draw = () => box.replaceChildren(
    el("div", { className: "pics" }, ...answers.previews.map((id, i) => el("div", { className: "tile" },
      el("img", { src: facts.pictures.get(id), alt: "Preview " + (i + 1) }),
      el("button", { className: "x", type: "button", textContent: "×", ariaLabel: "Remove", onclick: () => { answers.previews.splice(i, 1); draw(); } }),
      el("div", { className: "mv" }, el("button", { type: "button", textContent: "←", disabled: i === 0, onclick: () => { move(i, -1); } }), el("button", { type: "button", textContent: "→", disabled: i === answers.previews.length - 1, onclick: () => { move(i, 1); } })),
    ))),
    el("div", { className: "row" }, el("button", { className: "btn ghost", type: "button", textContent: "Add previews", disabled: answers.previews.length >= facts.maxPreviews, onclick: () => file.click() }), file),
    el("p", { className: "faint", textContent: answers.previews.length + " of " + facts.maxPreviews + ". Screenshots of it in Mochy, people swipe through them on its store page." }),
  );
  const move = (i, by) => { const [p] = answers.previews.splice(i, 1); answers.previews.splice(i + by, 0, p); draw(); };
  draw();
  const q = question(facts.previewsRequired ? "Add at least one preview" : "Previews", facts.previewsRequired ? "Looks and player themes need at least one, so people can see it before adding it." : "Optional, but they help people pick it.", box, status);
  q.check = () => (facts.previewsRequired && answers.previews.length === 0 ? "Add at least one preview." : null);
  return q;
}

function aiStep() {
  const options = facts.kind === "update" ? AI_UPDATE : AI_PUBLISH;
  const list = el("div");
  const draw = () => list.replaceChildren(...options.map(([value, title, hint]) => el("button", { type: "button", className: "choice" + (answers.ai === value ? " on" : ""), onclick: () => { answers.ai = value; draw(); refreshPreview(); } }, title, el("small", { textContent: hint }))));
  draw();
  const title = facts.kind === "update" ? "Does this update add AI-generated assets?" : "Does this module contain AI-generated assets?";
  const q = question(title, null, list, el("div", { className: "note warn", innerHTML: "<b>Answer honestly.</b> The store shows this next to its tags. A wrong answer can get you banned from publishing." }));
  q.check = () => (answers.ai ? null : "Pick an answer.");
  return q;
}

function reviewStep() {
  const lines = [];
  if (facts.kind === "publish") lines.push(["Name", answers.name]);
  if (facts.kind !== "update") lines.push(["Description", answers.description ? answers.description.slice(0, 140) + (answers.description.length > 140 ? "..." : "") : "Empty"]);
  lines.push(["Previews", String(answers.previews.length)]);
  lines.push(["AI", { none: "None", contains: "Contains AI assets", full: "Fully AI generated" }[answers.ai] || "None"]);
  return question("All good?", "Check it over, then send it.", ...lines.map(([k, v]) => el("div", { className: "note" }, el("b", { textContent: k + ": " }), v)));
}

// pictures are made smaller here, so the store stays light and nothing heavy is sent
async function shrink(file, side) {
  if (file.type === "image/gif" && file.size <= 2097152) return file;
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
  const canvas = Object.assign(document.createElement("canvas"), { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  for (const quality of [0.82, 0.7, 0.55]) {
    const blob = await new Promise(r => canvas.toBlob(r, "image/webp", quality));
    if (blob && blob.size <= 2097152) return blob;
  }
  return null;
}

async function sendPicture(file, side, status) {
  const small = await shrink(file, side).catch(() => null);
  if (!small) { status.textContent = "That picture is too big, even made smaller."; return null; }
  const res = await fetch(API + "/picture", { method: "PUT", headers: { "Content-Type": small.type || "image/webp" }, body: small });
  return took(res, status);
}

async function linkPicture(url, status) {
  if (!/^https:\/\//.test(url.trim())) { status.textContent = "Paste a link that starts with https://"; return null; }
  const res = await fetch(API + "/picture-link", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: url.trim() }) });
  return took(res, status);
}

async function took(res, status) {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) { status.textContent = { too_big: "That picture is too big.", not_a_picture: "That isn't a picture.", unreachable: "I couldn't open that link.", too_many: "That's a lot of pictures, send the form first." }[body.error] || "Couldn't add it. Try again."; return null; }
  status.textContent = "";
  facts.pictures.set(body.id, body.url);
  return body;
}

// a small store card beside the form, so they see what people will see
let side;
function preview() {
  side = el("aside", { className: "side" });
  refreshPreview();
  return side;
}
function refreshPreview() {
  if (!side) return;
  const ban = facts.pictures.get(answers.banner), ico = facts.pictures.get(answers.icon);
  const tag = { contains: "CONTAINS AI GENERATED ASSETS", full: "FULLY AI GENERATED" }[answers.ai];
  side.replaceChildren(el("div", { className: "store" },
    el("div", { className: "ban", style: ban ? "background-image:url(" + JSON.stringify(ban) + ")" : "" }),
    el("div", { className: "meta" }, el("div", { className: "ico", style: ico ? "background-image:url(" + JSON.stringify(ico) + ")" : "" }), el("div", {}, el("div", { className: "nm", textContent: answers.name || facts.name }), el("div", { className: "faint", textContent: facts.version || "" }))),
    tag ? el("span", { className: "tag", textContent: tag }) : null,
  ), el("div", { className: "who" }, facts.who.avatar ? el("img", { src: facts.who.avatar, alt: "" }) : null, el("span", { className: "faint", textContent: "Signed in as " + facts.who.name })));
}

start();
`;

export function submissionPage(id: string, _env: Env): string {
  const body = `<p class="soft" style="text-align:center">Loading...</p>`;
  return pageShell("Mochy module form", body, FormStyle, FormScript).replace("<body>", `<body data-id="${id}">`);
}

const TokenStyle = `
.center{max-width:720px;margin:0 auto;text-align:center}
.pair{display:flex;gap:14px;align-items:flex-start;justify-content:center;margin-top:34px;flex-wrap:wrap}
.field{flex:1;min-width:240px;max-width:460px;text-align:left}
.token{display:flex;align-items:center;gap:8px;background:#2f2f32;border-radius:999px;padding:6px 6px 6px 22px;min-height:56px}
.token code{flex:1;font:700 20px ui-monospace,"SF Mono",Menlo,monospace;letter-spacing:.12em;color:#fff;word-break:break-all;text-align:left}
.token button{border:0;border-radius:999px;background:#4a4a4e;color:#fff;font:600 14px var(--font);padding:10px 16px;cursor:pointer}
.field p{margin:10px 0 0 6px}
@media (max-width:560px){.pair{flex-direction:column;align-items:stretch}.pair .btn{width:100%}.field{max-width:none}}
`;

// the page after discord's sign-in: it tries the app straight away, and keeps a token to paste in mochy in case the phone doesn't open it
export function tokenPage(appLink: string, token: string | null, where: string, expiresAt: number): string {
  const safeLink = appLink.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  const body = token
    ? `<div class="center"><h1>Copy Token here if unsuccessful</h1><p class="soft">Mochy should open by itself. If it doesn't, continue below, or paste the token in the app.</p>
<div class="pair"><a class="btn" href="${safeLink}">Continue to mochy</a><div class="field"><div class="token"><code id="token">${token}</code><button type="button" id="copy">Copy</button></div>
<p class="faint">Paste it in Mochy: ${where}. This token expires in <span id="left">10 minutes</span>.</p></div></div></div>`
    : `<div class="center"><h1>Back to Mochy</h1><p class="soft">The sign-in didn't finish. Go back to the app and try again.</p><div class="pair"><a class="btn" href="${safeLink}">Continue to mochy</a></div></div>`;
  const script = `
const link = ${JSON.stringify(appLink)}, ends = ${expiresAt};
try { location.replace(link); } catch (e) {}
const copy = document.getElementById("copy"), token = document.getElementById("token"), left = document.getElementById("left");
if (copy) copy.onclick = async () => { try { await navigator.clipboard.writeText(token.textContent.trim()); copy.textContent = "Copied"; } catch (e) { getSelection().selectAllChildren(token); } };
const tick = () => { if (!left) return; const s = Math.max(0, Math.round((ends - Date.now()) / 1000)); left.textContent = s > 0 ? Math.floor(s / 60) + "m " + String(s % 60).padStart(2, "0") + "s" : "no time, it ran out"; if (s > 0) setTimeout(tick, 1000); };
tick();`;
  return pageShell("Back to Mochy", body, TokenStyle, script);
}

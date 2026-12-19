// turns a forum post into a module card: its kind from the post's tags (or a [LOOKS] style prefix), a clean title, and what the zip says

export type Kind = "look" | "player" | "source" | "other";

// tags win, then a bracketed prefix in the title, then what the module's own manifest brings
export function kindOf(tagNames: string[], title: string, manifest: Record<string, unknown>): Kind {
  const words = [...tagNames, ...(title.match(/\[[^\]]+\]/g) ?? [])].join(" ").toLowerCase();
  if (/player/.test(words)) return "player";
  if (/look|theme|skin|glass|font/.test(words)) return "look";
  if (/source|audio|lyric|metadata|provider/.test(words)) return "source";
  if (manifest.player) return "player";
  if (manifest.glass || manifest.look || manifest.font || manifest.pages) return "look";
  if (manifest.base || manifest.search || manifest.stream || manifest.lyrics) return "source";
  return "other";
}

// "[LOOKS] Liquid Glass" and "[PLAYERTHEME]  Liquid Glass" both read "Liquid Glass"
export function cleanTitle(title: string): string {
  return title.replace(/^(\s*\[[^\]]*\]\s*)+/, "").trim() || title.trim();
}

// a post's id from its link or bare id, or the post the command ran in when it's left empty
export function postIdFrom(input: string, here: string | undefined): string | null {
  if (!input) return here ?? null;
  return input.match(/discord(?:app)?\.com\/channels\/\d+\/(\d+)/)?.[1] ?? (/^\d+$/.test(input) ? input : null);
}

export function isPaid(tagNames: string[], forumPaid: boolean): boolean {
  return forumPaid || tagNames.some((name) => /paid|premium/i.test(name));
}

// the forum's two ai tags, "Fully AI Generated" and "Contains AI Assets"; fully generated wins when both are on
export type AiUse = "none" | "contains" | "full";

export function aiOf(tagNames: string[]): AiUse {
  if (tagNames.some(isFullyAiTag)) return "full";
  if (tagNames.some(isContainsAiTag)) return "contains";
  return "none";
}

// the higher of two answers, so neither the tags nor the form can quietly lower what the other one says
export function moreAi(a: AiUse | undefined, b: AiUse | undefined): AiUse {
  const rank = { none: 0, contains: 1, full: 2 } as const;
  return rank[a ?? "none"] >= rank[b ?? "none"] ? (a ?? "none") : (b ?? "none");
}

// looks and player themes are judged by how they look, so they need at least one preview to be published
export function needsPreviews(tagNames: string[]): boolean {
  return tagNames.some((name) => /^looks?$|player\s*theme/i.test(name.trim()));
}

// they say how a module was made, not what it is, so they stay out of the store's category chips
export function isAiTag(name: string): boolean {
  return isFullyAiTag(name) || isContainsAiTag(name);
}

function isFullyAiTag(name: string): boolean {
  return /fully\s*ai/i.test(name);
}

function isContainsAiTag(name: string): boolean {
  return /contains\s*ai/i.test(name);
}

// the first line or two of the post, for when the manifest has no description of its own
export function summary(content: string, max = 240): string {
  const text = content.replace(/```[\s\S]*?```/g, "").replace(/\s+/g, " ").trim();
  return text.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text;
}

export function text(value: unknown, max = 200): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
}

// reads a manifest's flairs whether written as a list or one comma line, three at most
export function manifestFlairs(value: unknown): string[] {
  const raw = Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : typeof value === "string"
      ? value.split(",")
      : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const clean = item.trim();
    if (!clean || clean.length > 24) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 3) break;
  }
  return out;
}

// reads a manifest's subcategory as written, one word or the first of a list; subcategoryOf checks it against the rows the app knows
export function manifestSubcategory(value: unknown): string | null {
  const first = Array.isArray(value) ? value.find((item): item is string => typeof item === "string") : value;
  return typeof first === "string" ? text(first.split(",")[0], 40) : null;
}

// the rows inside each hub tile, in the app's own words, and the words makers and flairs use for them
const SubcategoryRows: Record<string, Array<[string, RegExp]>> = {
  looks: [
    ["theme", /\b(?:themes?|whole[\s_-]?app|app[\s_-]?theme)\b/i],
    ["player", /\b(?:players?|now[\s_-]?playing)\b/i],
    ["bar", /\b(?:nav[\s_-]?bar|navbar|navigation|bar|glass)\b/i],
    ["font", /\b(?:fonts?|typeface)\b/i],
  ],
  sources: [
    ["lyrics", /\blyrics?\b/i],
    ["info", /\b(?:song[\s_-]?info|info|metadata|covers?|canvas)\b/i],
    ["catalog", /\b(?:catalog|search|home)\b/i],
    ["stream", /\b(?:stream(?:ing)?|audio|songs?|hi[\s-]?res|lossless|flac)\b/i],
  ],
  audio_fx: [
    ["eq", /\b(?:eq|equali[sz]er)\b/i],
    ["spatial", /\b(?:spatial|surround|atmos|3d)\b/i],
    ["dsp", /\b(?:dsp|liveprog|scripts?)\b/i],
    ["effects", /\b(?:effects?|fx|reverb)\b/i],
  ],
};

// lyrics and song info sit under the sources tile in the app, so their rows are named for that tile
function hubOf(category: string | null): string | null {
  return category === "lyrics" || category === "info" || category === "tools" ? "sources" : category;
}

/** the row inside a module's tile: what its manifest says if the app knows that row, else its discord flairs, else what its manifest brings */
export function subcategoryOf(category: string | null, tagNames: string[], manifest: Record<string, unknown>, explicit?: string | null): string | null {
  if (category === "lyrics") return "lyrics";
  if (category === "info") return "info";
  const rows = SubcategoryRows[hubOf(category) ?? ""];
  if (!rows) return null;
  const said = explicit?.trim();
  if (said) {
    const exact = rows.find(([row, pattern]) => row === said.toLowerCase() || pattern.test(said));
    if (exact) return exact[0];
  }
  const flairs = tagNames.join(" ");
  const fromFlairs = rows.find(([, pattern]) => pattern.test(flairs));
  if (fromFlairs) return fromFlairs[0];
  if (category === "looks") {
    if (manifest.player) return "player";
    if (manifest.glass) return "bar";
    if (manifest.font && !manifest.look && !manifest.pages) return "font";
    return "theme";
  }
  if (category === "sources") {
    if (manifest.stream) return "stream";
    if (manifest.search || manifest.base) return "catalog";
    if (manifest.lyrics) return "lyrics";
  }
  if (category === "audio_fx") return "effects";
  return null;
}

// normalises a category from the manifest, discord tags, title prefix or manifest hints
export function categoryOf(tagNames: string[], title: string, manifest: Record<string, unknown>, explicit?: string | null): string | null {
  const raw = (explicit ?? text(manifest.category, 40))?.toLowerCase().replace(/[\s-]+/g, "_");
  if (raw) {
    if (/^(?:looks?|themes?|skins?|players?)$/.test(raw)) return "looks";
    if (/^(?:sources?|audio|stream|catalog)$/.test(raw)) return "sources";
    if (/^(?:packs?|modulepack)$/.test(raw)) return "packs";
    if (/^(?:integrations?|accounts?|services?)$/.test(raw)) return "integrations";
    if (/^(?:audio_?fx|fx|effects|dsp)$/.test(raw)) return "audio_fx";
    if (/^(?:mini_?games?|games?)$/.test(raw)) return "minigames";
    if (/^lyrics?$/.test(raw)) return "lyrics";
    if (/^(?:info|metadata|covers|canvas)$/.test(raw)) return "info";
    if (/^(?:tools?|other)$/.test(raw)) return "tools";
  }
  const words = [...tagNames, ...(title.match(/\[[^\]]+\]/g) ?? [])].join(" ").toLowerCase();
  if (/mini[\s-]?game|game/.test(words)) return "minigames";
  if (/audio[\s-]?fx|\bdsp\b|effect|equalizer|\beq\b/.test(words)) return "audio_fx";
  if (/integration|sync/.test(words)) return "integrations";
  if (/pack/.test(words)) return "packs";
  if (/lyric/.test(words)) return "lyrics";
  if (/player|look|theme|skin|glass|font/.test(words)) return "looks";
  if (/source|audio|metadata|provider|hi[\s-]?res|lossless/.test(words)) return "sources";
  if (manifest.audio) return "audio_fx";
  if (manifest.player || manifest.glass || manifest.look || manifest.font || manifest.pages) return "looks";
  if (manifest.base || manifest.search || manifest.stream) return "sources";
  if (manifest.lyrics) return "lyrics";
  return null;
}

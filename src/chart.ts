// the store's curated charts: five spots of "top picks" plus mod-managed collections (must have, hi-res, minigames) that also sync with existing discord forum flairs

import type { Env } from "./env.ts";
import { getJson, putJson } from "./store.ts";

export const ChartSize = 5;

export const CollectionKeys = ["must_have", "hi_res", "minigame"] as const;
export type CollectionKey = (typeof CollectionKeys)[number];

export const CollectionLabels: Record<CollectionKey, string> = {
  must_have: "Must have",
  hi_res: "Hi-Res",
  minigame: "Minigames",
};

// explicit mod overrides per collection: added puts any module in, removed hides one even if its discord flair matches
export interface CollectionOverrides {
  added: string[];
  removed: string[];
}

export type CollectionsStore = Record<CollectionKey, CollectionOverrides>;

export interface CollectionCandidate {
  id: string;
  tags: string[];
  flairs?: string[];
  category?: string | null;
  kind?: string;
}

export interface ResolvedEntry {
  id: string;
  source: "mod" | "flair";
}

// post ids by spot, null where a spot is empty
export async function loadChart(env: Env): Promise<Array<string | null>> {
  const saved = await getJson<Array<string | null>>(env, "chart");
  return Array.from({ length: ChartSize }, (_, i) => saved?.[i] ?? null);
}

export async function saveChart(env: Env, chart: Array<string | null>): Promise<void> {
  await putJson(env, "chart", chart);
}

export async function loadCollections(env: Env): Promise<CollectionsStore> {
  const saved = await getJson<Partial<Record<CollectionKey, Partial<CollectionOverrides>>>>(env, "collections");
  return {
    must_have: normalizeOverrides(saved?.must_have),
    hi_res: normalizeOverrides(saved?.hi_res),
    minigame: normalizeOverrides(saved?.minigame),
  };
}

export async function saveCollections(env: Env, collections: CollectionsStore): Promise<void> {
  await putJson(env, "collections", collections);
}

/** clears an unpublished post out of top picks and every curated collection */
export async function removeFromAllCharts(env: Env, postId: string): Promise<void> {
  const chart = await loadChart(env);
  if (chart.includes(postId)) {
    await saveChart(env, chart.map((id) => (id === postId ? null : id)));
  }
  const collections = await loadCollections(env);
  let changed = false;
  for (const key of CollectionKeys) {
    const before = collections[key];
    const added = before.added.filter((id) => id !== postId);
    const removed = before.removed.filter((id) => id !== postId);
    if (added.length !== before.added.length || removed.length !== before.removed.length) {
      collections[key] = { added, removed };
      changed = true;
    }
  }
  if (changed) await saveCollections(env, collections);
}

const CollectionPatterns: Record<CollectionKey, RegExp> = {
  must_have: /\b(?:must[\s-]?have|musthave|essential|essentials|recommended|staff[\s-]?pick)\b/i,
  hi_res: /\b(?:hi[\s-]?res|hires|high[\s-]?res|lossless|flac|24[\s-]?bit|24bit)\b/i,
  minigame: /\b(?:mini[\s-]?games?|games?)\b/i,
};

/** true when a module's existing discord forum flairs or manifest tags naturally place it in this collection */
export function matchesDiscordFlairs(key: CollectionKey, module: CollectionCandidate): boolean {
  const pattern = CollectionPatterns[key];
  const labels = [...module.tags, ...(module.flairs ?? [])];
  if (labels.some((tag) => pattern.test(tag))) return true;
  if (key === "minigame" && module.category === "minigames") return true;
  return false;
}

/** combines mod additions, mod removals and existing discord flairs in display order (mod picks first, then flair matches) */
export function resolveCollectionEntries(
  key: CollectionKey,
  modules: CollectionCandidate[],
  overrides: CollectionsStore,
): ResolvedEntry[] {
  const { added, removed } = overrides[key];
  const hidden = new Set(removed);
  const available = new Set(modules.map((m) => m.id));
  const seen = new Set<string>();
  const out: ResolvedEntry[] = [];
  for (const id of added) {
    if (!available.has(id) || hidden.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, source: "mod" });
  }
  for (const module of modules) {
    if (seen.has(module.id) || hidden.has(module.id)) continue;
    if (matchesDiscordFlairs(key, module)) {
      seen.add(module.id);
      out.push({ id: module.id, source: "flair" });
    }
  }
  return out;
}

/** returns the post ids for every curated collection, filtered to the modules visible to the current person */
export function resolveCollections(
  modules: CollectionCandidate[],
  overrides: CollectionsStore,
): Record<CollectionKey, string[]> {
  return {
    must_have: resolveCollectionEntries("must_have", modules, overrides).map((e) => e.id),
    hi_res: resolveCollectionEntries("hi_res", modules, overrides).map((e) => e.id),
    minigame: resolveCollectionEntries("minigame", modules, overrides).map((e) => e.id),
  };
}

function normalizeOverrides(raw?: Partial<CollectionOverrides>): CollectionOverrides {
  const clean = (list?: string[]) => [...new Set((list ?? []).map((id) => String(id).trim()).filter((id) => /^\d+$/.test(id)))];
  return { added: clean(raw?.added), removed: clean(raw?.removed) };
}

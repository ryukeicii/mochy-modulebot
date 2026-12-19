// the card a publish or an update leaves in the post: the module's banner, what it is, and how to change it later

import type { Env } from "./env.ts";
import type { FeedModule } from "./feed.ts";
import type { Install, Listing, Picture } from "./listing.ts";

const PublishedColor = 0x57f287;
const UpdatedColor = 0x5865f2;
// enough to know what it is; the whole thing is on the store page
const MaxExcerpt = 350;

interface Field {
  name: string;
  value: string;
  inline?: boolean;
}

export interface Announcement {
  author: { name: string };
  title: string;
  description: string;
  color: number;
  fields?: Field[];
  thumbnail?: { url: string };
  image?: { url: string };
  footer: { text: string };
  timestamp: string;
}

// how to bring out a new version depends on how the store adds it, so each kind gets its own first line
const NewVersion: Record<Install, string> = {
  zip: "post the new .zip or .mochypck here and tap **Update**, or run `/update` on its message. The version comes from its manifest.json.",
  link: "Mochy adds it from its link, so update it there. Run `/publishlink` again to change the link.",
  web: "just update the page. Run `/publishweb` again to change the link.",
  pack: "run `/modulepack` again with the new files and links.",
};

export function publishedCard(env: Env, postId: string, name: string, module: FeedModule | null, listing: Listing, publisher: string): Announcement {
  const install = listing.install ?? "zip";
  const version = module?.version ?? null;
  const fields: Field[] = [
    { name: "Published by", value: `<@${publisher}>`, inline: true },
    ...(version ? [{ name: "Version", value: version, inline: true }] : []),
    { name: "Type", value: kindLabel(listing), inline: true },
    { name: "Changing it later", value: howToChange(install) },
  ];
  return {
    author: { name: "New in Mochy's module store" },
    title: `📦 ${name}${version ? ` ${version}` : ""}`,
    description: excerpt(listing.description || module?.description || ""),
    color: PublishedColor,
    fields,
    ...pictures(env, postId, module, listing, true),
    footer: { text: "/help shows every command" },
    timestamp: new Date().toISOString(),
  };
}

// a smaller card for a new version, with the old one next to it when it changed
export function updatedCard(env: Env, postId: string, name: string, module: FeedModule | null, listing: Listing, oldVersion: string | null, note = ""): Announcement {
  const version = module?.version ?? null;
  const moved = oldVersion && version && oldVersion !== version;
  // what the maker wrote on the form about this version comes first
  const words = [note.trim().slice(0, 1000), moved ? `Was ${oldVersion} before.` : ""].filter(Boolean).join("\n\n");
  return {
    author: { name: "Updated in Mochy's module store" },
    title: `⬆️ ${name}${version ? ` ${version}` : ""}`,
    description: words,
    color: UpdatedColor,
    ...pictures(env, postId, module, listing, false),
    footer: { text: "/help shows every command" },
    timestamp: new Date().toISOString(),
  };
}

function howToChange(install: Install): string {
  return [
    `**New version:** ${NewVersion[install]}`,
    "**Description, pictures and previews:** `/edit` sends you a form for them.",
    "**Name:** rename this post.",
    "**Take it down:** `/unpublish`.",
  ].join("\n");
}

function kindLabel(listing: Listing): string {
  if (listing.install === "link") return "Added by link";
  if (listing.install === "web") return "Web page";
  if (listing.install === "pack") return `Pack of ${listing.pack?.length ?? 0}`;
  return "Module file";
}

// cut at a word so it doesn't end mid-word, with a dot dot dot to show there's more
function excerpt(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= MaxExcerpt) return trimmed;
  const cut = trimmed.slice(0, MaxExcerpt);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : MaxExcerpt).trimEnd()}…`;
}

// the pictures come from the r2 cdn, so discord loading them never counts against the worker's daily requests
function pictures(env: Env, postId: string, module: FeedModule | null, listing: Listing, withBanner: boolean): { thumbnail?: { url: string }; image?: { url: string } } {
  const base = env.ASSETS && env.ASSETS_URL ? env.ASSETS_URL.replace(/\/+$/, "") : null;
  if (!base) return {};
  const picture = (p: Picture) => `${base}/pictures/${postId}/${p.id}`;
  const icon = listing.icon ? picture(listing.icon) : module?.hasIcon ? `${base}/icons/${postId}` : null;
  return {
    ...(icon ? { thumbnail: { url: icon } } : {}),
    ...(withBanner && listing.banner ? { image: { url: picture(listing.banner) } } : {}),
  };
}

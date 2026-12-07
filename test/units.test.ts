// the pieces that don't need discord: reading a module zip, the permission maths, turning a post into a card, and matching auto replies

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compileAutoReplies, findAutoReply, type AutoReply } from "../src/autoreply.ts";
import { isMochyPackBytes, packManifest, readMochyPackHead } from "../src/pack.ts";
import { canView } from "../src/permissions.ts";
import { cleanTitle, isPaid, kindOf } from "../src/posts.ts";
import { readModuleZip } from "../src/zip.ts";
import { buildMochyPack, SamplePng } from "./pack-fixture.ts";

test("reads a module zip's manifest and icon", async () => {
  const zip = await readModuleZip(new Uint8Array(readFileSync(new URL("./fixtures/look.zip", import.meta.url))));
  assert.ok(zip);
  assert.equal(zip.manifest.id, "liquid-glass");
  assert.equal(zip.icon?.type, "image/png");
  // a png starts with its signature
  assert.deepEqual([...zip.icon!.bytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
});

test("a zip with no manifest isn't a module", async () => {
  // an empty zip is just the 22 byte end record
  const empty = new Uint8Array(22);
  new DataView(empty.buffer).setUint32(0, 0x06054b50, true);
  assert.equal(await readModuleZip(empty), null);
});

test("reads a .mochypck binary pack's header, capabilities, and embedded icon", async () => {
  const bytes = buildMochyPack({
    packId: "com.mochyy.pack.spotify",
    name: "Spotify Pack",
    version: "2.1.0",
    author: "Mochy",
    description: "Spotify streaming & search",
    providerCapabilities: [(1n << 0n) | (1n << 2n) | (1n << 9n)],
    iconPath: "assets/icon.png",
    iconBytes: SamplePng,
  });
  assert.equal(isMochyPackBytes(bytes), true);
  const parsed = await readModuleZip(bytes);
  assert.ok(parsed);
  assert.equal(parsed.manifest.id, "com.mochyy.pack.spotify");
  assert.equal(parsed.manifest.name, "Spotify Pack");
  assert.equal(parsed.manifest.version, "2.1.0");
  assert.equal(parsed.manifest.author, "Mochy");
  assert.equal(parsed.manifest.stream, true);
  assert.equal(parsed.manifest.search, true);
  assert.equal(parsed.manifest.lyrics, true);
  assert.equal(kindOf([], "Spotify", { stream: true, search: true }), "source");
  assert.equal(parsed.icon?.type, "image/png");
  assert.deepEqual(parsed.icon?.bytes, SamplePng);
});

test("reads a v1 uncompressed .mochypck head from a range prefix and rejects corrupt packs", async () => {
  const themePack = buildMochyPack({
    packId: "com.mochyy.pack.look",
    name: "Glass Look Pack",
    version: "1.0.0",
    indexVersion: 1,
    compressIndex: false,
    capabilities: 1n << 16n,
    providerCapabilities: [],
    extraPayloadBytes: 200_000,
  });
  // a small prefix has the entire header+index and knows no payload icon download is needed
  const head = await readMochyPackHead(themePack.subarray(0, 2048));
  assert.ok(head && head !== "truncated");
  assert.equal(head.needsPayloadIcon, false);
  const manifest = packManifest(head.meta);
  assert.equal(manifest.id, "com.mochyy.pack.look");
  assert.equal(manifest.look, true);
  assert.equal(kindOf([], "Glass Look Pack", { look: true }), "look");

  // truncated prefix tells the downloader to fetch more bytes
  assert.equal(await readMochyPackHead(themePack.subarray(0, 40)), "truncated");
  assert.equal(await readMochyPackHead(themePack.subarray(0, 90)), "truncated");

  // flipping a byte inside the index fails sha-256 verification
  const tampered = new Uint8Array(themePack);
  tampered[82] ^= 0xff;
  assert.equal(await readModuleZip(tampered), null);

  // random non-zip non-pack garbage fails cleanly without throwing
  assert.equal(await readModuleZip(new Uint8Array([1, 2, 3, 4, 5, 6])), null);
});

const guild = {
  id: "g",
  ownerId: "owner",
  roles: [
    { id: "g", permissions: String(1 << 10) },
    { id: "buyer", permissions: "0" },
    { id: "admin", permissions: String(1 << 3) },
  ],
};
const paidForum = [
  { id: "g", type: 0, allow: "0", deny: String(1 << 10) },
  { id: "buyer", type: 0, allow: String(1 << 10), deny: "0" },
];

test("a forum hidden from everyone shows to the role it's opened to", () => {
  assert.equal(canView(guild, "someone", [], paidForum), false);
  assert.equal(canView(guild, "someone", ["buyer"], paidForum), true);
  assert.equal(canView(guild, "someone", ["admin"], paidForum), true);
  assert.equal(canView(guild, "owner", [], paidForum), true);
  assert.equal(canView(guild, "someone", [], []), true);
});

test("a member's own deny beats their role's allow", () => {
  const banned = [...paidForum, { id: "someone", type: 1, allow: "0", deny: String(1 << 10) }];
  assert.equal(canView(guild, "someone", ["buyer"], banned), false);
});

test("a post's kind comes from its tags, then its title, then its manifest", () => {
  assert.equal(kindOf(["Player theme"], "Anything", {}), "player");
  assert.equal(kindOf(["Looks"], "Anything", {}), "look");
  assert.equal(kindOf([], "[PLAYERTHEME] Neon", {}), "player");
  assert.equal(kindOf([], "[LOOKS] Neon", {}), "look");
  assert.equal(kindOf([], "Neon", { glass: true }), "look");
  assert.equal(kindOf([], "Neon", { base: true }), "source");
  assert.equal(kindOf([], "Neon", {}), "other");
});

test("titles lose their bracketed prefixes and paid follows the forum or a tag", () => {
  assert.equal(cleanTitle("[LOOKS] Liquid Glass"), "Liquid Glass");
  assert.equal(cleanTitle("[LOOKS][PLAYERTHEME]  Liquid Glass "), "Liquid Glass");
  assert.equal(cleanTitle("[LOOKS]"), "[LOOKS]");
  assert.equal(isPaid([], true), true);
  assert.equal(isPaid(["Paid"], false), true);
  assert.equal(isPaid(["Looks"], false), false);
});

test("auto replies match whole words, exact ones only the whole message, longest trigger first", () => {
  const rule = (trigger: string, match: AutoReply["match"]): AutoReply => ({ trigger, replies: [trigger], match, by: "mod" });
  const matchers = compileAutoReplies([rule("want", "exact"), rule("hi", "anywhere"), rule("how to install", "anywhere"), rule("install", "anywhere"), rule("c++", "anywhere")]);
  const answer = (text: string) => findAutoReply(matchers, text)?.trigger ?? null;
  assert.equal(answer("want"), "want");
  assert.equal(answer("  WANT "), "want");
  assert.equal(answer("i want this"), null);
  assert.equal(answer("Hi there"), "hi");
  assert.equal(answer("this"), null, "a trigger inside another word doesn't count");
  assert.equal(answer("so how to   install it?"), "how to install");
  assert.equal(answer("install?"), "install");
  assert.equal(answer("learning c++ now"), "c++", "symbols in a trigger are taken as they are");
});

// binary reader for .mochypck files: 80-byte big-endian header, sha-256 checked compiled index, and optional icon from the embedded zip payload

import { listZip, readEntry, type ModuleZip } from "./zip.ts";

const Magic = [0x4d, 0x50, 0x43, 0x4b]; // "MPCK"
const HeaderSize = 80;
const FormatVersion = 1;
const FlagZlibIndex = 1 << 3;
const MaxIndexBytes = 2 * 1024 * 1024;
const MaxIconBytes = 512 * 1024;

const IconTypes: Record<string, string> = { png: "image/png", webp: "image/webp", jpg: "image/jpeg", jpeg: "image/jpeg" };

export interface MochyPackMeta {
  packId: string;
  name: string;
  version: string;
  description: string;
  author: string;
  capabilities: bigint;
  iconPath: string | null;
}

export function isMochyPackBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === Magic[0] && bytes[1] === Magic[1] && bytes[2] === Magic[2] && bytes[3] === Magic[3];
}

export function isMochyPackFilename(filename: string): boolean {
  return filename.toLowerCase().endsWith(".mochypck");
}

// reads just the 80-byte header and compiled index (works on a range prefix too); returns "truncated" when more bytes are needed
export async function readMochyPackHead(
  bytes: Uint8Array,
): Promise<{ meta: MochyPackMeta; payloadOffset: number; needsPayloadIcon: boolean } | "truncated" | null> {
  if (!isMochyPackBytes(bytes)) return null;
  if (bytes.length < HeaderSize) return "truncated";

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const formatVersion = view.getUint16(4, false);
  if (formatVersion !== FormatVersion) return null;
  const flags = view.getUint16(6, false);
  const indexLength = view.getInt32(12, false);
  if (indexLength <= 0 || indexLength > MaxIndexBytes) return null;

  const payloadOffset = HeaderSize + indexLength;
  if (bytes.length < payloadOffset) return "truncated";

  const expectedIndexSha = bytes.subarray(48, 80);
  const indexRaw = bytes.subarray(HeaderSize, payloadOffset);
  const actualIndexSha = new Uint8Array(await crypto.subtle.digest("SHA-256", indexRaw));
  if (!equalBytes(actualIndexSha, expectedIndexSha)) return null;

  let plain: Uint8Array;
  try {
    plain = (flags & FlagZlibIndex) !== 0 ? await inflateZlib(indexRaw) : indexRaw;
  } catch {
    return null;
  }

  let meta: MochyPackMeta;
  try {
    meta = decodeIndex(plain);
  } catch {
    return null;
  }

  if (!meta.packId || !meta.name || !meta.version) return null;
  const iconType = iconTypeFor(meta.iconPath);
  return { meta, payloadOffset, needsPayloadIcon: !!iconType };
}

// turns a .mochypck into the same { manifest, icon } shape readModuleZip returns for .zip modules
export async function readMochyPack(bytes: Uint8Array): Promise<ModuleZip | null> {
  const head = await readMochyPackHead(bytes);
  if (!head || head === "truncated") return null;
  const { meta, payloadOffset, needsPayloadIcon } = head;

  let icon: ModuleZip["icon"] = null;
  if (needsPayloadIcon && meta.iconPath && bytes.length > payloadOffset) {
    const clean = meta.iconPath.replace(/\\/g, "/").replace(/^\/+/, "");
    const type = iconTypeFor(clean);
    if (type) {
      try {
        const payload = bytes.subarray(payloadOffset);
        const entries = listZip(payload);
        const entry = entries.find((e) => e.name.replace(/\\/g, "/").replace(/^\/+/, "") === clean);
        if (entry && entry.size <= MaxIconBytes) {
          icon = { bytes: await readEntry(payload, entry), type };
        }
      } catch {
        // a missing or unreadable icon never blocks publishing a valid pack
      }
    }
  }

  return { manifest: packManifest(meta), icon };
}

export function packManifest(meta: MochyPackMeta): Record<string, unknown> {
  const caps = meta.capabilities;
  const hasLook = (caps & (1n << 16n)) !== 0n;
  const hasLyrics = (caps & (1n << 9n)) !== 0n;
  const hasSearch = (caps & (1n << 2n)) !== 0n;
  const hasStream = (caps & ((1n << 0n) | (1n << 8n))) !== 0n;
  const otherSourceMask = ~((1n << 16n) | (1n << 9n) | (1n << 2n) | (1n << 0n) | (1n << 8n));
  const hasBase = (caps & otherSourceMask) !== 0n;
  return {
    id: meta.packId,
    name: meta.name,
    version: meta.version,
    ...(meta.author ? { author: meta.author } : {}),
    ...(meta.description ? { description: meta.description } : {}),
    ...(hasLook ? { look: true } : {}),
    ...(hasLyrics ? { lyrics: true } : {}),
    ...(hasSearch ? { search: true } : {}),
    ...(hasStream ? { stream: true } : {}),
    ...(hasBase ? { base: true } : {}),
  };
}

function iconTypeFor(path: string | null): string | undefined {
  if (!path) return undefined;
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return IconTypes[ext];
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function inflateZlib(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// matches MochyPackCodec.decodeIndex byte-for-byte
function decodeIndex(bytes: Uint8Array): MochyPackMeta {
  const r = new Reader(bytes);
  const version = r.u16();
  if (version < 1 || version > 2) throw new Error(`unsupported index version ${version}`);

  const packId = r.str().trim();
  const name = r.str().trim();
  const ver = r.str().trim();
  r.i32(); // versionCode
  const description = r.str().trim();
  const author = r.str().trim();
  r.optStr(); // sourceUrl
  r.optStr(); // minAppVersion
  r.i64(); // builtAtEpochMs
  let capabilities = r.i64();
  r.str(); // codePath
  r.str(); // codeSha256
  r.strList(256); // nativeAbis
  let iconPath = r.optStr();
  r.optStr(); // bannerPath
  r.optStr(); // signerSha256

  const providerCount = r.count(512);
  for (let i = 0; i < providerCount; i++) {
    r.str(); // id
    r.str(); // name
    r.str(); // displayName
    r.str(); // description
    capabilities |= r.i64();
    r.str(); // entryClass
    r.i32(); // defaultPriority
    r.u8(); // flags
    const providerIcon = r.optStr();
    if (!iconPath && providerIcon) iconPath = providerIcon;
    r.optStr(); // bannerPath
    r.optStr(); // projectName
    r.optStr(); // projectUrl
    r.optStr(); // websiteUrl

    const choiceCount = r.count(64);
    for (let c = 0; c < choiceCount; c++) {
      r.str(); // id
      r.str(); // label
      r.skipOptions();
    }
    const fieldCount = r.count(128);
    for (let f = 0; f < fieldCount; f++) {
      r.str(); // id
      r.str(); // label
      r.str(); // kind
      r.str(); // defaultValue
      r.str(); // hint
      r.str(); // description
      r.skipOptions();
    }
  }

  const fileCount = r.count(2048);
  for (let i = 0; i < fileCount; i++) {
    r.str(); // path
    r.i64(); // sizeBytes
    r.str(); // sha256
  }

  if (version >= 2) {
    const moduleCount = r.count(32);
    for (let i = 0; i < moduleCount; i++) {
      r.str(); // name
      r.optStr(); // zipPath
      r.optStr(); // storePost
      r.optStr(); // storeItem
      r.optStr(); // moduleId
      r.u8(); // selectedByDefault
    }
  }

  return { packId, name, version: ver, description, author, capabilities, iconPath };
}

class Reader {
  private view: DataView;
  private bytes: Uint8Array;
  private at = 0;
  private decoder = new TextDecoder();

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  private need(n: number): void {
    if (n < 0 || this.at + n > this.bytes.length) throw new Error("unexpected eof");
  }

  u8(): number {
    this.need(1);
    return this.bytes[this.at++];
  }

  u16(): number {
    this.need(2);
    const v = this.view.getUint16(this.at, false);
    this.at += 2;
    return v;
  }

  i32(): number {
    this.need(4);
    const v = this.view.getInt32(this.at, false);
    this.at += 4;
    return v;
  }

  i64(): bigint {
    this.need(8);
    const v = this.view.getBigInt64(this.at, false);
    this.at += 8;
    return v;
  }

  count(max: number): number {
    const n = this.i32();
    if (n < 0 || n > max) throw new Error(`count out of bounds: ${n}`);
    return n;
  }

  str(): string {
    const len = this.i32();
    if (len < 0 || len > 1024 * 1024) throw new Error(`bad string length: ${len}`);
    this.need(len);
    const s = this.decoder.decode(this.bytes.subarray(this.at, this.at + len));
    this.at += len;
    return s;
  }

  optStr(): string | null {
    const len = this.i32();
    if (len === -1) return null;
    if (len < 0 || len > 1024 * 1024) throw new Error(`bad opt string length: ${len}`);
    this.need(len);
    const s = this.decoder.decode(this.bytes.subarray(this.at, this.at + len));
    this.at += len;
    return s;
  }

  strList(max: number): string[] {
    const n = this.count(max);
    const out: string[] = [];
    for (let i = 0; i < n; i++) out.push(this.str());
    return out;
  }

  skipOptions(): void {
    const n = this.count(128);
    for (let i = 0; i < n; i++) {
      this.str(); // id
      this.str(); // label
      this.str(); // description
    }
  }
}

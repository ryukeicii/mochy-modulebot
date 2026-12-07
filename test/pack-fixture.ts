// builds valid binary .mochypck buffers for unit and worker tests, matching MochyPackCodec byte-for-byte

import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";

export interface PackSpec {
  packId?: string;
  name?: string;
  version?: string;
  description?: string;
  author?: string;
  capabilities?: bigint;
  providerCapabilities?: bigint[];
  indexVersion?: 1 | 2;
  compressIndex?: boolean;
  iconPath?: string | null;
  providerIconPath?: string | null;
  iconBytes?: Uint8Array | null;
  extraPayloadBytes?: number;
}

class Writer {
  private chunks: Uint8Array[] = [];
  private enc = new TextEncoder();

  u8(v: number) {
    this.chunks.push(new Uint8Array([v & 0xff]));
  }
  u16(v: number) {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setUint16(0, v, false);
    this.chunks.push(b);
  }
  i32(v: number) {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setInt32(0, v, false);
    this.chunks.push(b);
  }
  i64(v: bigint) {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigInt64(0, v, false);
    this.chunks.push(b);
  }
  str(s: string) {
    const data = this.enc.encode(s);
    this.i32(data.length);
    this.chunks.push(data);
  }
  optStr(s: string | null | undefined) {
    if (s == null) {
      this.i32(-1);
      return;
    }
    this.str(s);
  }
  toBytes(): Uint8Array {
    const total = this.chunks.reduce((n, c) => n + c.length, 0);
    const out = new Uint8Array(total);
    let at = 0;
    for (const c of this.chunks) {
      out.set(c, at);
      at += c.length;
    }
    return out;
  }
}

// minimal valid stored zip containing one file
function makeStoredZip(name: string, data: Uint8Array): Uint8Array {
  const nameBytes = new TextEncoder().encode(name);
  const local = new Uint8Array(30 + nameBytes.length + data.length);
  const lv = new DataView(local.buffer);
  lv.setUint32(0, 0x04034b50, true);
  lv.setUint16(4, 20, true);
  lv.setUint16(8, 0, true); // stored
  lv.setUint32(18, data.length, true);
  lv.setUint32(22, data.length, true);
  lv.setUint16(26, nameBytes.length, true);
  local.set(nameBytes, 30);
  local.set(data, 30 + nameBytes.length);

  const central = new Uint8Array(46 + nameBytes.length);
  const cv = new DataView(central.buffer);
  cv.setUint32(0, 0x02014b50, true);
  cv.setUint16(4, 20, true);
  cv.setUint16(6, 20, true);
  cv.setUint16(10, 0, true);
  cv.setUint32(20, data.length, true);
  cv.setUint32(24, data.length, true);
  cv.setUint16(28, nameBytes.length, true);
  cv.setUint32(42, 0, true);
  central.set(nameBytes, 46);

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, 1, true);
  ev.setUint16(10, 1, true);
  ev.setUint32(12, central.length, true);
  ev.setUint32(16, local.length, true);

  const out = new Uint8Array(local.length + central.length + eocd.length);
  out.set(local, 0);
  out.set(central, local.length);
  out.set(eocd, local.length + central.length);
  return out;
}

export const SamplePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

export function buildMochyPack(spec: PackSpec = {}): Uint8Array {
  const indexVersion = spec.indexVersion ?? 2;
  const compressIndex = spec.compressIndex ?? true;
  const w = new Writer();
  w.u16(indexVersion);
  w.str(spec.packId ?? "com.mochyy.pack.test");
  w.str(spec.name ?? "Test Pack");
  w.str(spec.version ?? "1.2.0");
  w.i32(12); // versionCode
  w.str(spec.description ?? "A compiled binary mochy pack.");
  w.str(spec.author ?? "Mochy Dev");
  w.optStr("https://github.com/ryukeicii/test-pack");
  w.optStr("10.0.0");
  w.i64(1796600000000n);
  w.i64(spec.capabilities ?? 0n);
  w.str("code/classes.dex");
  w.str("0".repeat(64));
  w.i32(1); // nativeAbis count
  w.str("arm64-v8a");
  w.optStr(spec.iconPath ?? null);
  w.optStr(null); // bannerPath
  w.optStr(null); // signerSha256

  const providers = spec.providerCapabilities ?? [1n << 0n | 1n << 2n];
  w.i32(providers.length);
  providers.forEach((caps, idx) => {
    w.str(`prov-${idx}`);
    w.str(`Provider ${idx}`);
    w.str(`Provider ${idx}`);
    w.str("Provider description");
    w.i64(caps);
    w.str("com.mochyy.pack.TestProvider");
    w.i32(100);
    w.u8(0);
    w.optStr(idx === 0 ? spec.providerIconPath ?? null : null);
    w.optStr(null); // bannerPath
    w.optStr(null); // projectName
    w.optStr(null); // projectUrl
    w.optStr(null); // websiteUrl
    w.i32(0); // choiceCount
    w.i32(0); // fieldCount
  });

  w.i32(0); // fileCount
  if (indexVersion >= 2) {
    w.i32(1); // moduleCount
    w.str("Bundled Theme");
    w.optStr("modules/theme.zip");
    w.optStr(null);
    w.optStr(null);
    w.optStr("bundled-theme");
    w.u8(1);
  }

  const indexPlain = w.toBytes();
  const indexRaw = compressIndex ? new Uint8Array(deflateSync(indexPlain)) : indexPlain;

  const iconEntryPath = spec.iconPath ?? spec.providerIconPath;
  let payload: Uint8Array;
  if (spec.iconBytes && iconEntryPath) {
    payload = makeStoredZip(iconEntryPath, spec.iconBytes);
  } else {
    payload = new Uint8Array(spec.extraPayloadBytes ?? 64);
  }

  const payloadSha = createHash("sha256").update(payload).digest();
  const indexSha = createHash("sha256").update(indexRaw).digest();

  const header = new Uint8Array(80);
  header.set([0x4d, 0x50, 0x43, 0x4b], 0); // MPCK
  const hv = new DataView(header.buffer);
  hv.setUint16(4, 1, false); // formatVersion
  hv.setUint16(6, compressIndex ? 1 << 3 : 0, false); // flags
  hv.setInt32(12, indexRaw.length, false);
  header.set(payloadSha, 16);
  header.set(indexSha, 48);

  const out = new Uint8Array(80 + indexRaw.length + payload.length);
  out.set(header, 0);
  out.set(indexRaw, 80);
  out.set(payload, 80 + indexRaw.length);
  return out;
}

// what the worker is given: its storage, discord's keys and which forums hold modules (wrangler.toml and secrets)

// lets work carry on after the answer has gone out, like a cron run or a slash command's reply
export interface Context {
  waitUntil(promise: Promise<unknown>): void;
}

// the little of cloudflare's d1 this uses, typed here so the worker needs no packages
export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}

export interface D1 {
  prepare(query: string): D1Statement;
  batch(statements: D1Statement[]): Promise<unknown[]>;
}

// the little of cloudflare's r2 this uses for module icons, store pictures and free zips
export interface R2Object {
  httpMetadata?: { contentType?: string; cacheControl?: string };
  // missing in the tests' pretend bucket, which only hands back bytes
  body?: ReadableStream;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface R2Bucket {
  head?(key: string): Promise<unknown | null>;
  get(key: string): Promise<R2Object | null>;
  list?(options?: { cursor?: string }): Promise<{ objects: Array<{ key: string; size: number }>; truncated: boolean; cursor?: string }>;
  put(
    key: string,
    value: ReadableStream | ArrayBuffer | ArrayBufferView | Uint8Array | string,
    options?: { httpMetadata?: { contentType?: string; cacheControl?: string } },
  ): Promise<unknown>;
  delete(key: string): Promise<void>;
}

// the durable object that keeps the bot online, reached by name
export interface Objects {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(input: string, init?: { method?: string; body?: string }): Promise<Response> };
}

export interface Env {
  DB: D1;
  // optional r2 bucket for icons and pictures so image loads skip the worker once migrated
  ASSETS?: R2Bucket;
  // public address of the r2 bucket (for example "https://cdn.mochy.fun")
  ASSETS_URL?: string;
  // how many GB the bucket may hold before free zips stop being copied into it; "0" turns the copies off
  ZIP_COPY_LIMIT_GB?: string;
  PRESENCE: Objects;
  // the durable object that says /disgrace line by line and clears it with /purge
  TALKER: Objects;
  // secrets: wrangler secret put BOT_TOKEN, CLIENT_SECRET and STORE_KEY
  BOT_TOKEN: string;
  CLIENT_SECRET: string;
  // the key official mochy builds sign with; without it set, every app request is turned away
  STORE_KEY: string;
  CLIENT_ID: string;
  // the application's public key, which discord signs slash commands with (Developer Portal, General Information)
  PUBLIC_KEY: string;
  GUILD_ID: string;
  // [{"id": "<forum channel id>", "paid": false}, ...]
  FORUMS: string;
  INVITE_URL: string;
  // where the module form lives, mochy.fun by default
  FORM_ORIGIN?: string;
  // the address discord sends sign-ins back to, the worker's own registered one; the request's own address when unset
  LOGIN_ORIGIN?: string;
  // the role someone gets for publishing a module
  PUBLISHER_ROLE: string;
  // the mods' and devs' roles, who may use /setchart and /autoreply, split by commas; the owner and admins always may
  CHART_ROLES: string;
  // roles that may only use the mod commands on top of CHART_ROLES, like the junior mods, split by commas
  MOD_ROLES?: string;
  // the mod log's channel; without it one called mochy-ban-log is found or made
  BAN_LOG_CHANNEL?: string;
  // where the app waits for the sign-in to come back
  APP_REDIRECT: string;
}

export interface Forum {
  id: string;
  paid: boolean;
}

export function forumsOf(env: Env): Forum[] {
  const list = JSON.parse(env.FORUMS) as Array<{ id: string; paid?: boolean }>;
  return list.map((f) => ({ id: String(f.id), paid: f.paid === true }));
}

// everyone who may use /ban, /mute, /warn, /lock and the rest: the mods and devs plus the mod-only roles
export function modRolesOf(env: Env): string {
  return [env.CHART_ROLES, env.MOD_ROLES ?? ""].filter(Boolean).join(",");
}

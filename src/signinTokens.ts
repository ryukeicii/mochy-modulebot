// the token on the page after discord's sign-in, for a phone that won't open mochy from the browser: pasted in the app, it hands over the same session once

import type { Env } from "./env.ts";
import { deleteKey, getJson, putJson } from "./store.ts";

// no 0/O, 1/I/L, so it reads the same written down
const Letters = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const TokenSeconds = 10 * 60;
// a few tries a minute is plenty for a person, and makes guessing hopeless
const TriesPerMinute = 8;
const MaxTryEntries = 2_000;
const tries = new Map<string, { count: number; resetAt: number }>();

interface Waiting {
  session: string;
  state: string;
}

/** a new token for this sign-in, shown as ABCD-EFGH */
export async function tokenFor(env: Env, session: string, state: string): Promise<string> {
  const picked = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => Letters[b % Letters.length]).join("");
  await putJson(env, `paste:${picked}`, { session, state } satisfies Waiting, TokenSeconds);
  return `${picked.slice(0, 4)}-${picked.slice(4)}`;
}

/** the session a pasted token stands for, handed out once; null when it's wrong, used or ran out */
export async function redeem(env: Env, typed: string, who: string, now = Date.now()): Promise<Waiting | "slow_down" | null> {
  if (!allowTry(who, now)) return "slow_down";
  const token = typed.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (token.length !== 8 || [...token].some((c) => !Letters.includes(c))) return null;
  const waiting = await getJson<Waiting>(env, `paste:${token}`);
  if (!waiting) return null;
  await deleteKey(env, `paste:${token}`);
  return waiting;
}

export function resetTokenTriesForTest(): void {
  tries.clear();
}

function allowTry(who: string, now: number): boolean {
  if (tries.size >= MaxTryEntries) {
    for (const [key, entry] of tries) if (entry.resetAt <= now) tries.delete(key);
  }
  const entry = tries.get(who);
  if (!entry || entry.resetAt <= now) {
    tries.set(who, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (entry.count >= TriesPerMinute) return false;
  entry.count += 1;
  return true;
}

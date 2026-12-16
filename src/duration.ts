// how long a ban, mute or lock lasts: read from what a mod types ("30m", "2h", "1d12h", "forever") and said back in words

export const Forever = "forever";
export type Span = number | typeof Forever;

export const Minute = 60_000;
export const Hour = 60 * Minute;
export const Day = 24 * Hour;
export const Week = 7 * Day;
const Year = 365 * Day;

const ForeverWords = new Set(["forever", "perm", "permanent", "perma", "never"]);
// longer unit names first, so "5mo" reads as months and "5min" as minutes, never as "5m" with something left over
const Part = /(\d+)\s*(months?|mo|years?|yrs?|y|weeks?|wks?|w|days?|d|hours?|hrs?|h|minutes?|mins?|m)(?![a-z])/g;

// null when it can't be read, so the mod gets asked again instead of banning for the wrong length
export function parseDuration(input: string): Span | null {
  const text = input.trim().toLowerCase();
  if (ForeverWords.has(text)) return Forever;
  let total = 0;
  const rest = text.replace(Part, (_, amount: string, unit: string) => {
    total += Number(amount) * unitSize(unit);
    return " ";
  });
  if (rest.replace(/\band\b|,|\s/g, "") || total < Minute) return null;
  return total;
}

function unitSize(unit: string): number {
  if (unit.startsWith("mo")) return 30 * Day;
  if (unit.startsWith("m")) return Minute;
  if (unit.startsWith("y")) return Year;
  if (unit.startsWith("w")) return Week;
  if (unit.startsWith("d")) return Day;
  return Hour;
}

// "for 3 days" or "forever", so it drops straight into "you got banned ___"
export function describeSpan(span: Span): string {
  return span === Forever ? "forever" : `for ${inWords(span)}`;
}

// "2 weeks", "1 day and 12 hours", "30 minutes"
export function inWords(ms: number): string {
  if (ms % Year === 0) return plural(ms / Year, "year");
  if (ms % Week === 0) return plural(ms / Week, "week");
  const parts: string[] = [];
  let left = ms;
  for (const [size, name] of [[Day, "day"], [Hour, "hour"], [Minute, "minute"]] as const) {
    const count = Math.floor(left / size);
    if (count) parts.push(plural(count, name));
    left -= count * size;
  }
  if (parts.length < 2) return parts[0] ?? "a moment";
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

// "first", "second", "third", then "4th", "11th", "21st"
export function ordinal(n: number): string {
  const words = ["first", "second", "third"];
  if (n >= 1 && n <= 3) return words[n - 1];
  const teen = n % 100 >= 11 && n % 100 <= 13;
  const suffix = teen ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th";
  return `${n}${suffix}`;
}

function plural(count: number, name: string): string {
  return `${count} ${name}${count === 1 ? "" : "s"}`;
}

export function formatMoment(value: string): string {
  const date = new Date(value);
  return date.toLocaleString(undefined, {
    year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function formatAge(value: string): string {
  const minutes = Math.floor((Date.now() - new Date(value).getTime()) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  return minutes < 10_080 ? `${Math.floor(minutes / 1440)}d` : formatMoment(value);
}

export function formatDay(value: string): string {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day).toLocaleDateString(undefined, {
    year: year === new Date().getFullYear() ? undefined : "numeric",
    month: "short",
    day: "numeric",
  });
}

export function isPastDay(value: string): boolean {
  const now = new Date();
  const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((part) => String(part).padStart(2, "0"))
    .join("-");
  return value < today;
}

const weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const months = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];

function toDay(year: number, month: number, day: number): string | null {
  const date = new Date(year, month, day);
  if (date.getMonth() !== month || date.getDate() !== day) return null;
  return [year, month + 1, day].map((part) => String(part).padStart(2, "0")).join("-");
}

function monthDay(month: number, day: number, year: number | null, now: Date): string | null {
  if (year !== null) return toDay(year < 100 ? 2000 + year : year, month, day);
  const today = toDay(now.getFullYear(), now.getMonth(), now.getDate())!;
  const next = toDay(now.getFullYear(), month, day);
  return next && next >= today ? next : toDay(now.getFullYear() + 1, month, day);
}

export function dayAfter(days: number, now = new Date()): string {
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
  return toDay(date.getFullYear(), date.getMonth(), date.getDate())!;
}

export function daysUntilWeekday(weekday: number, now = new Date()): number {
  return (weekday - now.getDay() + 7) % 7 || 7;
}

export function parseDay(value: string, now = new Date()): string | null {
  const query = value.trim().toLowerCase().replace(/[.,]/g, " ").replace(/\s+/g, " ");
  if (!query) return null;
  if (query.length > 2 && "today".startsWith(query)) return dayAfter(0, now);
  if (query.length > 2 && "tomorrow".startsWith(query)) return dayAfter(1, now);
  const iso = query.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (iso) return toDay(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  const distance = query.match(/^(?:in )?(\d{1,3}) ?(d|days?|w|weeks?)$/);
  if (distance) return dayAfter(Number(distance[1]) * (distance[2].startsWith("w") ? 7 : 1), now);
  const weekday = query.match(/^(next )?([a-z]{3,})$/);
  if (weekday) {
    const index = weekdays.findIndex((name) => name.startsWith(weekday[2]));
    if (index >= 0) return dayAfter(daysUntilWeekday(index, now), now);
    if (weekday[1] && "week".startsWith(weekday[2])) return dayAfter(7, now);
  }
  const named =
    query.match(/^(?<month>[a-z]{3,}) (?<day>\d{1,2})(?: (?<year>\d{4}))?$/) ??
    query.match(/^(?<day>\d{1,2}) (?<month>[a-z]{3,})(?: (?<year>\d{4}))?$/);
  if (named?.groups) {
    const { month, day, year } = named.groups;
    const index = months.findIndex((name) => name.startsWith(month));
    return index < 0 ? null : monthDay(index, Number(day), year ? Number(year) : null, now);
  }
  const numeric = query.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/);
  if (numeric) {
    const parts = new Intl.DateTimeFormat().formatToParts(now).map(({ type }) => type);
    const dayFirst = parts.indexOf("day") < parts.indexOf("month");
    const [first, second] = [Number(numeric[1]), Number(numeric[2])];
    return monthDay(
      (dayFirst ? second : first) - 1,
      dayFirst ? first : second,
      numeric[3] ? Number(numeric[3]) : null,
      now,
    );
  }
  return null;
}

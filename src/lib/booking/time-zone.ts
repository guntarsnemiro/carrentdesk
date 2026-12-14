/**
 * Pickup and return times are the rental office's wall-clock time, whatever
 * time zone the visitor's browser or the server is in.
 */

export const DEFAULT_TIME_ZONE = "Europe/Riga";

const COUNTRY_ZONES: Record<string, string> = {
  AL: "Europe/Tirane",
  AT: "Europe/Vienna",
  BE: "Europe/Brussels",
  BG: "Europe/Sofia",
  CH: "Europe/Zurich",
  CY: "Asia/Nicosia",
  DE: "Europe/Berlin",
  DK: "Europe/Copenhagen",
  EE: "Europe/Tallinn",
  ES: "Europe/Madrid",
  FI: "Europe/Helsinki",
  FR: "Europe/Paris",
  GB: "Europe/London",
  GR: "Europe/Athens",
  HR: "Europe/Zagreb",
  IE: "Europe/Dublin",
  IS: "Atlantic/Reykjavik",
  IT: "Europe/Rome",
  LT: "Europe/Vilnius",
  LU: "Europe/Luxembourg",
  LV: "Europe/Riga",
  ME: "Europe/Podgorica",
  MT: "Europe/Malta",
  NL: "Europe/Amsterdam",
  NO: "Europe/Oslo",
  PT: "Europe/Lisbon",
  SE: "Europe/Stockholm",
  SI: "Europe/Ljubljana",
  TR: "Europe/Istanbul",
};

/** Cities whose zone differs from the rest of their country. */
const CITY_ZONES: Record<string, string> = {
  "el-hierro": "Atlantic/Canary",
  fuerteventura: "Atlantic/Canary",
  "gran-canaria": "Atlantic/Canary",
  "la-gomera": "Atlantic/Canary",
  "la-palma": "Atlantic/Canary",
  lanzarote: "Atlantic/Canary",
  tenerife: "Atlantic/Canary",
  funchal: "Atlantic/Madeira",
  "ponta-delgada": "Atlantic/Azores",
};

export function timeZoneFor(countryCode: string | null | undefined, citySlug?: string | null): string {
  if (citySlug && CITY_ZONES[citySlug]) return CITY_ZONES[citySlug];
  return COUNTRY_ZONES[(countryCode ?? "").toUpperCase()] ?? DEFAULT_TIME_ZONE;
}

type WallParts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

function wallParts(instant: Date, timeZone: string): WallParts {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(instant)
      .map((p) => [p.type, p.value]),
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

function offsetMs(instant: Date, timeZone: string): number {
  const p = wallParts(instant, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(instant.getTime() / 1000) * 1000;
}

/** Wall-clock date + time in `timeZone` as a UTC instant. Null when invalid. */
export function zonedInstant(ymd: string, time: string, timeZone: string): Date | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  const t = /^(\d{1,2}):(\d{2})$/.exec(time);
  if (!d || !t) return null;
  const [year, month, day, hour, minute] = [Number(d[1]), Number(d[2]), Number(d[3]), Number(t[1]), Number(t[2])];
  if (hour > 23 || minute > 59) return null;
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  const check = new Date(wall);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  let ts = wall - offsetMs(new Date(wall), timeZone);
  ts = wall - offsetMs(new Date(ts), timeZone);
  return new Date(ts);
}

const pad = (n: number) => String(n).padStart(2, "0");

export function zonedYmd(instant: Date, timeZone: string): string {
  const p = wallParts(instant, timeZone);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

export function zonedTime(instant: Date, timeZone: string): string {
  const p = wallParts(instant, timeZone);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

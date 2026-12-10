import "server-only";
import { cookies } from "next/headers";
import { createServiceRoleClient } from "@/lib/supabase/server";
import type { CappedPrice, ChildSeatKind, PublicOffer } from "@/lib/booking/offer";
import { renteonConfigured, searchAvailability } from "@/lib/renteon/client";
import { toOfficeLocal } from "@/lib/renteon/local-time";
import { renteonCity } from "@/lib/renteon/providers";
import type { RenteonAvailability, RenteonAvailableService } from "@/lib/renteon/types";

/**
 * Per-provider switch in platform_settings (key "renteon"):
 *   { "providers": { "CityRent": "preview" }, "preview_key": "<secret>" }
 * off      hidden everywhere
 * preview  visible only in a browser that opened /api/preview?key=<secret>
 * live     visible to everyone
 */
export type ExternalMode = "off" | "preview" | "live";
export const PREVIEW_COOKIE = "crd_preview";

const SEARCH_TIMEOUT_MS = 8_000;
const QUOTE_TTL_MS = 5 * 60 * 1000;
/** Quotes use an adult age; the young-driver fee is added as its own line. */
const QUOTE_DRIVER_AGE = 30;
const DEFAULT_TIME_ZONE = "Europe/Tirane";

type RenteonSettings = { providers: Record<string, ExternalMode>; previewKey: string | null };

export async function getRenteonSettings(): Promise<RenteonSettings> {
  const db = createServiceRoleClient();
  const { data } = await db.from("platform_settings").select("value").eq("key", "renteon").maybeSingle();
  const v = (data?.value ?? {}) as { providers?: Record<string, ExternalMode>; preview_key?: string };
  return { providers: v.providers ?? {}, previewKey: v.preview_key ?? null };
}

export async function hasPreviewCookie(previewKey: string | null): Promise<boolean> {
  if (!previewKey) return false;
  try {
    const jar = await cookies();
    return jar.get(PREVIEW_COOKIE)?.value === previewKey;
  } catch {
    return false;
  }
}

export async function renteonVisible(provider: string | null | undefined): Promise<boolean> {
  if (!provider || !renteonConfigured()) return false;
  const settings = await getRenteonSettings();
  const mode = settings.providers[provider] ?? "off";
  if (mode === "live") return true;
  if (mode !== "preview") return false;
  return hasPreviewCookie(settings.previewKey);
}

export type ExternalCompany = {
  id: string;
  city: string;
  external_source: string | null;
  external_provider: string | null;
};

export function isRenteonCompany(company: Pick<ExternalCompany, "external_source" | "external_provider">): boolean {
  return company.external_source === "renteon" && Boolean(company.external_provider);
}

type PlaceCodes = { pickup: string; dropoff: string };

async function placeCodes(companyId: string, pickupPlaceId?: string | null, returnPlaceId?: string | null): Promise<PlaceCodes | null> {
  const db = createServiceRoleClient();
  const { data, error } = await db
    .from("locations")
    .select("id, external_code, is_primary, pickup_allowed, return_allowed")
    .eq("company_id", companyId)
    .not("external_code", "is", null);
  if (error) throw error;
  const rows = (data ?? []) as { id: string; external_code: string; is_primary: boolean; pickup_allowed: boolean; return_allowed: boolean }[];
  const primary = rows.find((r) => r.is_primary && r.pickup_allowed) ?? rows.find((r) => r.pickup_allowed);
  const pickup = rows.find((r) => r.id === pickupPlaceId && r.pickup_allowed) ?? primary;
  if (!pickup) return null;
  const dropoff = rows.find((r) => r.id === returnPlaceId && r.return_allowed) ?? pickup;
  return { pickup: pickup.external_code, dropoff: dropoff.external_code };
}

const quoteCache = new Map<string, { at: number; rows: Promise<RenteonAvailability[]> }>();

async function cachedAvailability(provider: string, codes: PlaceCodes, pickupLocal: string, dropoffLocal: string): Promise<RenteonAvailability[]> {
  const key = [provider, codes.pickup, codes.dropoff, pickupLocal, dropoffLocal].join("|");
  const now = Date.now();
  const hit = quoteCache.get(key);
  if (hit && now - hit.at < QUOTE_TTL_MS) return hit.rows;
  const rows = searchAvailability(
    {
      Prepaid: false,
      IncludeOnRequest: false,
      Providers: [{ Code: provider }],
      PickupLocation: codes.pickup,
      DropOffLocation: codes.dropoff,
      PickupDate: pickupLocal,
      DropOffDate: dropoffLocal,
      Currency: "EUR",
      Drivers: [{ DriverAge: QUOTE_DRIVER_AGE }],
    },
    { timeoutMs: SEARCH_TIMEOUT_MS },
  );
  quoteCache.set(key, { at: now, rows });
  rows.catch(() => quoteCache.delete(key));
  if (quoteCache.size > 500) {
    for (const [k, v] of quoteCache) if (now - v.at >= QUOTE_TTL_MS) quoteCache.delete(k);
  }
  return rows;
}

/**
 * Live pay-on-arrival quotes for one Renteon-connected company, cheapest row per
 * car category. Null when the provider is hidden for this visitor. Renteon
 * failures return an empty map so the rest of the page still works.
 */
export async function quoteExternalCompany(opts: {
  company: ExternalCompany;
  start: Date;
  end: Date;
  pickupPlaceId?: string | null;
  returnPlaceId?: string | null;
}): Promise<Map<string, RenteonAvailability> | null> {
  const { company } = opts;
  if (!isRenteonCompany(company)) return null;
  const provider = company.external_provider!;
  if (!(await renteonVisible(provider))) return null;

  const best = new Map<string, RenteonAvailability>();
  try {
    const codes = await placeCodes(company.id, opts.pickupPlaceId, opts.returnPlaceId);
    if (!codes) return best;
    const timeZone = renteonCity(provider, company.city)?.timeZone ?? DEFAULT_TIME_ZONE;
    const rows = await cachedAvailability(provider, codes, toOfficeLocal(opts.start, timeZone), toOfficeLocal(opts.end, timeZone));
    for (const row of rows) {
      if (row.Prepaid || row.IsOnRequest || row.Currency !== "EUR" || !(row.Amount > 0)) continue;
      const prev = best.get(row.CarCategory);
      if (!prev || row.Amount < prev.Amount) best.set(row.CarCategory, row);
    }
  } catch (err) {
    console.error("[renteon] availability", provider, company.city, err instanceof Error ? err.message : err);
  }
  return best;
}

function service(row: RenteonAvailability, code: string, additionalCode?: string): RenteonAvailableService | undefined {
  return row.AvailableServices?.find((s) => s.Code === code && (!additionalCode || s.AdditionalCode === additionalCode));
}

/** Per-day services become a daily price; one-time services a flat price. Hourly services are not offered. */
function servicePrice(s: RenteonAvailableService | undefined): CappedPrice {
  if (!s || !Number.isFinite(s.Amount)) return { perDay: null, max: null };
  if (s.IsOneTimePayment) return { perDay: null, max: s.Amount };
  if (s.DurationMeasuringUnitId === 2) return { perDay: s.Amount, max: null };
  return { perDay: null, max: null };
}

const SEAT_SERVICES: [string, ChildSeatKind][] = [
  ["EQ-BABYSEAT", "infant"],
  ["EQ-CHILDSEAT", "toddler"],
  ["EQ-BOOSTER", "child"],
];

/**
 * The rental's booking offer with Renteon's live extras. Places and insurance
 * labels stay ours; prices for seats, drivers, GPS and chains come from the quote.
 * Delivery, cross-border and one-way are not offered until mapped.
 */
export function renteonOffer(base: PublicOffer | null, row: RenteonAvailability): PublicOffer | null {
  if (!base) return null;
  const seats = SEAT_SERVICES.filter(([code]) => service(row, code));
  const firstSeat = seats.length ? service(row, seats[0][0]) : undefined;
  const chains = service(row, "EQ-CHAINS");
  const young = service(row, "FEE-DRIVERAGE", "YDF");
  return {
    ...base,
    minDriverAge: row.MinimumDriverAge ?? base.minDriverAge,
    childSeat: servicePrice(firstSeat),
    childSeatKinds: seats.map(([, kind]) => kind),
    additionalDriver: servicePrice(service(row, "ADD-DRIVER")),
    gps: servicePrice(service(row, "EQ-GPS")),
    winterChains: chains ? servicePrice(chains) : undefined,
    youngDriver: young && row.YoungDriverAgeTo != null ? { maxAge: row.YoungDriverAgeTo, perDay: young.Amount } : null,
    airportDelivery: { perDay: null, max: null },
    cityDeliveryEnabled: false,
    cityDeliveryPrice: null,
    crossBorderAllowed: false,
    crossBorder: { perDay: null, max: null },
    crossBorderCountries: [],
    oneWayFee: null,
    insurance: base.insurance.map((i) => (i.code === "none" && row.ExcessAmount != null ? { ...i, excess: row.ExcessAmount } : i)),
    places: base.places.filter((p) => p.kind !== "city"),
  };
}

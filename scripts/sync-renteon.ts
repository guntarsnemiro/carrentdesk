/**
 * Sync a Renteon provider into CarRentDesk: one company per mapped city, its
 * Renteon offices as pickup locations, and one listing per car category
 * returned by a sample availability search ("Fiat Panda or similar").
 *
 * Prices and availability are always fetched live at search time; the rate
 * stored here is only an indicative "from" price.
 *
 * Usage:
 *   npx tsx scripts/sync-renteon.ts --provider=CityRent            # listings created
 *   npx tsx scripts/sync-renteon.ts --provider=CityRent --live     # companies listed too
 *
 * Who sees the cars is set by platform_settings "renteon" (off / preview / live),
 * not by `bookable`, which stays false for external cars.
 *   npx tsx scripts/sync-renteon.ts --provider=CityRent --cities=tirana --dry
 *
 * Idempotent: re-running updates the same rows in place.
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { getCityBySlug } from "../src/lib/cities";
import { acrissAutomatic, acrissCategory, acrissFuel, listingName, type ListingCategory } from "../src/lib/renteon/acriss";
import { getProviderSetup, searchAvailability } from "../src/lib/renteon/client";
import { toOfficeLocal } from "../src/lib/renteon/local-time";
import { renteonProvider, type RenteonCityMap, type RenteonProviderConfig } from "../src/lib/renteon/providers";
import type { RenteonAvailability, RenteonOffice } from "../src/lib/renteon/types";

const env = Object.fromEntries(
  readFileSync(new URL("../.env.local", import.meta.url), "utf8")
    .split("\n")
    .filter((l) => l.trim() && !l.trim().startsWith("#"))
    .map((l) => {
      const i = l.indexOf("=");
      // `\$` is how .env.local escapes a literal $ for Next.js.
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/\\\$/g, "$")];
    }),
);
for (const [k, v] of Object.entries(env)) process.env[k] ??= v;

const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL!, env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });

const args = process.argv.slice(2);
const arg = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const dry = args.includes("--dry");
const live = args.includes("--live");
const providerCode = arg("provider") ?? "CityRent";
const onlyCities = arg("cities")?.split(",").map((s) => s.trim()).filter(Boolean);

const PHOTO_BASE = `${env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/vehicle-photos/representative`;
const CLASS_PHOTO: Record<ListingCategory, string> = {
  economy: "economy",
  compact: "economy",
  electric: "economy",
  midsize: "mid",
  luxury: "mid",
  suv: "suv",
  van: "van",
  cargo: "van",
};

const SAMPLE_DAYS = 3;
const FULL_INSURANCE_PER_DAY = 18;

function slugify(s: string): string {
  return s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function sampleWindow(timeZone: string): { pickup: string; dropoff: string } {
  const start = new Date();
  start.setUTCDate(start.getUTCDate() + 45);
  start.setUTCHours(9, 0, 0, 0);
  const end = new Date(start.getTime() + SAMPLE_DAYS * 24 * 3600 * 1000);
  return { pickup: toOfficeLocal(start, timeZone), dropoff: toOfficeLocal(end, timeZone) };
}

/** Cheapest row per category across the city's locations. */
async function sampleCategories(provider: RenteonProviderConfig, city: RenteonCityMap): Promise<RenteonAvailability[]> {
  const { pickup, dropoff } = sampleWindow(city.timeZone);
  const best = new Map<string, RenteonAvailability>();
  for (const loc of city.locations) {
    const rows = await searchAvailability({
      Prepaid: false,
      IncludeOnRequest: false,
      Providers: [{ Code: provider.code }],
      PickupLocation: loc.code,
      DropOffLocation: loc.code,
      PickupDate: pickup,
      DropOffDate: dropoff,
      Currency: "EUR",
      Drivers: [{ DriverAge: 35 }],
    });
    for (const row of rows) {
      const prev = best.get(row.CarCategory);
      if (!prev || row.Amount < prev.Amount) best.set(row.CarCategory, row);
    }
  }
  return [...best.values()];
}

async function upsertCompany(provider: RenteonProviderConfig, city: RenteonCityMap, country: string): Promise<string> {
  const slug = city.companySlug ?? `${slugify(provider.name)}-${city.city}`;
  const { data: existing, error } = await db.from("companies").select("id, listed_at").eq("slug", slug).maybeSingle();
  if (error) throw error;
  const payload: Record<string, unknown> = {
    slug,
    name: provider.name,
    city: city.city,
    country,
    external_source: "renteon",
    external_provider: provider.code,
    phone: provider.phone ?? null,
    email: provider.email ?? null,
    website: provider.website ?? null,
    updated_at: new Date().toISOString(),
  };
  if (live && !provider.test) payload.listed_at = existing?.listed_at ?? new Date().toISOString();
  if (existing) {
    const { error: upErr } = await db.from("companies").update(payload).eq("id", existing.id);
    if (upErr) throw upErr;
    return existing.id;
  }
  const { data, error: insErr } = await db.from("companies").insert(payload).select("id").single();
  if (insErr || !data) throw new Error(`company ${slug}: ${insErr?.message}`);
  return data.id;
}

async function upsertOffer(companyId: string, sample: RenteonAvailability | undefined) {
  const { error } = await db.from("company_booking_offers").upsert({
    company_id: companyId,
    pay_cash: true,
    pay_card: true,
    deposit_pay_cash: true,
    deposit_pay_card: true,
    min_driver_age: sample?.MinimumDriverAge ?? 21,
    young_driver_max_age: sample?.YoungDriverAgeTo ?? null,
    updated_at: new Date().toISOString(),
  });
  if (error) throw new Error(`offer: ${error.message}`);

  const excess = sample?.ExcessAmount ?? 0;
  const { error: insErr } = await db.from("company_insurance_options").upsert(
    [
      { company_id: companyId, code: "none", label: "Basic", price: 0, price_kind: "per_day", excess },
      { company_id: companyId, code: "full", label: "Full (no deposit, no excess)", price: FULL_INSURANCE_PER_DAY, price_kind: "per_day", excess: 0 },
    ],
    { onConflict: "company_id,code" },
  );
  if (insErr) throw new Error(`insurance: ${insErr.message}`);
}

async function upsertLocations(companyId: string, city: RenteonCityMap, offices: RenteonOffice[]) {
  // Directory-imported places can't be booked through Renteon.
  const { error: demoteErr } = await db
    .from("locations")
    .update({ pickup_allowed: false, return_allowed: false, is_primary: false })
    .eq("company_id", companyId)
    .is("external_code", null);
  if (demoteErr) throw new Error(`locations: ${demoteErr.message}`);

  for (const [i, loc] of city.locations.entries()) {
    const office = offices.find((o) => o.LocationCode === loc.code && o.IsPickupOffice);
    const payload = {
      company_id: companyId,
      external_code: loc.code,
      kind: loc.kind,
      iata_code: loc.iataCode ?? null,
      name: loc.name,
      address: [office?.Address, office?.Town].filter(Boolean).join(", ") || loc.name,
      lat: office?.Latitude ?? 0,
      lng: office?.Longitude ?? 0,
      is_primary: i === 0,
      pickup_allowed: true,
      return_allowed: office?.IsDropOffOffice ?? true,
      delivery_fee: 0,
    };
    const { data: existing } = await db.from("locations").select("id").eq("company_id", companyId).eq("external_code", loc.code).maybeSingle();
    const { error } = existing
      ? await db.from("locations").update(payload).eq("id", existing.id)
      : await db.from("locations").insert(payload);
    if (error) throw new Error(`location ${loc.code}: ${error.message}`);
  }
}

async function upsertCars(companyId: string, rows: RenteonAvailability[], bookable: boolean): Promise<number> {
  for (const row of rows) {
    const { make, model } = listingName(row.ModelName, row.CarCategory);
    const category = acrissCategory(row.CarCategory);
    const daily = Math.round((row.Amount / SAMPLE_DAYS) * 100) / 100;
    const payload = {
      company_id: companyId,
      external_category: row.CarCategory,
      make,
      model,
      year: new Date().getFullYear(),
      category,
      fuel: acrissFuel(row.CarCategory),
      seats: row.PassengerCapacity ?? null,
      doors: row.NumberOfDoors ?? null,
      transmission: acrissAutomatic(row.CarCategory) ? "automatic" : "manual",
      bookable,
      status: "available",
      always_available: true,
      is_representative: false,
      daily_rate: daily,
      rate_1_day: daily,
      rate_2_3_day: null,
      rate_4_6_day: null,
      rate_weekly: null,
      rate_monthly: null,
      deposit_basic: row.DepositAmount ?? null,
      photo_urls: [row.CarModelImageURL || `${PHOTO_BASE}/${CLASS_PHOTO[category]}-r3.jpg`],
      updated_at: new Date().toISOString(),
    };
    const { data: existing } = await db
      .from("vehicles")
      .select("id, photo_urls")
      .eq("company_id", companyId)
      .eq("external_category", row.CarCategory)
      .maybeSingle();
    const currentPhoto = existing?.photo_urls?.[0];
    const keepPhoto = Boolean(currentPhoto && !currentPhoto.startsWith(`${PHOTO_BASE}/`));
    const { photo_urls, ...rest } = payload;
    const { error } = existing
      ? await db.from("vehicles").update(keepPhoto ? rest : { ...rest, photo_urls }).eq("id", existing.id)
      : await db.from("vehicles").insert(payload);
    if (error) throw new Error(`car ${row.CarCategory}: ${error.message}`);
  }
  return rows.length;
}

async function main() {
  const provider = renteonProvider(providerCode);
  if (!provider) throw new Error(`Unknown provider ${providerCode}`);
  const setup = await getProviderSetup(provider.code);
  console.log(`${setup.Name}: ${setup.Offices.length} offices, ${setup.CarCategories.length} categories${dry ? " (DRY RUN)" : ""}${live ? " (LIVE)" : ""}`);

  const cities = provider.cities.filter((c) => !onlyCities || onlyCities.includes(c.city));
  for (const city of cities) {
    const meta = getCityBySlug(city.city);
    if (!meta) {
      console.log(`  skip ${city.city}: no city page`);
      continue;
    }
    const missing = city.locations.filter((l) => !setup.Offices.some((o) => o.LocationCode === l.code));
    if (missing.length) console.log(`  warn ${city.city}: Renteon has no office for ${missing.map((m) => m.code).join(", ")}`);

    const sample = await sampleCategories(provider, city);
    const summary = sample
      .sort((a, b) => a.Amount - b.Amount)
      .map((r) => `${r.CarCategory} ${listingName(r.ModelName, r.CarCategory).make} €${(r.Amount / SAMPLE_DAYS).toFixed(2)}/d`)
      .join(", ");
    if (dry) {
      console.log(`  DRY ${city.city}: ${sample.length} categories — ${summary}`);
      continue;
    }
    if (sample.length === 0) {
      console.log(`  skip ${city.city}: no cars offered to CarRentDesk here yet`);
      continue;
    }
    const companyId = await upsertCompany(provider, city, meta.countryCode);
    await upsertOffer(companyId, sample[0]);
    await upsertLocations(companyId, city, setup.Offices);
    const n = await upsertCars(companyId, sample, false);
    console.log(`  ok  ${city.city}: ${n} car types, ${city.locations.length} locations`);
  }
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);

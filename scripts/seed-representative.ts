/**
 * Seed CarRentDesk representative supply.
 *
 * Creates one CRD "representative" company per city (flagged is_representative,
 * excluded from the public directory) holding 4 class cars — Economy, Mid, SUV,
 * Van — each priced flat and shown as "<Model> or similar". Airport pickup is
 * free; city/address delivery is +€20. Basic insurance included; full insurance
 * is a €10/day checkout add-on.
 *
 * Usage:
 *   npx tsx scripts/seed-representative.ts                 # all cities with >=1 listed rental
 *   npx tsx scripts/seed-representative.ts --cities=pula,riga,tirana
 *   npx tsx scripts/seed-representative.ts --limit=5
 *   npx tsx scripts/seed-representative.ts --dry
 *
 * Idempotent: re-running updates the same representative company/cars in place.
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { CITIES, cityAirports, getCityBySlug } from "../src/lib/cities";

const BUCKET = "vehicle-photos";
const ASSETS = "C:/Users/User/.cursor/projects/c-Users-User-Documents-GitHub-Carrentdesk/assets";

// ── env from .env.local ───────────────────────────────────────────────
const env = Object.fromEntries(
  readFileSync(new URL("../.env.local", import.meta.url), "utf8")
    .split("\n")
    .filter((l) => l.trim() && !l.trim().startsWith("#"))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
    }),
);
const SUPABASE_URL = env.NEXT_PUBLIC_SUPABASE_URL!;
const SERVICE_ROLE = env.SUPABASE_SERVICE_ROLE_KEY!;
if (!SUPABASE_URL || !SERVICE_ROLE) throw new Error("Missing Supabase env in .env.local");

const db = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });

// ── classes ───────────────────────────────────────────────────────────
type Klass = {
  key: string;
  make: string;
  model: string;
  category: string;
  seats: number;
  fuel: string;
  daily: number;
};
const CLASSES: Klass[] = [
  { key: "economy", make: "Volkswagen", model: "Golf or similar", category: "economy", seats: 5, fuel: "petrol", daily: 20 },
  { key: "mid", make: "Volkswagen", model: "Passat or similar", category: "midsize", seats: 5, fuel: "diesel", daily: 30 },
  { key: "suv", make: "Volkswagen", model: "Tiguan or similar", category: "suv", seats: 5, fuel: "petrol", daily: 37 },
  { key: "van", make: "Volkswagen", model: "Transporter or similar", category: "van", seats: 9, fuel: "diesel", daily: 47 },
];
// The pricing engine uses a tiered per-day ladder when rate_2_3_day /
// rate_4_6_day are set (otherwise it just takes the single cheapest per-day,
// which would charge short rentals at the monthly rate). So we populate the
// tiers: 1-6 days = full daily, 7-27 days = weekly per-day (-15%),
// 28+ days = monthly per-day (-30%).
const weeklyPerDay = (daily: number) => Math.round(daily * 0.85);
const monthlyPerDay = (daily: number) => Math.round(daily * 0.7);

// ── args ──────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const dry = args.includes("--dry");
const citiesArg = args.find((a) => a.startsWith("--cities="))?.split("=")[1];
const limitArg = args.find((a) => a.startsWith("--limit="))?.split("=")[1];

async function uploadImages(): Promise<Record<string, string>> {
  const urls: Record<string, string> = {};
  for (const c of CLASSES) {
    const buf = readFileSync(`${ASSETS}/class-${c.key}.jpg`);
    // Versioned path: real VW press photos replaced the earlier AI renders,
    // and a new object name sidesteps any CDN caching of the old images.
    const path = `representative/${c.key}-r3.jpg`;
    const { error } = await db.storage.from(BUCKET).upload(path, buf, { contentType: "image/jpeg", upsert: true });
    if (error) throw new Error(`upload ${c.key}: ${error.message}`);
    urls[c.key] = db.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
    console.log(`  image ${c.key} -> ${urls[c.key]}`);
  }
  return urls;
}

async function qualifyingCities(): Promise<string[]> {
  if (citiesArg) return citiesArg.split(",").map((s) => s.trim()).filter(Boolean);
  // All cities with >=1 non-representative listed company. PostgREST caps each
  // response at 1000 rows, so page through or most cities are silently missed.
  const set = new Set<string>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from("companies")
      .select("city")
      .not("listed_at", "is", null)
      .eq("is_representative", false)
      .order("id")
      .range(from, from + 999);
    if (error) throw error;
    for (const r of data ?? []) if (r.city) set.add(r.city);
    if (!data || data.length < 1000) break;
  }
  let list = [...set];
  if (limitArg) list = list.slice(0, Number(limitArg));
  return list;
}

async function countryFor(city: string): Promise<string | null> {
  const { data } = await db
    .from("companies")
    .select("country")
    .eq("city", city)
    .not("listed_at", "is", null)
    .eq("is_representative", false)
    .limit(1)
    .maybeSingle();
  return (data?.country as string) ?? null;
}

async function seedCity(city: string, images: Record<string, string>): Promise<string> {
  const meta = getCityBySlug(city);
  const country = meta?.country ? await countryFor(city) ?? null : await countryFor(city);
  if (!country) return `skip ${city} (no country)`;
  const cityName = meta?.name ?? city;
  const center = meta?.center ?? null;
  const slug = `crd-${city}`;

  if (dry) return `DRY ${city}: company ${slug}, country ${country}, ${CLASSES.length} cars`;

  // 1) company (upsert by slug)
  const { data: existing } = await db.from("companies").select("id").eq("slug", slug).maybeSingle();
  const companyPayload = {
    slug,
    name: "CarRentDesk",
    city,
    country,
    is_representative: true,
    listed_at: new Date().toISOString(),
    onboarding_step: 6,
    invoice_legal_name: "Aspero SIA",
    description: "Verified local rental cars, booked through CarRentDesk.",
    phone: "+37126116364",
    email: "bookings@carrentdesk.com",
    whatsapp: "+37126116364",
    updated_at: new Date().toISOString(),
  };
  let companyId: string;
  if (existing) {
    companyId = existing.id;
    await db.from("companies").update(companyPayload).eq("id", companyId);
  } else {
    const { data, error } = await db.from("companies").insert(companyPayload).select("id").single();
    if (error || !data) throw new Error(`company ${city}: ${error?.message}`);
    companyId = data.id;
  }

  // 2) offer
  const { error: offerErr } = await db.from("company_booking_offers").upsert({
    company_id: companyId,
    pay_cash: true,
    pay_card: true,
    pay_credit_card: false,
    pay_transfer: false,
    credit_card_required: false,
    deposit_pay_cash: true,
    deposit_pay_card: false,
    deposit_returned_when: "When the car is returned",
    unlimited_km: true,
    km_per_day: null,
    extra_km_price: null,
    min_driver_age: 21,
    city_delivery_enabled: true,
    city_delivery_price: 20,
    updated_at: new Date().toISOString(),
  });
  if (offerErr) throw new Error(`offer ${city}: ${offerErr.message}`);

  // 3) insurance (none = basic/included, full = +€10/day)
  await db.from("company_insurance_options").upsert(
    [
      { company_id: companyId, code: "none", label: "Basic", price: 0, price_kind: "per_day", excess: 0 },
      { company_id: companyId, code: "full", label: "Full", price: 10, price_kind: "per_day", excess: 0 },
    ],
    { onConflict: "company_id,code" },
  );

  // 4) locations — rebuild (office for hours + free airports). Safe: rep
  // companies are fresh and nothing external references their locations.
  await db.from("locations").delete().eq("company_id", companyId);
  const officeLat = center?.[0] ?? 0;
  const officeLng = center?.[1] ?? 0;
  const locations: Record<string, unknown>[] = [
    {
      company_id: companyId,
      kind: "office",
      name: "Office",
      address: `${cityName} city centre`,
      lat: officeLat,
      lng: officeLng,
      is_primary: true,
      pickup_allowed: false,
      return_allowed: false,
      opens_at: "08:00",
      closes_at: "20:00",
      iata_code: null,
    },
  ];
  const airports = meta ? cityAirports(meta) : [];
  for (const a of airports) {
    locations.push({
      company_id: companyId,
      kind: "airport",
      iata_code: a.code,
      name: a.name,
      address: a.name,
      lat: a.lat,
      lng: a.lng,
      is_primary: false,
      pickup_allowed: true,
      return_allowed: true,
      delivery_fee: 0,
      opens_at: "08:00",
      closes_at: "20:00",
    });
  }
  const { error: locErr } = await db.from("locations").insert(locations);
  if (locErr) throw new Error(`locations ${city}: ${locErr.message}`);

  // 5) vehicles (insert if missing by model, else update)
  for (const c of CLASSES) {
    const vehiclePayload = {
      company_id: companyId,
      make: c.make,
      model: c.model,
      year: 2023,
      category: c.category,
      seats: c.seats,
      fuel: c.fuel,
      bookable: true,
      status: "available",
      is_representative: true,
      always_available: true,
      rate_1_day: c.daily,
      rate_2_3_day: c.daily,
      rate_4_6_day: c.daily,
      rate_weekly: weeklyPerDay(c.daily),
      rate_monthly: monthlyPerDay(c.daily),
      daily_rate: c.daily,
      deposit_basic: 0,
      deposit_partial: null,
      photo_urls: [images[c.key]],
      updated_at: new Date().toISOString(),
    };
    const { data: car } = await db
      .from("vehicles")
      .select("id")
      .eq("company_id", companyId)
      .eq("model", c.model)
      .maybeSingle();
    if (car) {
      await db.from("vehicles").update(vehiclePayload).eq("id", car.id);
    } else {
      const { error } = await db.from("vehicles").insert(vehiclePayload);
      if (error) throw new Error(`vehicle ${city}/${c.key}: ${error.message}`);
    }
  }

  return `ok   ${city}: ${slug} + ${CLASSES.length} cars (${airports.length} airports)`;
}

async function main() {
  console.log("Uploading class images...");
  const images = dry ? Object.fromEntries(CLASSES.map((c) => [c.key, "(dry)"])) : await uploadImages();

  const cities = await qualifyingCities();
  console.log(`Seeding ${cities.length} cities${dry ? " (DRY RUN)" : ""}...`);

  let okCount = 0;
  for (const city of cities) {
    try {
      const msg = await seedCity(city, images);
      console.log("  " + msg);
      if (msg.startsWith("ok")) okCount++;
    } catch (e) {
      console.error("  FAIL " + city + ": " + (e as Error).message);
    }
  }
  console.log(`\nDone. ${okCount}/${cities.length} cities seeded.`);
  void CITIES;
}

main().then(() => process.exit(0));

import { NextResponse } from "next/server";
import { createAuthServerClient } from "@/lib/supabase/auth-server";
import { createServiceRoleClient } from "@/lib/supabase/server";
import { cityAirports, CITIES, getCityBySlug } from "@/lib/cities";
import { slugify, uniqueSlug } from "@/lib/join/signup-helpers";
import { advanceStep, DRAFT_BRAND, isDraftSlug, pageSlugError } from "@/lib/onboarding";
import { keepStoredPhotoUrls } from "@/lib/vehicle-photos";
import { sendSetupCompleteNotification } from "@/lib/email";

type Db = ReturnType<typeof createServiceRoleClient>;

function money(value: unknown, label: string, required: boolean): number | null {
  if (value == null || (typeof value === "string" && value.trim() === "")) {
    if (required) throw new Error(`${label} is required. Use 0 if it is free.`);
    return null;
  }
  const n = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(n) || n < 0) throw new Error(`${label} must be a number.`);
  return Math.round(n * 100) / 100;
}

function clock(value: unknown, label: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(text)) {
    throw new Error(`${label} must be a 24-hour time, such as 09:00.`);
  }
  return text;
}

async function loadCompany(db: Db, userId: string, companyId: string) {
  const { data: membership } = await db
    .from("company_members")
    .select("role")
    .eq("user_id", userId)
    .eq("company_id", companyId)
    .maybeSingle();
  if (!membership) return null;
  const { data: company } = await db
    .from("companies")
    .select("id, name, slug, city, invoice_legal_name, listed_at, onboarding_step")
    .eq("id", companyId)
    .maybeSingle();
  return company;
}

export async function POST(req: Request) {
  try {
    const authClient = await createAuthServerClient();
    const { data: { user } } = await authClient.auth.getUser();
    if (!user) return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });

    const body = await req.json();
    const companyId = typeof body.companyId === "string" ? body.companyId : "";
    const step = typeof body.step === "string" ? body.step : "";
    const db = createServiceRoleClient();
    const company = await loadCompany(db, user.id, companyId);
    if (!company) return NextResponse.json({ error: "Company not found." }, { status: 404 });

    if (step === "names")      return await saveNames(db, company, body);
    if (step === "office")     return await saveOffice(db, company, body);
    if (step === "places")     return await savePlaces(db, company, body);
    if (step === "offer")      return await saveOffer(db, company, body);
    if (step === "car")        return await saveCar(db, company, body);
    if (step === "live")       return await goLive(db, company);
    if (step === "fleet_size") return await saveFleetSize(db, company.id, body);
    if (step === "software")   return await saveSoftware(db, company.id, body);
    return NextResponse.json({ error: "Unknown setup step." }, { status: 400 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not save this step.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

// ── Step 0: Company details ──────────────────────────────────────────────────

async function saveNames(
  db: Db,
  company: { id: string; slug: string; listed_at: string | null; onboarding_step: number },
  body: Record<string, unknown>,
) {
  const legalName = typeof body.legalName === "string" ? body.legalName.trim() : "";
  const brandName = typeof body.brandName === "string" ? body.brandName.trim() : "";
  const description = typeof body.description === "string" ? body.description.trim() : "";
  const phone = typeof body.phone === "string" ? body.phone.trim() : "";
  const email = typeof body.email === "string" ? body.email.trim() : "";

  if (legalName.length < 2) throw new Error("Enter the legal company name.");
  if (brandName.length < 2 || brandName === DRAFT_BRAND) throw new Error("Enter the brand name customers will see.");
  if (phone.replace(/\D/g, "").length < 8) throw new Error("Enter a phone number.");
  if (!email.includes("@")) throw new Error("Enter an email address.");

  let slug = company.slug;
  if (!company.listed_at) {
    const requested = slugify(brandName);
    const problem = pageSlugError(requested, CITIES.map((c) => c.slug));
    if (problem) throw new Error("Use a brand name with at least 3 letters.");
    const { data: taken } = await db
      .from("companies")
      .select("id")
      .eq("slug", requested)
      .neq("id", company.id)
      .maybeSingle();
    slug = taken ? await uniqueSlug(db, requested) : requested;
  }

  const { error } = await db
    .from("companies")
    .update({
      invoice_legal_name: legalName,
      name: brandName,
      slug,
      description: description || null,
      phone,
      email,
      whatsapp: phone,
      onboarding_step: advanceStep(company.onboarding_step, 1),
      updated_at: new Date().toISOString(),
    })
    .eq("id", company.id);
  if (error) throw new Error("Could not save the company details.");
  return NextResponse.json({ ok: true, slug });
}

// ── Step 1: Office ───────────────────────────────────────────────────────────

async function saveOffice(
  db: Db,
  company: { id: string; onboarding_step: number },
  body: Record<string, unknown>,
) {
  const address = typeof body.address === "string" ? body.address.trim() : "";
  const lat = Number(body.lat);
  const lng = Number(body.lng);
  if (address.length < 4 || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw new Error("Choose the office address from the search results.");
  }

  const alwaysOpen = body.alwaysOpen === true;
  let opensAt = "00:00";
  let closesAt = "23:59";
  if (!alwaysOpen) {
    opensAt = clock(body.opensAt, "Opening time");
    closesAt = clock(body.closesAt, "Closing time");
    if (closesAt <= opensAt) throw new Error("Closing time must be after opening time.");
  }

  const { data: existing } = await db
    .from("locations")
    .select("id")
    .eq("company_id", company.id)
    .eq("is_primary", true)
    .maybeSingle();

  const locationPayload = {
    company_id: company.id,
    kind: "office",
    name: "Office",
    address,
    lat,
    lng,
    is_primary: true,
    pickup_allowed: false,
    return_allowed: false,
    opens_at: opensAt,
    closes_at: closesAt,
    iata_code: null,
  };

  const write = existing
    ? await db.from("locations").update(locationPayload).eq("id", existing.id).eq("company_id", company.id)
    : await db.from("locations").insert(locationPayload);
  if (write.error) throw new Error("Could not save the office.");

  await db
    .from("companies")
    .update({
      address,
      onboarding_step: advanceStep(company.onboarding_step, 2),
      updated_at: new Date().toISOString(),
    })
    .eq("id", company.id);

  return NextResponse.json({ ok: true });
}

// ── Step 2: Pickup options ────────────────────────────────────────────────────

async function savePlaces(
  db: Db,
  company: { id: string; city: string; onboarding_step: number },
  body: Record<string, unknown>,
) {
  const city = getCityBySlug(company.city);
  if (!city) throw new Error("This company has no city.");

  const { data: office } = await db
    .from("locations")
    .select("opens_at, closes_at")
    .eq("company_id", company.id)
    .eq("is_primary", true)
    .maybeSingle();
  if (!office?.opens_at || !office.closes_at) throw new Error("Save the office address first.");

  const officePickup = body.officePickup === true;
  const officeFee = officePickup ? money(body.officeFee, "Office pickup price", true) : null;

  const cityDeliveryEnabled = body.cityDeliveryEnabled === true;
  const cityDeliveryPrice = cityDeliveryEnabled
    ? money(body.cityDeliveryPrice, "City delivery price", true)
    : null;

  const requested = Array.isArray(body.airports) ? body.airports : [];
  const airportOn = requested.some(
    (item) => item && typeof item === "object" && (item as { enabled?: boolean }).enabled === true,
  );

  if (!officePickup && !cityDeliveryEnabled && !airportOn) {
    throw new Error("Enable at least one pickup option.");
  }

  // Update office as a pickup location
  const { error: officePlaceError } = await db
    .from("locations")
    .update({
      pickup_allowed: officePickup,
      return_allowed: officePickup,
      delivery_fee: officeFee,
    })
    .eq("company_id", company.id)
    .eq("is_primary", true);
  if (officePlaceError) throw new Error("Could not save the office pickup option.");

  // Save offer row for city delivery
  const { error: offerError } = await db.from("company_booking_offers").upsert({
    company_id: company.id,
    city_delivery_enabled: cityDeliveryEnabled,
    city_delivery_price: cityDeliveryPrice,
    updated_at: new Date().toISOString(),
  });
  if (offerError) throw new Error("Could not save the pickup options.");

  // Airports
  const catalog = cityAirports(city);
  for (const airport of catalog) {
    const row = requested.find(
      (item) => item && typeof item === "object" && (item as { code?: string }).code === airport.code,
    ) as { enabled?: boolean; fee?: unknown } | undefined;
    const on = row?.enabled === true;
    const fee = on ? money(row?.fee, `${airport.code} price`, true) : null;
    const { data: existing } = await db
      .from("locations")
      .select("id")
      .eq("company_id", company.id)
      .eq("iata_code", airport.code)
      .maybeSingle();
    const payload = {
      company_id: company.id,
      kind: "airport",
      iata_code: airport.code,
      name: airport.name,
      address: airport.name,
      lat: airport.lat,
      lng: airport.lng,
      pickup_allowed: on,
      return_allowed: on,
      delivery_fee: fee,
      opens_at: office.opens_at,
      closes_at: office.closes_at,
      is_primary: false,
    };
    if (!on && !existing) continue;
    const write = existing
      ? await db.from("locations").update(payload).eq("id", existing.id).eq("company_id", company.id)
      : await db.from("locations").insert(payload);
    if (write.error) throw new Error(`Could not save ${airport.code}.`);
  }

  await db
    .from("companies")
    .update({ onboarding_step: advanceStep(company.onboarding_step, 3), updated_at: new Date().toISOString() })
    .eq("id", company.id);
  return NextResponse.json({ ok: true });
}

// ── Step 3: First car (saves individual vehicle) ─────────────────────────────

const VALID_CATEGORIES = [
  "economy", "compact", "midsize", "suv", "van", "electric", "cargo", "luxury", "other",
] as const;
type VehicleCategory = typeof VALID_CATEGORIES[number];
const VALID_FUELS = ["petrol", "diesel", "hybrid", "electric", "lpg"] as const;
type VehicleFuel = typeof VALID_FUELS[number];

async function saveCar(
  db: Db,
  company: { id: string },
  body: Record<string, unknown>,
) {
  const make = typeof body.make === "string" ? body.make.trim() : "";
  const model = typeof body.model === "string" ? body.model.trim() : "";
  const plate = typeof body.plate === "string" ? body.plate.trim().toUpperCase() : "";
  const year = Number(body.year);
  const categoryRaw = typeof body.category === "string" ? body.category : "economy";
  const category: VehicleCategory = VALID_CATEGORIES.includes(categoryRaw as VehicleCategory)
    ? (categoryRaw as VehicleCategory)
    : "economy";
  const alwaysAvailable = body.alwaysAvailable === true;
  const transmission = body.transmission === "automatic" || body.transmission === "manual" ? body.transmission : null;
  const fuel = VALID_FUELS.includes(body.fuel as VehicleFuel) ? (body.fuel as VehicleFuel) : null;
  const seats = Number(body.seats);

  if (make.length < 1 || model.length < 1) throw new Error("Enter the make and model.");
  if (!Number.isInteger(year) || year < 1980 || year > new Date().getFullYear() + 1) {
    throw new Error("Enter the car year.");
  }
  if (!transmission) throw new Error("Choose automatic or manual gearbox.");
  if (!fuel) throw new Error("Choose the fuel type.");
  if (!Number.isInteger(seats) || seats < 1 || seats > 20) throw new Error("Enter the number of seats.");
  // plate is optional — no minimum length check

  const rate1 = money(body.rate1Day, "Daily price", true);
  if (rate1 == null || rate1 <= 0) throw new Error("Enter the daily rental price.");
  const depositBasic = money(body.depositBasic, "Deposit amount", true);
  if (depositBasic == null) throw new Error("Enter the deposit amount.");

  const rateWeekly = money(body.rateWeekly, "Weekly price", false);
  const rateMonthly = money(body.rateMonthly, "Monthly price", false);

  // Per-car full insurance (optional)
  const fullInsuranceEnabled = body.fullInsuranceEnabled === true;
  const fullInsurancePrice = fullInsuranceEnabled
    ? money(body.fullInsurancePrice, "Full insurance price per day", true)
    : null;

  // Only photos hosted in our own Supabase storage are allowed. External
  // links (e.g. a rental's own website) render blank on the booking page,
  // so they are rejected here. See src/lib/vehicle-photos.ts.
  const photoUrls = keepStoredPhotoUrls(body.photoUrls, 8);
  if (photoUrls.length < 1) throw new Error("Add at least one photo of the car.");

  const { data, error } = await db
    .from("vehicles")
    .insert({
      company_id: company.id,
      make,
      model,
      year,
      plate: plate || null,
      category,
      transmission,
      fuel,
      seats,
      bookable: true,
      status: "available",
      rate_1_day: rate1,
      rate_2_3_day: null,
      rate_4_6_day: null,
      rate_weekly: rateWeekly,
      rate_monthly: rateMonthly,
      daily_rate: rate1,
      deposit_basic: depositBasic,
      deposit_partial: null,
      photo_urls: photoUrls,
      always_available: alwaysAvailable,
    })
    .select("id, make, model, year, plate, category")
    .single();
  if (error || !data) {
    const duplicate =
      (error?.message ?? "").toLowerCase().includes("duplicate") ||
      (error?.message ?? "").toLowerCase().includes("unique");
    throw new Error(duplicate ? "That plate is already on another car." : "Could not add the car.");
  }

  // Save per-car insurance options
  const basicIns = {
    company_id: company.id,
    code: "none" as const,
    label: "Basic",
    price: 0,
    price_kind: "per_day",
    excess: 0,
  };
  await db.from("company_insurance_options").upsert(basicIns, { onConflict: "company_id,code" });

  if (fullInsuranceEnabled && fullInsurancePrice != null) {
    await db.from("company_insurance_options").upsert(
      { company_id: company.id, code: "full" as const, label: "Full", price: fullInsurancePrice, price_kind: "per_day", excess: 0 },
      { onConflict: "company_id,code" },
    );
  }

  return NextResponse.json({ ok: true, car: { ...data, ready: true } });
}

// ── Step 3 (continued): Payment options + insurance ──────────────────────────

async function saveOffer(
  db: Db,
  company: { id: string; onboarding_step: number },
  body: Record<string, unknown>,
) {
  const payCash = body.payCash === true;
  const payCard = body.payCard === true;         // debit card
  const payCreditCard = body.payCreditCard === true; // credit card
  if (!payCash && !payCard && !payCreditCard) {
    throw new Error("Choose at least one way the customer can pay at pickup.");
  }

  const depositCash = body.depositCash === true;
  const depositCard = body.depositCard === true;
  if (!depositCash && !depositCard) {
    throw new Error("Choose how the deposit is taken — cash or credit card.");
  }
  const creditCardRequired = depositCard; // credit card pre-auth for deposit

  const readyCount = await countReadyCars(db, company.id);
  if (readyCount < 1) throw new Error("Add at least one car with a price, a deposit, and a photo first.");

  // Upsert booking offer
  const { error: offerError } = await db.from("company_booking_offers").upsert({
    company_id: company.id,
    pay_cash: payCash,
    pay_card: payCard,
    pay_credit_card: payCreditCard,
    pay_transfer: false,
    credit_card_required: creditCardRequired,
    deposit_pay_cash: depositCash,
    deposit_pay_card: depositCard,
    deposit_returned_when: "When the car is returned",
    unlimited_km: true,
    km_per_day: null,
    extra_km_price: null,
    min_driver_age: 21,
    updated_at: new Date().toISOString(),
  });
  if (offerError) throw new Error("Could not save the payment options.");

  await db
    .from("companies")
    .update({ onboarding_step: advanceStep(company.onboarding_step, 5), updated_at: new Date().toISOString() })
    .eq("id", company.id);
  return NextResponse.json({ ok: true });
}

// ── Step 4: Go live ───────────────────────────────────────────────────────────

async function goLive(
  db: Db,
  company: {
    id: string;
    name: string;
    slug: string;
    invoice_legal_name: string | null;
    listed_at: string | null;
    onboarding_step: number;
  },
) {
  if (company.listed_at) return NextResponse.json({ ok: true, listed: true });
  if (!company.invoice_legal_name || company.name === DRAFT_BRAND || isDraftSlug(company.slug)) {
    throw new Error("Save the company details first.");
  }
  const { data: office } = await db
    .from("locations")
    .select("id")
    .eq("company_id", company.id)
    .eq("is_primary", true)
    .maybeSingle();
  if (!office) throw new Error("Save the office address first.");
  if (company.onboarding_step < 5) throw new Error("Complete all setup steps before going live.");
  if ((await countReadyCars(db, company.id)) < 3) throw new Error("Add at least 3 cars with a price, a deposit, and a photo each.");

  const { error } = await db
    .from("companies")
    .update({
      listed_at: new Date().toISOString(),
      onboarding_step: 6,
      updated_at: new Date().toISOString(),
    })
    .eq("id", company.id);
  if (error) throw new Error("Could not publish the rental.");

  try {
    await notifySetupComplete(db, company.id);
  } catch (err) {
    console.error("[setup/live] owner notification failed:", err);
  }
  return NextResponse.json({ ok: true, listed: true });
}

const FLEET_LABELS: [number, string][] = [
  [50, "50+ cars"], [31, "31–50 cars"], [16, "16–30 cars"], [6, "6–15 cars"], [1, "1–5 cars"],
];

function euro(value: number | string | null) {
  if (value == null) return null;
  const n = Number(value);
  return n === 0 ? "free" : `€${n % 1 === 0 ? n : n.toFixed(2)}`;
}

async function notifySetupComplete(db: Db, companyId: string) {
  const [{ data: c }, { data: places }, { data: offer }, { data: insurance }, { data: cars }] = await Promise.all([
    db.from("companies")
      .select("name, slug, invoice_legal_name, description, contact_person, email, phone, website, city, city_name, country, country_name, fleet_size, management_software")
      .eq("id", companyId)
      .single(),
    db.from("locations")
      .select("kind, name, iata_code, address, is_primary, pickup_allowed, delivery_fee, opens_at, closes_at")
      .eq("company_id", companyId),
    db.from("company_booking_offers")
      .select("pay_cash, pay_card, pay_credit_card, deposit_pay_cash, deposit_pay_card, city_delivery_enabled, city_delivery_price")
      .eq("company_id", companyId)
      .maybeSingle(),
    db.from("company_insurance_options")
      .select("price")
      .eq("company_id", companyId)
      .eq("code", "full")
      .maybeSingle(),
    db.from("vehicles")
      .select("make, model, year, category, rate_1_day, rate_weekly, rate_monthly, deposit_basic, photo_urls")
      .eq("company_id", companyId)
      .neq("status", "retired")
      .order("created_at"),
  ]);
  if (!c) return;

  const city = getCityBySlug(c.city);
  const office = (places ?? []).find((p) => p.is_primary);
  const hours = (o: { opens_at: string | null; closes_at: string | null }) => {
    const opens = o.opens_at?.slice(0, 5) ?? "?";
    const closes = o.closes_at?.slice(0, 5) ?? "?";
    return opens === "00:00" && closes === "23:59" ? "24/7" : `${opens}–${closes}`;
  };

  const pickupPlaces = (places ?? [])
    .filter((p) => !p.is_primary && p.pickup_allowed)
    .map((p) => {
      const label = p.name ?? p.address ?? p.kind;
      const code = p.iata_code && !label.includes(p.iata_code) ? ` (${p.iata_code})` : "";
      return `${label}${code}: ${euro(p.delivery_fee) ?? "price not set"}`;
    });
  if (offer?.city_delivery_enabled) pickupPlaces.push(`City delivery: ${euro(offer.city_delivery_price) ?? "price not set"}`);

  const payment = offer
    ? [offer.pay_cash && "cash", offer.pay_card && "debit card", offer.pay_credit_card && "credit card"].filter(Boolean).join(", ")
    : null;
  const deposit = offer
    ? [offer.deposit_pay_cash && "cash", offer.deposit_pay_card && "credit card"].filter(Boolean).join(", ")
    : null;

  const carLines = (cars ?? []).map((v) => {
    const extra = [
      v.rate_weekly != null && `week ${euro(v.rate_weekly)}`,
      v.rate_monthly != null && `month ${euro(v.rate_monthly)}`,
    ].filter(Boolean).join(", ");
    return `${v.make} ${v.model} ${v.year ?? ""} (${v.category}): ${euro(v.rate_1_day) ?? "?"}/day` +
      `${extra ? `, ${extra}` : ""}, deposit ${euro(v.deposit_basic) ?? "?"}, ${(v.photo_urls ?? []).length} photo(s)`;
  });

  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "https://carrentdesk.com";
  await sendSetupCompleteNotification({
    brandName: c.name,
    legalName: c.invoice_legal_name,
    description: c.description,
    contactPerson: c.contact_person,
    email: c.email,
    phone: c.phone,
    website: c.website,
    city: c.city_name ?? city?.name ?? c.city,
    country: c.country_name ?? city?.country ?? c.country,
    fleetSize: c.fleet_size ? FLEET_LABELS.find(([min]) => c.fleet_size! >= min)?.[1] ?? null : null,
    software: c.management_software,
    office: office
      ? {
          address: office.address ?? "—",
          hours: hours(office),
          pickup: office.pickup_allowed ? euro(office.delivery_fee) ?? "yes" : "no",
        }
      : null,
    pickupPlaces,
    payment: payment || null,
    deposit: deposit || null,
    fullInsurance: insurance ? `${euro(insurance.price)}/day` : "not offered",
    cars: carLines,
    listingUrl: `${siteUrl}/c/${c.slug}`,
    adminUrl: `${siteUrl}/admin/pipeline`,
  });
}

async function saveFleetSize(db: Db, companyId: string, body: Record<string, unknown>) {
  const min = typeof body.fleetMin === "number" ? body.fleetMin : null;
  const max = typeof body.fleetMax === "number" ? body.fleetMax : null;
  if (min === null) return NextResponse.json({ ok: true });
  await db.from("companies").update({
    fleet_size: min,
    updated_at: new Date().toISOString(),
  }).eq("id", companyId);
  void max; // max stored as fleet_size range if schema supports it; using min for now
  return NextResponse.json({ ok: true });
}

async function saveSoftware(db: Db, companyId: string, body: Record<string, unknown>) {
  const software = typeof body.software === "string" ? body.software.trim().slice(0, 80) : "";
  if (!software) return NextResponse.json({ ok: true });
  await db.from("companies").update({
    management_software: software,
    updated_at: new Date().toISOString(),
  }).eq("id", companyId);
  return NextResponse.json({ ok: true });
}

async function countReadyCars(db: Db, companyId: string) {
  const { data } = await db
    .from("vehicles")
    .select("id, photo_urls")
    .eq("company_id", companyId)
    .neq("status", "retired")
    .not("rate_1_day", "is", null)
    .not("deposit_basic", "is", null)
    .limit(20);
  return (data ?? []).filter((car) => (car.photo_urls?.length ?? 0) > 0).length;
}

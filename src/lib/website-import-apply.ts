/**
 * Writes a reviewed website-import draft into an operator's account.
 *
 * Fills blanks only: nothing the operator already entered is overwritten.
 * Paid options (airport / city delivery, full insurance) are only switched on
 * when the website states a price or says they are free — a €0 Full option
 * would waive the deposit for free.
 */

import "server-only";
import { randomUUID } from "node:crypto";
import type { createServiceRoleClient } from "@/lib/supabase/server";
import { cityAirports, CITIES, getCityBySlug, type City } from "@/lib/cities";
import { haversineKm } from "@/lib/geo";
import { slugify, uniqueSlug } from "@/lib/join/signup-helpers";
import { advanceStep, DRAFT_BRAND, isDraftSlug, pageSlugError } from "@/lib/onboarding";
import { VEHICLE_PHOTOS_BUCKET } from "@/lib/vehicle-photos";
import {
  assertPublicUrl,
  CAR_CATEGORIES,
  CAR_FUELS,
  CAR_TRANSMISSIONS,
  WebsiteImportError,
  type DraftCar,
  type PaidOption,
  type WebsiteDraft,
} from "@/lib/website-import";

export type Db = ReturnType<typeof createServiceRoleClient>;

export type ImportCompany = {
  id: string;
  name: string;
  slug: string;
  city: string;
  invoice_legal_name: string | null;
  description: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  listed_at: string | null;
  onboarding_step: number;
};

export const IMPORT_COMPANY_COLUMNS =
  "id, name, slug, city, invoice_legal_name, description, phone, email, website, listed_at, onboarding_step";

export type ImportResult = {
  carsAdded: number;
  carsUpdated: number;
  photosAdded: number;
  officeAdded: boolean;
  skipped: string[];
  warnings: string[];
};

// ── Draft sanitising (the draft round-trips through the browser) ────────────

const str = (v: unknown, max = 300) =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
const bool = (v: unknown) => (typeof v === "boolean" ? v : null);
const num = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v * 100) / 100 : null;
const int = (v: unknown) => (typeof v === "number" && Number.isInteger(v) ? v : null);
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" ? (v as Record<string, unknown>) : {};

function paid(v: unknown): PaidOption {
  const o = obj(v);
  return { offered: o.offered === true, fee: num(o.fee), free: o.free === true };
}

export function sanitizeDraft(raw: unknown): WebsiteDraft {
  const d = obj(raw);
  const c = obj(d.company);
  const p = obj(d.pickup);
  const pay = obj(d.payment);
  const ins = obj(d.fullInsurance);
  const cars = (Array.isArray(d.cars) ? d.cars : []).slice(0, 40).map((x): DraftCar | null => {
    const car = obj(x);
    const make = str(car.make, 40);
    const model = str(car.model, 60);
    if (!make || !model) return null;
    return {
      make,
      model,
      year: int(car.year),
      category: CAR_CATEGORIES.find((k) => k === car.category) ?? "other",
      fuel: CAR_FUELS.find((k) => k === car.fuel) ?? null,
      seats: int(car.seats),
      transmission: CAR_TRANSMISSIONS.find((k) => k === car.transmission) ?? null,
      dailyPrice: num(car.dailyPrice),
      weeklyPrice: num(car.weeklyPrice),
      monthlyPrice: num(car.monthlyPrice),
      deposit: num(car.deposit),
      currency: str(car.currency, 3),
      photoUrls: (Array.isArray(car.photoUrls) ? car.photoUrls : [])
        .filter((u): u is string => typeof u === "string" && /^https?:\/\//.test(u))
        .slice(0, 4),
    };
  });
  return {
    homepage: str(d.homepage, 300) ?? "",
    company: {
      brandName: str(c.brandName, 80),
      legalName: str(c.legalName, 120),
      description: str(c.description, 280),
      phone: str(c.phone, 40),
      email: str(c.email, 120),
      address: str(c.address, 200),
      alwaysOpen: bool(c.alwaysOpen),
      opensAt: str(c.opensAt, 5),
      closesAt: str(c.closesAt, 5),
    },
    pickup: {
      officePickup: p.officePickup !== false,
      airportDelivery: paid(p.airportDelivery),
      cityDelivery: paid(p.cityDelivery),
    },
    payment: {
      cash: bool(pay.cash),
      debitCard: bool(pay.debitCard),
      creditCard: bool(pay.creditCard),
      depositCash: bool(pay.depositCash),
      depositCard: bool(pay.depositCard),
      minDriverAge: int(pay.minDriverAge),
    },
    fullInsurance: {
      offered: ins.offered === true,
      pricePerDay: num(ins.pricePerDay),
      noDeposit: ins.noDeposit === true,
    },
    cars: cars.filter((x): x is DraftCar => x != null),
    notes: [],
    pagesRead: [],
  };
}

// ── Apply ───────────────────────────────────────────────────────────────────

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A paid option is only switched on when its price is known (or it is stated as free). */
const priceOf = (o: PaidOption): number | null => (!o.offered ? null : o.free ? 0 : o.fee);

export async function applyWebsiteDraft(
  db: Db,
  company: ImportCompany,
  draft: WebsiteDraft,
): Promise<ImportResult> {
  const city = getCityBySlug(company.city) ?? null;
  const warnings: string[] = [];
  const c = draft.company;

  // Company details
  const update: {
    name?: string;
    slug?: string;
    invoice_legal_name?: string;
    description?: string;
    phone?: string;
    whatsapp?: string;
    email?: string;
    website?: string;
    updated_at?: string;
  } = {};
  const isDraftName = !company.name || company.name === DRAFT_BRAND;
  if (isDraftName && c.brandName && c.brandName.length >= 2) {
    update.name = c.brandName;
    if (!company.listed_at) {
      const requested = slugify(c.brandName);
      if (!pageSlugError(requested, CITIES.map((x) => x.slug))) {
        const { data: taken } = await db
          .from("companies").select("id").eq("slug", requested).neq("id", company.id).maybeSingle();
        update.slug = taken ? await uniqueSlug(db, requested) : requested;
      }
    }
  }
  if (!company.invoice_legal_name && c.legalName) update.invoice_legal_name = c.legalName;
  if (!company.description && c.description) update.description = c.description;
  if (!company.phone && c.phone && c.phone.replace(/\D/g, "").length >= 8) {
    update.phone = c.phone;
    update.whatsapp = c.phone;
  }
  if (!company.email && c.email?.includes("@")) update.email = c.email;
  if (!company.website && draft.homepage) update.website = draft.homepage;
  if (Object.keys(update).length) {
    update.updated_at = new Date().toISOString();
    const { error } = await db.from("companies").update(update).eq("id", company.id);
    if (error) throw new WebsiteImportError("Could not save the company details.");
  }

  // Office
  const { data: existingOffice } = await db
    .from("locations").select("id").eq("company_id", company.id).eq("is_primary", true).maybeSingle();
  let officeAdded = false;
  if (!existingOffice && c.address) {
    const hit = await geocode(c.address, city);
    if (hit) {
      const alwaysOpen = c.alwaysOpen === true;
      const statedHours =
        c.opensAt && c.closesAt && CLOCK.test(c.opensAt) && CLOCK.test(c.closesAt) && c.closesAt > c.opensAt;
      const hours = alwaysOpen
        ? { opens_at: "00:00", closes_at: "23:59" }
        : statedHours
          ? { opens_at: c.opensAt!, closes_at: c.closesAt! }
          : { opens_at: "09:00", closes_at: "18:00" };
      if (!alwaysOpen && !statedHours) {
        warnings.push("Office hours were not on the website — set to 09:00–18:00. Please check.");
      }
      const { error } = await db.from("locations").insert({
        company_id: company.id,
        kind: "office",
        name: "Office",
        address: hit.label,
        lat: hit.lat,
        lng: hit.lng,
        is_primary: true,
        pickup_allowed: draft.pickup.officePickup,
        return_allowed: draft.pickup.officePickup,
        delivery_fee: draft.pickup.officePickup ? 0 : null,
        iata_code: null,
        ...hours,
      });
      if (!error) {
        officeAdded = true;
        await db.from("companies").update({ address: hit.label }).eq("id", company.id);
      }
    } else {
      warnings.push("We could not place the office address on the map — please add it in the Office step.");
    }
  }

  // Airport delivery (main airport of the city), only with a known price
  const airportFee = priceOf(draft.pickup.airportDelivery);
  const airport = city ? cityAirports(city)[0] : undefined;
  if (airport && airportFee != null) {
    const { data: office } = await db
      .from("locations").select("opens_at, closes_at").eq("company_id", company.id).eq("is_primary", true).maybeSingle();
    const { data: existing } = await db
      .from("locations").select("id").eq("company_id", company.id).eq("iata_code", airport.code).maybeSingle();
    if (!existing && office) {
      await db.from("locations").insert({
        company_id: company.id,
        kind: "airport",
        iata_code: airport.code,
        name: airport.name,
        address: airport.name,
        lat: airport.lat,
        lng: airport.lng,
        pickup_allowed: true,
        return_allowed: true,
        delivery_fee: airportFee,
        opens_at: office.opens_at,
        closes_at: office.closes_at,
        is_primary: false,
      });
    }
  } else if (draft.pickup.airportDelivery.offered) {
    warnings.push("The website mentions airport delivery but no price — add it in Pickup options.");
  }

  // Booking offer: payment rules + city delivery
  const { data: offer } = await db
    .from("company_booking_offers").select("company_id, city_delivery_enabled").eq("company_id", company.id).maybeSingle();
  const pay = draft.payment;
  const paymentStated =
    (pay.cash === true || pay.debitCard === true || pay.creditCard === true) &&
    (pay.depositCash === true || pay.depositCard === true);
  const cityFee = priceOf(draft.pickup.cityDelivery);
  const offerPatch: Record<string, unknown> = {};
  if (company.onboarding_step < 5 && paymentStated) {
    Object.assign(offerPatch, {
      pay_cash: pay.cash === true,
      pay_card: pay.debitCard === true,
      pay_credit_card: pay.creditCard === true,
      pay_transfer: false,
      deposit_pay_cash: pay.depositCash === true,
      deposit_pay_card: pay.depositCard === true,
      credit_card_required: pay.depositCard === true,
      deposit_returned_when: "When the car is returned",
      unlimited_km: true,
      min_driver_age: pay.minDriverAge ?? 21,
    });
  }
  if (!offer?.city_delivery_enabled && cityFee != null) {
    offerPatch.city_delivery_enabled = true;
    offerPatch.city_delivery_price = cityFee;
  } else if (draft.pickup.cityDelivery.offered && cityFee == null) {
    warnings.push("The website mentions hotel/city delivery but no price — add it in Pickup options.");
  }
  if (Object.keys(offerPatch).length) {
    await db.from("company_booking_offers").upsert({
      company_id: company.id,
      ...offerPatch,
      updated_at: new Date().toISOString(),
    });
  }

  // Insurance: Basic always; Full only with a real price
  await db.from("company_insurance_options").upsert(
    { company_id: company.id, code: "none", label: "Basic", price: 0, price_kind: "per_day", excess: 0 },
    { onConflict: "company_id,code", ignoreDuplicates: true },
  );
  const fullPrice = draft.fullInsurance.offered ? draft.fullInsurance.pricePerDay : null;
  if (fullPrice != null && fullPrice > 0) {
    await db.from("company_insurance_options").upsert(
      { company_id: company.id, code: "full", label: "Full", price: fullPrice, price_kind: "per_day", excess: 0 },
      { onConflict: "company_id,code", ignoreDuplicates: true },
    );
  } else if (draft.fullInsurance.offered) {
    warnings.push("The website mentions full insurance but no daily price — add it so customers can choose it.");
  }

  // Cars
  const { data: existingCars } = await db
    .from("vehicles")
    .select("id, make, model, transmission, rate_1_day, rate_weekly, rate_monthly, deposit_basic, photo_urls")
    .eq("company_id", company.id)
    .neq("status", "retired");
  const fleet = new Map<string, NonNullable<typeof existingCars>>();
  for (const v of existingCars ?? []) {
    const key = `${v.make} ${v.model}`.toLowerCase();
    fleet.set(key, [...(fleet.get(key) ?? []), v]);
  }
  const thisYear = new Date().getFullYear();
  let carsAdded = 0;
  let carsUpdated = 0;
  let photosAdded = 0;
  let noYear = 0;
  let noGearbox = 0;
  const skipped: string[] = [];

  for (const car of draft.cars) {
    const label = `${car.make} ${car.model}`;
    const key = label.toLowerCase();
    const same = fleet.get(key) ?? [];
    // Cars already entered by hand without a price get filled in; priced cars are left alone.
    const unpriced = same.filter((v) => v.rate_1_day == null);
    if (same.length > 0 && unpriced.length === 0) { skipped.push(`${label} (already in your fleet)`); continue; }
    if (car.dailyPrice == null || car.dailyPrice <= 0) { skipped.push(`${label} (no price on the website)`); continue; }
    if (car.currency && car.currency !== "EUR") { skipped.push(`${label} (price in ${car.currency}, not EUR)`); continue; }

    if (unpriced.length > 0) {
      const needPhotos = unpriced.some((v) => (v.photo_urls?.length ?? 0) === 0);
      const photoUrls = needPhotos
        ? (
            await Promise.all(car.photoUrls.map((url) => storePhoto(db, company.id, unpriced[0].id, url)))
          ).filter((u): u is string => u != null)
        : [];
      let updated = 0;
      for (const v of unpriced) {
        const { error } = await db.from("vehicles").update({
          rate_1_day: car.dailyPrice,
          daily_rate: car.dailyPrice,
          rate_weekly: v.rate_weekly ?? car.weeklyPrice,
          rate_monthly: v.rate_monthly ?? car.monthlyPrice,
          deposit_basic: v.deposit_basic ?? car.deposit,
          transmission: v.transmission ?? car.transmission,
          ...((v.photo_urls?.length ?? 0) === 0 ? { photo_urls: photoUrls } : {}),
          bookable: true,
          updated_at: new Date().toISOString(),
        }).eq("id", v.id);
        if (!error) {
          updated += 1;
          v.rate_1_day = car.dailyPrice;
        }
      }
      if (updated === 0) { skipped.push(`${label} (could not be saved)`); continue; }
      carsUpdated += updated;
      photosAdded += photoUrls.length;
      if (needPhotos && photoUrls.length === 0) warnings.push(`${label}: no photo found — add one in your fleet.`);
      if (car.deposit == null && unpriced.some((v) => v.deposit_basic == null)) {
        warnings.push(`${label}: no deposit on the website — add it in your fleet.`);
      }
      continue;
    }

    const vehicleId = randomUUID();
    const photoUrls = (
      await Promise.all(car.photoUrls.map((url) => storePhoto(db, company.id, vehicleId, url)))
    ).filter((u): u is string => u != null);
    const { error } = await db.from("vehicles").insert({
      id: vehicleId,
      company_id: company.id,
      make: car.make,
      model: car.model,
      year: car.year && car.year >= 1980 && car.year <= thisYear + 1 ? car.year : thisYear - 2,
      category: car.category,
      fuel: car.fuel,
      seats: car.seats,
      transmission: car.transmission,
      bookable: true,
      status: "available",
      rate_1_day: car.dailyPrice,
      rate_2_3_day: null,
      rate_4_6_day: null,
      rate_weekly: car.weeklyPrice,
      rate_monthly: car.monthlyPrice,
      daily_rate: car.dailyPrice,
      deposit_basic: car.deposit,
      deposit_partial: null,
      photo_urls: photoUrls,
      always_available: false,
    });
    if (error) { skipped.push(`${label} (could not be saved)`); continue; }
    fleet.set(key, [{
      id: vehicleId, make: car.make, model: car.model, transmission: car.transmission, rate_1_day: car.dailyPrice,
      rate_weekly: car.weeklyPrice, rate_monthly: car.monthlyPrice, deposit_basic: car.deposit, photo_urls: photoUrls,
    }]);
    carsAdded += 1;
    photosAdded += photoUrls.length;
    if (photoUrls.length === 0) warnings.push(`${label}: no photo found — add one in your fleet.`);
    if (car.deposit == null) warnings.push(`${label}: no deposit on the website — add it in your fleet.`);
    if (!car.year) noYear += 1;
    if (!car.transmission) noGearbox += 1;
  }
  if (noGearbox > 0) {
    warnings.push(
      `Automatic or manual wasn't on the website for ${noGearbox} ${noGearbox === 1 ? "car" : "cars"} — please set the gearbox in your fleet.`,
    );
  }
  if (noYear > 0) {
    warnings.push(
      `The car year wasn't on the website for ${noYear} ${noYear === 1 ? "car" : "cars"} — set to ${thisYear - 2}. Please check in your fleet.`,
    );
  }

  // Advance the wizard to the first step that still needs the operator
  const reached = await completedStep(db, company.id);
  await db
    .from("companies")
    .update({ onboarding_step: advanceStep(company.onboarding_step, reached) })
    .eq("id", company.id);

  return { carsAdded, carsUpdated, photosAdded, officeAdded, skipped, warnings: [...new Set(warnings)] };
}

async function completedStep(db: Db, companyId: string): Promise<number> {
  const [{ data: company }, { data: places }, { data: offer }, { data: cars }] = await Promise.all([
    db.from("companies").select("name, slug, invoice_legal_name, phone, email").eq("id", companyId).maybeSingle(),
    db.from("locations").select("is_primary, opens_at, closes_at, pickup_allowed").eq("company_id", companyId),
    db.from("company_booking_offers")
      .select("pay_cash, pay_card, pay_credit_card, deposit_pay_cash, deposit_pay_card, city_delivery_enabled")
      .eq("company_id", companyId).maybeSingle(),
    db.from("vehicles").select("photo_urls").eq("company_id", companyId).neq("status", "retired")
      .not("rate_1_day", "is", null).not("deposit_basic", "is", null),
  ]);
  const namesDone = Boolean(
    company?.invoice_legal_name && company.name !== DRAFT_BRAND && !isDraftSlug(company.slug ?? "") &&
      company.phone && company.email,
  );
  if (!namesDone) return 0;
  const office = (places ?? []).find((p) => p.is_primary);
  if (!office?.opens_at || !office.closes_at) return 1;
  const pickupDone = (places ?? []).some((p) => p.pickup_allowed) || Boolean(offer?.city_delivery_enabled);
  if (!pickupDone) return 2;
  const readyCars = (cars ?? []).filter((v) => (v.photo_urls?.length ?? 0) > 0).length;
  const paymentDone =
    Boolean(offer?.pay_cash || offer?.pay_card || offer?.pay_credit_card) &&
    Boolean(offer?.deposit_pay_cash || offer?.deposit_pay_card);
  return readyCars >= 1 && paymentDone ? 5 : 3;
}

/** Street-type prefixes and postcodes that the free geocoder fails on ("ul. Sava Radulov 15, 9002 Varna"). */
const STREET_PREFIX =
  /\b(ul|ulitsa|ulica|str|st|bul|blvd|bulevard|bulevardi|rr|rruga|iela|g|gatve|via|calle|c\/|rua|av|avenida|odos|odós)\.?\s+/gi;

function addressVariants(address: string, city: City | null): string[] {
  const noPostcode = address.replace(/\b\d{4,6}\b/g, " ").replace(/\s*,\s*,/g, ",");
  const cleaned = noPostcode.replace(STREET_PREFIX, "").replace(/\s+/g, " ").replace(/^[\s,]+|[\s,]+$/g, "");
  const streetOnly = cleaned.split(",")[0]?.trim();
  return [
    ...new Set([
      address,
      cleaned,
      streetOnly && city ? `${streetOnly}, ${city.name}` : "",
    ]),
  ].filter((q) => q.length >= 4);
}

async function geocode(address: string, city: City | null): Promise<{ label: string; lat: number; lng: number } | null> {
  for (const q of addressVariants(address, city)) {
    const hit = await geocodeOnce(q, city);
    if (hit) return { ...hit, label: address };
  }
  return null;
}

async function geocodeOnce(address: string, city: City | null): Promise<{ label: string; lat: number; lng: number } | null> {
  const photon = new URL("https://photon.komoot.io/api/");
  photon.searchParams.set("q", address);
  photon.searchParams.set("limit", "5");
  photon.searchParams.set("lang", "en");
  if (city) {
    photon.searchParams.set("lat", String(city.center[0]));
    photon.searchParams.set("lon", String(city.center[1]));
  }
  try {
    const res = await fetch(photon, {
      headers: { "User-Agent": "CarRentDesk (https://carrentdesk.com)" },
      signal: AbortSignal.timeout(8_000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const payload = (await res.json()) as {
      features?: { geometry?: { coordinates?: [number, number] }; properties?: { countrycode?: string } }[];
    };
    const country = city?.countryCode.toLowerCase();
    const hit = (payload.features ?? []).find((f) => {
      const coords = f.geometry?.coordinates;
      if (!coords || (country && f.properties?.countrycode?.toLowerCase() !== country)) return false;
      return !city || haversineKm({ lat: coords[1], lng: coords[0] }, { lat: city.center[0], lng: city.center[1] }) <= 60;
    });
    const coords = hit?.geometry?.coordinates;
    return coords ? { label: address, lng: coords[0], lat: coords[1] } : null;
  } catch {
    return null;
  }
}

const IMAGE_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
};

/** Copies a photo from the rental's website into our own storage (external links render blank). */
async function storePhoto(db: Db, companyId: string, vehicleId: string, raw: string): Promise<string | null> {
  try {
    const url = await assertPublicUrl(raw);
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; CarRentDeskImporter/1.0)" },
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    const ext = IMAGE_EXT[type];
    if (!ext) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 4_000 || buf.length > 8_000_000) return null;
    const path = `${companyId}/${vehicleId}/${randomUUID()}.${ext}`;
    const { error } = await db.storage.from(VEHICLE_PHOTOS_BUCKET).upload(path, buf, {
      contentType: type,
      upsert: false,
    });
    if (error) return null;
    return db.storage.from(VEHICLE_PHOTOS_BUCKET).getPublicUrl(path).data.publicUrl;
  } catch {
    return null;
  }
}

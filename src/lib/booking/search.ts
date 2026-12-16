import "server-only";
import { createServiceRoleClient } from "@/lib/supabase/server";
import { isVehicleBlocked, type BlockingBooking } from "@/lib/booking/availability";
import { platformFee, quoteForDates, rentalDays, roundMoney } from "@/lib/booking/platform-fee";
import { CITY_PLACE_ID, rateForDays, sortInsurance, type CappedPrice, type FuelPolicy, type InsuranceCode, type OfferPlace, type PlaceKind, type PriceKind, type PublicOffer, type VehicleRates } from "@/lib/booking/offer";
import { PILOT_CITY_SLUG, PILOT_COMPANY_SLUG } from "@/lib/booking/pilot";
import {
  REPRESENTATIVE_MIN_NOTICE_HOURS,
  getLiveBookingSettings,
  representativeNoticeMet,
  representativeVisible,
} from "@/lib/booking/live-mode";
import { getCityBySlug } from "@/lib/cities";
import { timeZoneFor } from "@/lib/booking/time-zone";
import type { AvailableCarsResult, PublicBookableCar } from "@/lib/booking/public-types";
import { isRenteonCompany, quoteExternalCompany, renteonOffer, type ExternalCompany } from "@/lib/renteon/live";
import type { RenteonAvailability } from "@/lib/renteon/types";

export { PILOT_CITY_SLUG, PILOT_COMPANY_SLUG };
export type { AvailableCarsResult, PublicBookableCar };

export class BookingSearchError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "BookingSearchError";
  }
}

function parseInstant(value: string, label: string): Date {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) {
    throw new BookingSearchError(`Invalid ${label} datetime.`, 400);
  }
  return d;
}

type VehicleRow = {
  id: string;
  make: string;
  model: string;
  year: number;
  seats: number | null;
  doors: number | null;
  fuel: string | null;
  transmission: string | null;
  category: string;
  photo_urls: string[] | null;
  daily_rate: number | string | null;
  rate_1_day: number | string | null;
  rate_2_3_day: number | string | null;
  rate_4_6_day: number | string | null;
  rate_weekly: number | string | null;
  rate_monthly: number | string | null;
  deposit_basic: number | string | null;
  deposit_partial: number | string | null;
  always_available: boolean | null;
  status: string;
  is_representative: boolean | null;
  external_category: string | null;
};

const VEHICLE_COLUMNS = "id, make, model, year, seats, doors, fuel, transmission, category, photo_urls, daily_rate, rate_1_day, rate_2_3_day, rate_4_6_day, rate_weekly, rate_monthly, deposit_basic, deposit_partial, always_available, status, is_representative, external_category";
const COMPANY_COLUMNS = "id, name, slug, city, external_source, external_provider";
/** Externally connected cars are gated by the supplier switch, not `bookable`. */
const BOOKABLE_OR_EXTERNAL = "bookable.eq.true,external_category.not.is.null";

type CompanyRow = ExternalCompany & { name: string; slug: string };

function num(value: number | string | null | undefined): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function ratesOf(v: VehicleRow): VehicleRates {
  return {
    rate1: num(v.rate_1_day) ?? num(v.daily_rate),
    rate23: num(v.rate_2_3_day),
    rate46: num(v.rate_4_6_day),
    rateWeekly: num(v.rate_weekly),
    rateMonthly: num(v.rate_monthly),
  };
}

function toPublicCar(
  v: VehicleRow,
  company: { id: string; name: string; slug: string },
  quote: { days: number; rentalTotal: number; platformFee: number },
  available: boolean,
): PublicBookableCar {
  return {
    id: v.id,
    companyId: company.id,
    companyName: company.name,
    companySlug: company.slug,
    make: v.make,
    model: v.model,
    year: v.year,
    seats: v.seats,
    doors: v.doors,
    fuel: v.fuel,
    transmission: v.transmission,
    category: v.category,
    photoUrls: v.photo_urls ?? [],
    depositBasic: num(v.deposit_basic),
    depositPartial: num(v.deposit_partial),
    dailyRate: quote.days > 0 ? Math.round((quote.rentalTotal / quote.days) * 100) / 100 : Number(v.daily_rate),
    days: quote.days,
    rentalTotal: quote.rentalTotal,
    platformFee: quote.platformFee,
    available,
  };
}

function isPublicCandidate(v: VehicleRow): boolean {
  return (ratesOf(v).rate1 ?? 0) > 0 && (v.photo_urls?.length ?? 0) > 0;
}

/** A car priced by the supplier's live quote instead of our rate ladder. */
function externalCar(
  v: VehicleRow,
  company: { id: string; name: string; slug: string },
  row: RenteonAvailability,
  start: Date,
  end: Date,
): PublicBookableCar {
  const days = rentalDays(start, end);
  const total = roundMoney(row.Amount);
  const car = toPublicCar(v, company, { days, rentalTotal: total, platformFee: platformFee(total) }, true);
  return {
    ...car,
    year: null,
    // Unrounded so the per-day quote multiplies back to the supplier's exact total.
    dailyRate: total / days,
    depositBasic: row.DepositAmount ?? car.depositBasic,
    seats: v.seats ?? row.PassengerCapacity ?? null,
    doors: v.doors ?? row.NumberOfDoors ?? null,
  };
}

/** Live-quoted cars for externally connected companies; companies hidden for this visitor are skipped. */
async function liveExternalCars(
  vehicles: (VehicleRow & { company: CompanyRow })[],
  start: Date,
  end: Date,
): Promise<PublicBookableCar[]> {
  const byCompany = new Map<string, (VehicleRow & { company: CompanyRow })[]>();
  for (const v of vehicles) {
    const list = byCompany.get(v.company.id) ?? [];
    list.push(v);
    byCompany.set(v.company.id, list);
  }
  const groups = await Promise.all(
    [...byCompany.values()].map(async (list) => {
      const company = list[0].company;
      const quotes = await quoteExternalCompany({ company, start, end });
      if (!quotes) return [];
      return list.flatMap((v) => {
        const row = v.external_category ? quotes.get(v.external_category) : undefined;
        return row ? [externalCar(v, company, row, start, end)] : [];
      });
    }),
  );
  return groups.flat();
}

function clock(value: string | null): string | null {
  if (!value) return null;
  return value.slice(0, 5);
}

function readCrossBorder(offer: {
  cross_border_price: number | string | null;
  cross_border_price_kind: string;
  cross_border_price_per_day: number | string | null;
  cross_border_max_price: number | string | null;
}): CappedPrice {
  const perDay = num(offer.cross_border_price_per_day) ?? (offer.cross_border_price_kind === "per_day" ? num(offer.cross_border_price) : null);
  const max = num(offer.cross_border_max_price) ?? (offer.cross_border_price_kind === "flat" ? num(offer.cross_border_price) : null);
  return { perDay, max };
}

/**
 * Bookable cars for a company in a date range.
 * Uses the service role so we can read office bookings (not public via RLS),
 * then returns a sanitized list — no plate, VIN, or internal notes.
 */
export async function findAvailableCars(opts: {
  slug: string;
  start: string;
  end: string;
  now?: Date;
}): Promise<AvailableCarsResult> {
  const start = parseInstant(opts.start, "pickup");
  const end = parseInstant(opts.end, "return");
  if (end <= start) {
    throw new BookingSearchError("Return must be after pickup.", 400);
  }

  const now = opts.now ?? new Date();
  const db = createServiceRoleClient();

  const { data: company, error: companyError } = await db
    .from("companies")
    .select(`${COMPANY_COLUMNS}, listed_at, is_representative`)
    .eq("slug", opts.slug)
    .maybeSingle();
  if (companyError) throw companyError;
  if (!company?.listed_at) throw new BookingSearchError("Company not found.", 404);

  if (isRenteonCompany(company)) {
    const { data: vehicles, error: vehicleError } = await db
      .from("vehicles")
      .select(VEHICLE_COLUMNS)
      .eq("company_id", company.id)
      .not("external_category", "is", null)
      .neq("status", "retired");
    if (vehicleError) throw vehicleError;
    const external = ((vehicles ?? []) as VehicleRow[])
      .filter(isPublicCandidate)
      .map((v) => ({ ...v, company: company as CompanyRow }));
    const cars = await liveExternalCars(external, start, end);
    cars.sort((a, b) => a.rentalTotal - b.rentalTotal || a.make.localeCompare(b.make));
    return {
      companyId: company.id,
      companyName: company.name,
      slug: company.slug,
      start: start.toISOString(),
      end: end.toISOString(),
      days: quoteForDates(1, start, end).days,
      cars,
    };
  }

  // A representative company's cars disappear when the live-booking kill
  // switch is not ON for its city.
  if (company.is_representative) {
    const settings = await getLiveBookingSettings();
    if (!representativeVisible(settings, company.city)) {
      throw new BookingSearchError("Company not found.", 404);
    }
  }

  const { data: vehicles, error: vehicleError } = await db
    .from("vehicles")
    .select(VEHICLE_COLUMNS)
    .eq("company_id", company.id)
    .eq("bookable", true)
    .is("external_category", null)
    .neq("status", "retired");
  if (vehicleError) throw vehicleError;

  const candidates = ((vehicles ?? []) as VehicleRow[]).filter(isPublicCandidate);
  const days = quoteForDates(1, start, end).days;

  if (candidates.length === 0) {
    return {
      companyId: company.id,
      companyName: company.name,
      slug: company.slug,
      start: start.toISOString(),
      end: end.toISOString(),
      days,
      cars: [],
    };
  }

  const ids = candidates.map((v) => v.id);
  const { data: bookings, error: bookingError } = await db
    .from("bookings")
    .select("id, vehicle_id, start_at, end_at, status, pending_expires_at")
    .in("vehicle_id", ids)
    .neq("status", "cancelled");
  if (bookingError) throw bookingError;

  const blocking = (bookings ?? []) as BlockingBooking[];
  const cars: PublicBookableCar[] = [];
  const noticeMet = representativeNoticeMet(start, now);
  let skippedForNotice = false;

  for (const v of candidates) {
    if (v.is_representative && !noticeMet) {
      skippedForNotice = true;
      continue;
    }
    if (!v.always_available && isVehicleBlocked(blocking, v.id, start, end, { now })) continue;
    const rate = rateForDays(ratesOf(v), rentalDays(start, end));
    if (rate == null) continue;
    cars.push(toPublicCar(v, company, quoteForDates(rate, start, end), true));
  }

  cars.sort((a, b) => a.rentalTotal - b.rentalTotal || a.make.localeCompare(b.make));

  return {
    companyId: company.id,
    companyName: company.name,
    slug: company.slug,
    start: start.toISOString(),
    end: end.toISOString(),
    days,
    cars,
    ...(skippedForNotice ? { minNoticeHours: REPRESENTATIVE_MIN_NOTICE_HOURS } : {}),
  };
}

/** Listed companies in a city. A car is included when it has a 1-day price and a photo. */
export async function findAvailableCarsForCity(opts: {
  city: string;
  start: string;
  end: string;
  now?: Date;
}): Promise<AvailableCarsResult> {
  const start = parseInstant(opts.start, "pickup");
  const end = parseInstant(opts.end, "return");
  if (end <= start) {
    throw new BookingSearchError("Return must be after pickup.", 400);
  }

  const days = quoteForDates(1, start, end).days;
  const empty: AvailableCarsResult = {
    city: opts.city,
    start: start.toISOString(),
    end: end.toISOString(),
    days,
    cars: [],
  };

  const city = getCityBySlug(opts.city);
  if (!city) return empty;

  const now = opts.now ?? new Date();
  const db = createServiceRoleClient();

  // One round-trip: bookable cars joined to listed companies in this city.
  // Avoids the old N+1 path (3 queries × every listed company).
  type CityVehicleRow = VehicleRow & {
    company_id: string;
    companies: CompanyRow | null;
  };
  const settings = await getLiveBookingSettings();
  const repVisible = representativeVisible(settings, city.slug);

  let vehicleQuery = db
    .from("vehicles")
    .select(`${VEHICLE_COLUMNS}, company_id, companies!inner(${COMPANY_COLUMNS})`)
    .or(BOOKABLE_OR_EXTERNAL)
    .neq("status", "retired")
    .eq("companies.city", city.slug)
    .not("companies.listed_at", "is", null);
  if (!repVisible) vehicleQuery = vehicleQuery.eq("is_representative", false);
  const { data: vehicles, error: vehicleError } = await vehicleQuery;
  if (vehicleError) throw vehicleError;

  const rows = ((vehicles ?? []) as CityVehicleRow[]).filter(
    (v) => v.companies != null && isPublicCandidate(v),
  );
  const isExternal = (v: CityVehicleRow) => v.external_category != null && isRenteonCompany(v.companies!);
  const external = rows.filter(isExternal).map((v) => ({ ...v, company: v.companies! }));
  const externalCars = external.length ? liveExternalCars(external, start, end) : Promise.resolve([]);
  const candidates = rows.filter((v) => !v.external_category);
  if (candidates.length === 0) {
    const cars = (await externalCars).sort((a, b) => a.rentalTotal - b.rentalTotal || a.make.localeCompare(b.make));
    return { ...empty, cars };
  }

  const ids = candidates.map((v) => v.id);
  const { data: bookings, error: bookingError } = await db
    .from("bookings")
    .select("id, vehicle_id, start_at, end_at, status, pending_expires_at")
    .in("vehicle_id", ids)
    .neq("status", "cancelled");
  if (bookingError) throw bookingError;

  const blocking = (bookings ?? []) as BlockingBooking[];
  const cars: PublicBookableCar[] = [];
  const noticeMet = representativeNoticeMet(start, now);
  let skippedForNotice = false;

  for (const v of candidates) {
    const company = v.companies!;
    if (v.is_representative && !noticeMet) {
      skippedForNotice = true;
      continue;
    }
    if (!v.always_available && isVehicleBlocked(blocking, v.id, start, end, { now })) continue;
    const rate = rateForDays(ratesOf(v), rentalDays(start, end));
    if (rate == null) continue;
    cars.push(toPublicCar(v, company, quoteForDates(rate, start, end), true));
  }
  cars.push(...(await externalCars));

  cars.sort((a, b) => a.rentalTotal - b.rentalTotal || a.make.localeCompare(b.make));

  return {
    city: opts.city,
    start: start.toISOString(),
    end: end.toISOString(),
    days,
    cars,
    ...(skippedForNotice ? { minNoticeHours: REPRESENTATIVE_MIN_NOTICE_HOURS } : {}),
  };
}

export type PublicCarDetail = {
  car: PublicBookableCar;
  offer: PublicOffer | null;
  city: string;
  start: string;
  end: string;
  days: number;
  /** Set when this car can't be booked because the pickup is too soon. */
  minNoticeHours: number | null;
  /** Live supplier quote for externally connected cars. Server-only: don't pass to client components. */
  externalQuote: RenteonAvailability | null;
};

/** Time zone of the office renting out this car. */
export async function vehicleTimeZone(vehicleId: string): Promise<string> {
  const db = createServiceRoleClient();
  const { data } = await db
    .from("vehicles")
    .select("companies!inner(country, city)")
    .eq("id", vehicleId)
    .maybeSingle();
  const company = data?.companies as { country: string | null; city: string | null } | undefined;
  return timeZoneFor(company?.country, company?.city);
}

/** One public car for the booking page. 404 unless the company is listed and the car is ready. */
export async function getPublicCar(opts: {
  vehicleId: string;
  start: string;
  end: string;
  now?: Date;
  pickupPlaceId?: string | null;
  returnPlaceId?: string | null;
}): Promise<PublicCarDetail> {
  const start = parseInstant(opts.start, "pickup");
  const end = parseInstant(opts.end, "return");
  if (end <= start) {
    throw new BookingSearchError("Return must be after pickup.", 400);
  }

  const now = opts.now ?? new Date();
  const db = createServiceRoleClient();

  const { data: vehicle, error: vehicleError } = await db
    .from("vehicles")
    .select(`${VEHICLE_COLUMNS}, company_id, bookable`)
    .eq("id", opts.vehicleId)
    .maybeSingle();
  if (vehicleError) throw vehicleError;
  const external = Boolean((vehicle as VehicleRow | null)?.external_category);
  if (!vehicle || (!vehicle.bookable && !external) || vehicle.status === "retired" || !isPublicCandidate(vehicle as VehicleRow)) {
    throw new BookingSearchError("Car not found.", 404);
  }

  const { data: company, error: companyError } = await db
    .from("companies")
    .select(`${COMPANY_COLUMNS}, listed_at`)
    .eq("id", vehicle.company_id)
    .maybeSingle();
  if (companyError) throw companyError;
  if (!company?.listed_at) {
    throw new BookingSearchError("Car not found.", 404);
  }

  if (external) {
    if (!isRenteonCompany(company)) throw new BookingSearchError("Car not found.", 404);
    const quotes = await quoteExternalCompany({
      company,
      start,
      end,
      pickupPlaceId: opts.pickupPlaceId,
      returnPlaceId: opts.returnPlaceId,
    });
    if (!quotes) throw new BookingSearchError("Car not found.", 404);
    const row = quotes.get((vehicle as VehicleRow).external_category!) ?? null;
    const baseOffer = await loadPublicOffer(db, company.id);
    const car = row
      ? externalCar(vehicle as VehicleRow, company, row, start, end)
      : toPublicCar(vehicle as VehicleRow, company, quoteForDates(num(vehicle.daily_rate) ?? 0, start, end), false);
    return {
      car,
      offer: row ? renteonOffer(baseOffer, row) : baseOffer,
      city: company.city,
      start: start.toISOString(),
      end: end.toISOString(),
      days: car.days,
      minNoticeHours: null,
      externalQuote: row,
    };
  }

  if ((vehicle as VehicleRow).is_representative) {
    const settings = await getLiveBookingSettings();
    if (!representativeVisible(settings, company.city)) {
      throw new BookingSearchError("Car not found.", 404);
    }
  }

  const { data: bookings, error: bookingError } = await db
    .from("bookings")
    .select("id, vehicle_id, start_at, end_at, status, pending_expires_at")
    .eq("vehicle_id", vehicle.id)
    .neq("status", "cancelled");
  if (bookingError) throw bookingError;

  const tooSoon = Boolean((vehicle as VehicleRow).is_representative) && !representativeNoticeMet(start, now);
  const available = !tooSoon && (Boolean((vehicle as VehicleRow).always_available) || !isVehicleBlocked(
    (bookings ?? []) as BlockingBooking[],
    vehicle.id,
    start,
    end,
    { now },
  ));
  const rate = rateForDays(ratesOf(vehicle as VehicleRow), rentalDays(start, end)) ?? Number(vehicle.daily_rate);
  const quote = quoteForDates(rate, start, end);

  return {
    car: toPublicCar(vehicle as VehicleRow, company, quote, available),
    offer: await loadPublicOffer(db, company.id),
    city: company.city,
    start: start.toISOString(),
    end: end.toISOString(),
    days: quote.days,
    minNoticeHours: tooSoon ? REPRESENTATIVE_MIN_NOTICE_HOURS : null,
    externalQuote: null,
  };
}

async function loadPublicOffer(db: ReturnType<typeof createServiceRoleClient>, companyId: string): Promise<PublicOffer | null> {
  const [{ data: offer }, { data: insurance }, { data: places }] = await Promise.all([
    db.from("company_booking_offers").select("*").eq("company_id", companyId).maybeSingle(),
    db.from("company_insurance_options").select("*").eq("company_id", companyId),
    db.from("locations").select("id, name, address, kind, iata_code, is_primary, pickup_allowed, return_allowed, delivery_fee, opens_at, closes_at, after_hours_fee").eq("company_id", companyId),
  ]);
  if (!offer) return null;
  const officeHours = (places ?? [])
    .filter((place) => place.kind !== "airport" && place.opens_at && place.closes_at)
    .sort((a, b) => Number(b.is_primary) - Number(a.is_primary))[0];
  const mappedPlaces: OfferPlace[] = (places ?? [])
    .filter((place) => place.pickup_allowed || place.return_allowed)
    .map((place) => ({
      id: place.id,
      name: place.name ?? "",
      address: place.address,
      kind: (place.kind === "airport" ? "airport" : "office") as PlaceKind,
      iataCode: place.iata_code,
      pickupAllowed: place.pickup_allowed,
      returnAllowed: place.return_allowed,
      deliveryFee: num(place.delivery_fee),
      opensAt: clock(place.opens_at),
      closesAt: clock(place.closes_at),
      afterHoursFee: num(place.after_hours_fee),
    }));
  if (offer.city_delivery_enabled) {
    mappedPlaces.push({
      id: CITY_PLACE_ID,
      name: "City delivery",
      address: "",
      kind: "city",
      iataCode: null,
      pickupAllowed: true,
      returnAllowed: true,
      deliveryFee: null,
      opensAt: clock(officeHours?.opens_at ?? null),
      closesAt: clock(officeHours?.closes_at ?? null),
      afterHoursFee: num(officeHours?.after_hours_fee),
    });
  }
  const crossBorder = readCrossBorder(offer);
  return {
    depositPayCash: offer.deposit_pay_cash,
    depositPayCard: offer.deposit_pay_card,
    depositReturnedWhen: offer.deposit_returned_when,
    creditCardRequired: offer.credit_card_required,
    payCash: offer.pay_cash,
    payCard: offer.pay_card,
    payTransfer: offer.pay_transfer,
    minDriverAge: offer.min_driver_age,
    unlimitedKm: offer.unlimited_km,
    kmPerDay: offer.km_per_day,
    extraKmPrice: num(offer.extra_km_price),
    fuelPolicy: offer.fuel_policy as FuelPolicy,
    minRentalDays: offer.min_rental_days,
    oneWayFee: num(offer.one_way_fee),
    pricesIncludeVat: offer.prices_include_vat,
    crossBorderAllowed: offer.cross_border_allowed,
    crossBorder,
    crossBorderCountries: offer.cross_border_countries ?? [],
    childSeat: { perDay: num(offer.child_seat_price_per_day), max: num(offer.child_seat_max_price) },
    additionalDriver: { perDay: num(offer.additional_driver_price_per_day), max: num(offer.additional_driver_max_price) },
    gps: { perDay: num(offer.gps_price_per_day), max: num(offer.gps_max_price) },
    airportDelivery: {
      perDay: num(offer.airport_delivery_price_per_day),
      max: num(offer.airport_delivery_max_price) ?? num(offer.airport_delivery_price),
    },
    cityDeliveryEnabled: offer.city_delivery_enabled,
    cityDeliveryPrice: num(offer.city_delivery_price),
    insurance: sortInsurance((insurance ?? [])
      // Only "Basic" (none) and a *priced* "Full" are offered. A Full option
      // left at €0 is an unfinished setup: picking it waives the deposit and
      // gives full coverage for free, which the office will never honour at
      // pickup. Hide it until the operator sets a real price — the customer
      // then just sees honest Basic cover.
      .filter(
        (row) =>
          row.code === "none" ||
          (row.code === "full" && Number(row.price) > 0),
      )
      .map((row) => ({
      code: row.code as InsuranceCode,
      label: row.label,
      price: Number(row.price),
      priceKind: row.price_kind as PriceKind,
      excess: Number(row.excess),
    }))),
    places: mappedPlaces,
  };
}

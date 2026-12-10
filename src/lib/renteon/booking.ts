import "server-only";
import type { OfferSelection } from "@/lib/booking/offer";
import { createServiceRoleClient } from "@/lib/supabase/server";
import {
  RenteonError,
  calculateBooking,
  cancelBooking,
  createBooking,
  openBooking,
  saveBooking,
  searchBookings,
} from "@/lib/renteon/client";
import type { RenteonAvailability, RenteonBooking, RenteonDriver } from "@/lib/renteon/types";

/**
 * external_status on bookings for Renteon suppliers:
 *   pending        paid hold, not sent yet
 *   placing        being sent (claimed by one request)
 *   confirmed      saved in the supplier's system, external_number set
 *   failed         supplier refused; our booking is cancelled and the fee refunded
 *   cancelled      cancelled in the supplier's system
 *   cancel_failed  our booking is cancelled but the supplier cancel did not go through yet
 */
export type ExternalStatus = "pending" | "placing" | "confirmed" | "failed" | "cancelled" | "cancel_failed";

type StoredQuote = {
  availability: RenteonAvailability;
  selection: OfferSelection;
  driverAge: number;
};

const SERVICE_FOR: [keyof OfferSelection, string][] = [
  ["childSeatInfant", "EQ-BABYSEAT"],
  ["childSeatToddler", "EQ-CHILDSEAT"],
  ["childSeatChild", "EQ-BOOSTER"],
  ["gps", "EQ-GPS"],
  ["winterChains", "EQ-CHAINS"],
];

function errorText(err: unknown): string {
  if (err instanceof RenteonError) {
    const body = typeof err.body === "string" ? err.body : JSON.stringify(err.body ?? "");
    return `${err.message}${body ? `: ${body}` : ""}`.slice(0, 1000);
  }
  return (err instanceof Error ? err.message : String(err)).slice(0, 1000);
}

function splitName(full: string): { Name: string; Surname: string } {
  const parts = full.trim().split(/\s+/);
  if (parts.length < 2) return { Name: parts[0] ?? "", Surname: parts[0] ?? "" };
  return { Name: parts.slice(0, -1).join(" "), Surname: parts[parts.length - 1] };
}

function extrasList(selection: OfferSelection): string[] {
  return [
    selection.childSeatInfant ? "infant seat" : null,
    selection.childSeatToddler ? "toddler seat" : null,
    selection.childSeatChild ? "child seat" : null,
    selection.additionalDriver ? "additional driver" : null,
    selection.gps ? "GPS" : null,
    selection.winterChains ? "winter chains" : null,
  ].filter((x): x is string => x !== null);
}

function remark(opts: { insurance: string | null; request: string | null; pickup: string | null; extras: string[] }): string {
  return [
    "Booked via CarRentDesk. The customer pays the rental at pickup.",
    opts.insurance === "full" ? "Customer chose Full insurance (no deposit, no excess) at EUR 18/day, to be paid at pickup." : null,
    opts.extras.length ? `Extras: ${opts.extras.join(", ")}.` : null,
    opts.pickup ? `Pickup: ${opts.pickup}.` : null,
    opts.request ? `Customer request: ${opts.request}` : null,
  ]
    .filter(Boolean)
    .join(" ")
    .slice(0, 1000);
}

/**
 * Send a paid booking to the supplier: create → calculate (with the chosen
 * extras) → save. Only one caller wins the claim, so the webhook and the
 * return page can both call this safely.
 */
export async function placeRenteonBooking(bookingId: string): Promise<"placed" | "failed" | "skipped"> {
  const db = createServiceRoleClient();
  const now = new Date().toISOString();
  const { data: claimed, error: claimError } = await db
    .from("bookings")
    .update({ external_status: "placing", external_synced_at: now })
    .eq("id", bookingId)
    .eq("external_source", "renteon")
    .eq("external_status", "pending")
    .select("id, customer_id, flight_number, customer_request, insurance, pickup_location, driver_licence, id_doc_type, id_doc_number, external_quote")
    .maybeSingle();
  if (claimError) throw claimError;
  if (!claimed) return "skipped";

  try {
    const quote = claimed.external_quote as unknown as StoredQuote | null;
    if (!quote?.availability) throw new Error("The booking has no stored supplier quote.");
    const q = quote.availability;

    const { data: customer, error: customerError } = await db
      .from("customers")
      .select("full_name, email, phone")
      .eq("id", claimed.customer_id!)
      .maybeSingle();
    if (customerError) throw customerError;
    if (!customer) throw new Error("The booking has no customer.");

    const draft = await createBooking({
      ConnectorId: q.ConnectorId,
      CarCategory: q.CarCategory,
      PickupOfficeId: q.PickupOfficeId,
      DropOffOfficeId: q.DropOffOfficeId,
      PickupDate: q.PickupDate,
      DropOffDate: q.DropOffDate,
      PricelistId: q.PricelistId,
      PriceDate: q.PriceDate,
      Currency: "EUR",
      Prepaid: false,
      VoucherNumber: bookingId,
      Drivers: [{ DriverAge: quote.driverAge }],
    });

    const wanted = new Set(SERVICE_FOR.filter(([key]) => quote.selection[key] === true).map(([, code]) => code));
    const driver: RenteonDriver = {
      ...(draft.Drivers?.[0] ?? {}),
      ...splitName(customer.full_name),
      Email: customer.email ?? undefined,
      Phone: customer.phone ?? undefined,
      DriverAge: quote.driverAge,
      ...(claimed.driver_licence ? { DriversLicenseNumber: claimed.driver_licence } : {}),
      ...(claimed.id_doc_number
        ? claimed.id_doc_type === "passport"
          ? { PassportNumber: claimed.id_doc_number }
          : { IdentityCardNumber: claimed.id_doc_number }
        : {}),
    };
    const filled: RenteonBooking = {
      ...draft,
      ClientName: customer.full_name,
      ClientEmail: customer.email ?? undefined,
      ClientPhone: customer.phone ?? undefined,
      VoucherNumber: bookingId,
      FlightNumber: claimed.flight_number ?? undefined,
      Remark: remark({
        insurance: claimed.insurance,
        request: claimed.customer_request,
        pickup: claimed.pickup_location,
        extras: extrasList(quote.selection),
      }),
      // Renteon charges ADD-DRIVER for each driver after the first.
      Drivers: quote.selection.additionalDriver
        ? [driver, { ...(draft.Drivers?.[0] ?? {}), Id: 0, Name: "Additional", Surname: "driver (details at pickup)", DriverAge: quote.driverAge } as RenteonDriver]
        : [driver],
      Services: (draft.Services ?? []).map((s) =>
        s.Code && wanted.has(s.Code) ? { ...s, IsSelected: true, Quantity: s.Quantity || 1 } : s,
      ),
    };

    const calculated = await calculateBooking(filled);
    const saved = await saveBooking(calculated);
    if (!saved.Number) throw new Error("The supplier did not return a booking number.");

    const { error: doneError } = await db
      .from("bookings")
      .update({
        external_number: saved.Number,
        external_connector_id: saved.ConnectorId ?? q.ConnectorId,
        external_status: "confirmed",
        external_error: null,
        external_synced_at: new Date().toISOString(),
        external_quote: JSON.parse(JSON.stringify({ ...quote, supplierTotal: saved.Total ?? null })),
      })
      .eq("id", bookingId);
    if (doneError) throw doneError;
    return "placed";
  } catch (err) {
    console.error("[renteon] place", bookingId, errorText(err));
    await db
      .from("bookings")
      .update({ external_status: "failed", external_error: errorText(err), external_synced_at: new Date().toISOString() })
      .eq("id", bookingId);
    return "failed";
  }
}

/** Cancel in the supplier's system after our booking is cancelled. Never throws. */
export async function cancelRenteonBooking(bookingId: string, reason: string): Promise<boolean> {
  const db = createServiceRoleClient();
  const { data: booking } = await db
    .from("bookings")
    .select("external_number, external_connector_id, external_status")
    .eq("id", bookingId)
    .eq("external_source", "renteon")
    .maybeSingle();
  if (!booking?.external_number || !booking.external_connector_id) return true;
  if (booking.external_status !== "confirmed" && booking.external_status !== "cancel_failed") return true;
  try {
    await cancelBooking(booking.external_connector_id, booking.external_number, reason);
    await db
      .from("bookings")
      .update({ external_status: "cancelled", external_error: null, external_synced_at: new Date().toISOString() })
      .eq("id", bookingId);
    return true;
  } catch (err) {
    console.error("[renteon] cancel", bookingId, errorText(err));
    await db
      .from("bookings")
      .update({ external_status: "cancel_failed", external_error: errorText(err), external_synced_at: new Date().toISOString() })
      .eq("id", bookingId);
    return false;
  }
}

/** Is a confirmed supplier booking still active in the supplier's system? Null when it can't be checked. */
export async function renteonBookingActive(connectorId: number, number: string): Promise<boolean | null> {
  try {
    const booking = await openBooking(connectorId, number);
    return booking.IsCancelled !== true;
  } catch (err) {
    console.error("[renteon] open", number, errorText(err));
    return null;
  }
}

/** Find a booking the supplier saved for our booking id (used when a placement was interrupted). */
export async function findRenteonBookingNumber(provider: string, bookingId: string): Promise<string | null> {
  const rows = await searchBookings({ Provider: provider, VoucherNumber: bookingId });
  return rows.find((r) => r.VoucherNumber === bookingId && !r.IsCancelled)?.Number ?? null;
}

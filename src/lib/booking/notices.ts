import "server-only";
import { randomBytes } from "node:crypto";
import { formatInstant } from "@/lib/booking/dates";
import { timeZoneFor } from "@/lib/booking/time-zone";
import { carTitle } from "@/lib/booking/public-types";
import {
  customerCancelledCopy,
  customerConfirmedCopy,
  rentalCancelledCopy,
  rentalConfirmedCopy,
  refundPendingCopy,
  supplierFailedCopy,
  type BookingNotice,
} from "@/lib/booking/notice-copy";
import { sendBookingNotice } from "@/lib/email";
import { createServiceRoleClient } from "@/lib/supabase/server";

const OWNER_EMAIL = process.env.OWNER_EMAIL ?? "info@carrentdesk.com";

type LoadedNotice = {
  notice: BookingNotice;
  companyId: string;
  companyEmail: string | null;
  /** Booking with a connected supplier: CarRentDesk gets a copy of the rental's email. */
  external: boolean;
};

function siteOrigin(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL ?? "https://carrentdesk.com").replace(/\/$/, "");
}

const INSURANCE_NAMES: Record<string, string> = { none: "Basic", partial: "Partial", full: "Full" };

type StoredLine = { id?: unknown; label?: unknown; amount?: unknown };

function readPriceLines(value: unknown): { id: string; label: string; amount: number }[] {
  if (!Array.isArray(value)) return [];
  return (value as StoredLine[])
    .filter((row) => typeof row?.label === "string" && Number.isFinite(Number(row.amount)))
    .map((row) => ({ id: String(row.id ?? ""), label: String(row.label), amount: Number(row.amount) }));
}

function storedDriverAge(column: number | null, externalQuote: unknown): number | null {
  if (column != null) return column;
  const age = Number((externalQuote as { driverAge?: unknown } | null)?.driverAge);
  return Number.isInteger(age) ? age : null;
}

function keepEmail(value: string | null | undefined, into: Set<string>) {
  const email = value?.trim().toLowerCase() ?? "";
  if (email.includes("@")) into.add(email);
}

async function rentalRecipients(companyId: string, companyEmail: string | null): Promise<string[]> {
  const db = createServiceRoleClient();
  const addresses = new Set<string>();
  keepEmail(companyEmail, addresses);
  const { data: members } = await db.from("company_members").select("user_id").eq("company_id", companyId);
  for (const member of members ?? []) {
    const { data } = await db.auth.admin.getUserById(member.user_id);
    keepEmail(data.user?.email, addresses);
  }
  if (addresses.size === 0) keepEmail(OWNER_EMAIL, addresses);
  return [...addresses];
}

async function loadNotice(bookingId: string): Promise<LoadedNotice | null> {
  const db = createServiceRoleClient();
  const { data: booking, error } = await db
    .from("bookings")
    .select("id, company_id, vehicle_id, customer_id, start_at, end_at, pickup_location, return_location, flight_number, customer_request, rental_total, deposit_amount, platform_fee, cancel_reason, customer_cancel_token, external_source, external_number, external_status, external_error, insurance, driver_age, driver_licence, id_doc_type, id_doc_number, price_lines, external_quote")
    .eq("id", bookingId)
    .eq("source", "online")
    .maybeSingle();
  if (error) throw error;
  if (!booking?.customer_id) return null;

  const [{ data: company }, { data: vehicle }, { data: customer }] = await Promise.all([
    db.from("companies").select("name, phone, email, country, city").eq("id", booking.company_id).maybeSingle(),
    db.from("vehicles").select("make, model, year, plate").eq("id", booking.vehicle_id).maybeSingle(),
    db.from("customers").select("full_name, email, phone").eq("id", booking.customer_id).maybeSingle(),
  ]);
  if (!company || !customer) return null;

  let token = booking.customer_cancel_token;
  if (!token) {
    token = randomBytes(24).toString("base64url");
    const { error: tokenError } = await db
      .from("bookings")
      .update({ customer_cancel_token: token })
      .eq("id", booking.id)
      .is("customer_cancel_token", null);
    if (tokenError) throw tokenError;
  }

  const origin = siteOrigin();
  const external = Boolean(booking.external_source);
  const timeZone = timeZoneFor(company.country, company.city);
  const lines = readPriceLines(booking.price_lines);
  const insuranceLine = lines.find((row) => row.id.startsWith("insurance-"));
  const idDocument = booking.id_doc_number
    ? `${booking.id_doc_type === "passport" ? "Passport" : "ID card"}: ${booking.id_doc_number}`
    : null;
  return {
    companyId: booking.company_id,
    companyEmail: company.email,
    external,
    notice: {
      customerName: customer.full_name,
      customerEmail: customer.email,
      customerPhone: customer.phone,
      companyName: company.name,
      companyPhone: company.phone,
      carPublic: vehicle ? carTitle(vehicle) : "Your car",
      carOffice: vehicle ? `${vehicle.make} ${vehicle.model}${vehicle.year ? ` ${vehicle.year}` : ""}` : "Car",
      plate: vehicle?.plate ?? null,
      pickup: formatInstant(booking.start_at, timeZone),
      returnAt: formatInstant(booking.end_at, timeZone),
      pickupPlace: booking.pickup_location,
      returnPlace: booking.return_location,
      flight: booking.flight_number,
      request: booking.customer_request,
      rentalTotal: Number(booking.rental_total ?? 0),
      priceLines: lines,
      insurance: insuranceLine?.label ?? INSURANCE_NAMES[booking.insurance] ?? null,
      driverAge: storedDriverAge(booking.driver_age, booking.external_quote),
      driverLicence: booking.driver_licence,
      idDocument,
      deposit: booking.deposit_amount == null ? null : Number(booking.deposit_amount),
      fee: Number(booking.platform_fee ?? 0),
      cancelUrl: `${origin}/book/cancel/${token}`,
      officeUrl: external ? null : `${origin}/app/rentals/${booking.company_id}/${booking.id}`,
      customerCancelled: booking.cancel_reason === "customer",
      supplierNumber: booking.external_number,
      supplierFailed: booking.external_status === "failed",
      supplierError: booking.external_error,
      supplierCancelled: booking.external_status === "cancelled",
    },
  };
}

async function sendPair(
  loaded: LoadedNotice,
  customerLetter: { subject: string; text: string },
  rentalLetter: { subject: string; text: string },
): Promise<boolean> {
  const rentalTo = loaded.notice.supplierFailed
    ? [OWNER_EMAIL]
    : await rentalRecipients(loaded.companyId, loaded.companyEmail);
  if (loaded.external && !rentalTo.includes(OWNER_EMAIL)) rentalTo.push(OWNER_EMAIL);
  let customerOk = true;
  if (loaded.notice.customerEmail) {
    customerOk = await sendBookingNotice({
      to: [loaded.notice.customerEmail],
      replyTo: loaded.notice.supplierFailed ? OWNER_EMAIL : loaded.companyEmail,
      subject: customerLetter.subject,
      text: customerLetter.text,
    });
  }
  const rentalOk = await sendBookingNotice({
    to: rentalTo,
    replyTo: loaded.notice.customerEmail,
    subject: rentalLetter.subject,
    text: rentalLetter.text,
  });
  return customerOk && rentalOk;
}

/** Email the customer and the rental once, after the confirmation fee is paid. */
export async function notifyBookingConfirmed(bookingId: string): Promise<void> {
  const db = createServiceRoleClient();
  try {
    const { data: claimed, error } = await db
      .from("bookings")
      .update({ confirmation_sent_at: new Date().toISOString() })
      .eq("id", bookingId)
      .eq("source", "online")
      .eq("status", "confirmed")
      .not("fee_paid_at", "is", null)
      .is("confirmation_sent_at", null)
      .or("external_status.is.null,external_status.eq.confirmed")
      .select("id");
    if (error) throw error;
    if (!claimed?.length) return;

    const loaded = await loadNotice(bookingId);
    const sent = loaded
      ? await sendPair(loaded, customerConfirmedCopy(loaded.notice), rentalConfirmedCopy(loaded.notice))
      : false;
    if (!sent) {
      await db.from("bookings").update({ confirmation_sent_at: null }).eq("id", bookingId);
    }
  } catch (err) {
    console.error("[booking notice] confirmed", err);
    await db.from("bookings").update({ confirmation_sent_at: null }).eq("id", bookingId);
  }
}

/**
 * Rental-side cancellation whose refund waits for approval in Stripe: tell the
 * rental and alert CarRentDesk now. The customer email follows once the refund is
 * approved (notifyBookingCancelled with customerOnly).
 */
export async function notifyRefundAwaitingApproval(bookingId: string): Promise<void> {
  try {
    const loaded = await loadNotice(bookingId);
    if (!loaded) return;
    await sendBookingNotice({
      to: [OWNER_EMAIL],
      replyTo: loaded.notice.customerEmail,
      ...refundPendingCopy(loaded.notice),
    });
    if (loaded.notice.supplierFailed) return;
    const rentalTo = await rentalRecipients(loaded.companyId, loaded.companyEmail);
    if (loaded.external && !rentalTo.includes(OWNER_EMAIL)) rentalTo.push(OWNER_EMAIL);
    await sendBookingNotice({
      to: rentalTo,
      replyTo: loaded.notice.customerEmail,
      ...rentalCancelledCopy(loaded.notice),
    });
  } catch (err) {
    console.error("[booking notice] refund pending", err);
  }
}

/**
 * Email both sides once after a paid online booking is cancelled.
 * customerOnly: the rental was already told (refund held for approval, now refunded).
 */
export async function notifyBookingCancelled(bookingId: string, options: { customerOnly?: boolean } = {}): Promise<void> {
  const db = createServiceRoleClient();
  try {
    const { data: claimed, error } = await db
      .from("bookings")
      .update({ cancel_notice_sent_at: new Date().toISOString() })
      .eq("id", bookingId)
      .eq("source", "online")
      .eq("status", "cancelled")
      .not("fee_paid_at", "is", null)
      .is("cancel_notice_sent_at", null)
      .select("id");
    if (error) throw error;
    if (!claimed?.length) return;

    const loaded = await loadNotice(bookingId);
    let sent = false;
    if (loaded && options.customerOnly) {
      sent = !loaded.notice.customerEmail || await sendBookingNotice({
        to: [loaded.notice.customerEmail],
        replyTo: loaded.notice.supplierFailed ? OWNER_EMAIL : loaded.companyEmail,
        ...customerCancelledCopy(loaded.notice),
      });
    } else if (loaded) {
      sent = await sendPair(
        loaded,
        customerCancelledCopy(loaded.notice),
        loaded.notice.supplierFailed ? supplierFailedCopy(loaded.notice) : rentalCancelledCopy(loaded.notice),
      );
    }
    if (!sent) {
      await db.from("bookings").update({ cancel_notice_sent_at: null }).eq("id", bookingId);
    }
  } catch (err) {
    console.error("[booking notice] cancelled", err);
    await db.from("bookings").update({ cancel_notice_sent_at: null }).eq("id", bookingId);
  }
}

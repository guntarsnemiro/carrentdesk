import { formatEur } from "@/lib/booking/money";

export type BookingNotice = {
  customerName: string;
  customerEmail: string | null;
  customerPhone: string;
  companyName: string;
  companyPhone: string | null;
  carPublic: string;
  carOffice: string;
  plate: string | null;
  pickup: string;
  returnAt: string;
  pickupPlace: string | null;
  returnPlace: string | null;
  flight: string | null;
  request: string | null;
  rentalTotal: number;
  /** What the rental total is made of: car, insurance, extras, fees. */
  priceLines?: { label: string; amount: number }[];
  insurance?: string | null;
  driverAge?: number | null;
  driverLicence?: string | null;
  /** "ID card AB123456" or "Passport AB123456". */
  idDocument?: string | null;
  deposit: number | null;
  fee: number;
  cancelUrl: string;
  /** Null for connected suppliers, who manage bookings in their own system. */
  officeUrl: string | null;
  /** True when the customer cancelled. False when the rental cancelled. */
  customerCancelled?: boolean;
  /** Booking number in the supplier's own system. */
  supplierNumber?: string | null;
  /** The supplier's system refused the paid booking. */
  supplierFailed?: boolean;
  supplierError?: string | null;
  /** The supplier's own booking was cancelled too. */
  supplierCancelled?: boolean;
};

export type NoticeLetter = { subject: string; text: string };

function depositSentence(deposit: number | null): string {
  if (deposit == null || deposit <= 0) return "Deposit at pickup: none.";
  return `Deposit at pickup: ${formatEur(deposit)}.`;
}

function tripLines(notice: BookingNotice, places: boolean): string[] {
  return [
    `Pickup: ${notice.pickup}`,
    `Return: ${notice.returnAt}`,
    places && notice.pickupPlace ? `Pickup place: ${notice.pickupPlace}` : null,
    places && notice.returnPlace ? `Return place: ${notice.returnPlace}` : null,
    notice.flight ? `Flight: ${notice.flight}` : null,
  ].filter((line): line is string => Boolean(line));
}

function priceLines(notice: BookingNotice): string[] {
  const rows = notice.priceLines ?? [];
  if (rows.length < 2) return [];
  return rows.map((row) => `  ${row.label}: ${formatEur(row.amount)}`);
}

function driverLines(notice: BookingNotice): string[] {
  return [
    `Customer: ${notice.customerName}`,
    notice.driverAge != null ? `Driver age: ${notice.driverAge}` : null,
    notice.driverLicence ? `Driving licence: ${notice.driverLicence}` : null,
    notice.idDocument ? notice.idDocument : null,
    `Phone: ${notice.customerPhone}`,
    notice.customerEmail ? `Email: ${notice.customerEmail}` : null,
  ].filter((line): line is string => Boolean(line));
}

/** Customer confirmation. Includes the confirmation fee and the cancel link. */
export function customerConfirmedCopy(notice: BookingNotice): NoticeLetter {
  const phone = notice.companyPhone ? ` Phone: ${notice.companyPhone}.` : "";
  const lines = [
    `${notice.carPublic} is booked with ${notice.companyName}.${phone}`,
    notice.supplierNumber ? `Booking number: ${notice.supplierNumber}` : null,
    ``,
    ...tripLines(notice, true),
    notice.insurance ? `Insurance: ${notice.insurance}` : null,
    notice.request ? `Your request: ${notice.request}` : null,
    ``,
    `Paid now: ${formatEur(notice.fee)}`,
    `This is the confirmation fee. It is not a deposit and it is not the rental.`,
    `Pay at pickup: ${formatEur(notice.rentalTotal)} to ${notice.companyName}.`,
    ...priceLines(notice),
    depositSentence(notice.deposit),
    ``,
    `To cancel, open this link. The confirmation fee is not returned:`,
    notice.cancelUrl,
    ``,
    `If ${notice.companyName} cannot provide a car, the confirmation fee is refunded to your card.`,
    ``,
    `— CarRentDesk`,
  ].filter((line): line is string => line !== null);
  return {
    subject: `Booking confirmed — ${notice.carPublic} — ${notice.companyName}`,
    text: lines.join("\n"),
  };
}

/** Rental confirmation. The confirmation fee is not included. */
export function rentalConfirmedCopy(notice: BookingNotice): NoticeLetter {
  const lines = [
    `Hi ${notice.companyName},`,
    ``,
    notice.supplierNumber
      ? `You have a new booking from CarRentDesk. It is already in your booking system as ${notice.supplierNumber}.`
      : `You have a new booking.`,
    ``,
    `Car: ${notice.carOffice}`,
    notice.plate ? `Plate: ${notice.plate}` : null,
    ``,
    ...tripLines(notice, true),
    notice.insurance ? `Insurance: ${notice.insurance}` : null,
    notice.request ? `Request: ${notice.request}` : null,
    ``,
    ...driverLines(notice),
    ``,
    `Collect at pickup: ${formatEur(notice.rentalTotal)}`,
    ...priceLines(notice),
    depositSentence(notice.deposit),
    ``,
    notice.officeUrl ? `Open the booking:` : null,
    notice.officeUrl,
    notice.officeUrl ? `` : null,
    notice.customerEmail
      ? `Reply to this email to reach ${notice.customerName}.`
      : `Call the customer on ${notice.customerPhone}.`,
    ``,
    `— CarRentDesk`,
  ].filter((line): line is string => line !== null);
  return {
    subject: `New booking — ${notice.carOffice} — ${notice.pickup}`,
    text: lines.join("\n"),
  };
}

/** Customer cancellation notice. Says whether the fee was refunded. */
export function customerCancelledCopy(notice: BookingNotice): NoticeLetter {
  const refunded = !notice.customerCancelled;
  const lines = [
    notice.supplierFailed
      ? `Sorry, ${notice.companyName} could not confirm ${notice.carPublic} for your dates, so this booking did not go through.`
      : notice.customerCancelled
        ? `Your booking of ${notice.carPublic} with ${notice.companyName} is cancelled.`
        : `${notice.companyName} cancelled your booking of ${notice.carPublic}.`,
    ``,
    ...tripLines(notice, false),
    ``,
    refunded
      ? `The confirmation fee of ${formatEur(notice.fee)} is refunded to your card.`
      : `The confirmation fee of ${formatEur(notice.fee)} is not returned.`,
    notice.supplierFailed ? `Please search again for another car. Need help? Reply to this email.` : null,
    ``,
    `— CarRentDesk`,
  ].filter((line): line is string => line !== null);
  return {
    subject: notice.supplierFailed ? `Booking not confirmed — ${notice.carPublic}` : `Booking cancelled — ${notice.carPublic}`,
    text: lines.join("\n"),
  };
}

/** Internal alert when a connected supplier refused a paid booking. Goes to CarRentDesk only. */
export function supplierFailedCopy(notice: BookingNotice): NoticeLetter {
  const lines = [
    `${notice.companyName}'s booking system refused a paid booking. The customer was refunded and told.`,
    ``,
    `Car: ${notice.carOffice}`,
    `Customer: ${notice.customerName}`,
    `Phone: ${notice.customerPhone}`,
    notice.customerEmail ? `Email: ${notice.customerEmail}` : null,
    ``,
    ...tripLines(notice, true),
    ``,
    `Supplier error: ${notice.supplierError ?? "unknown"}`,
    ``,
    `— CarRentDesk`,
  ].filter((line): line is string => line !== null);
  return {
    subject: `Supplier refused booking — ${notice.companyName} — ${notice.pickup}`,
    text: lines.join("\n"),
  };
}

/**
 * Internal alert when a rental-side cancellation left the fee refund waiting for
 * approval in Stripe. The customer has not been told yet.
 */
export function refundPendingCopy(notice: BookingNotice): NoticeLetter {
  const lines = [
    notice.supplierFailed
      ? `${notice.companyName}'s booking system refused a paid booking.`
      : `${notice.companyName} cancelled a paid booking.`,
    `The ${formatEur(notice.fee)} refund is waiting for your approval in Stripe. The customer has not been told yet.`,
    ``,
    `Car: ${notice.carOffice}`,
    `Customer: ${notice.customerName}`,
    `Phone: ${notice.customerPhone}`,
    notice.customerEmail ? `Email: ${notice.customerEmail}` : null,
    ``,
    ...tripLines(notice, true),
    notice.supplierError ? `` : null,
    notice.supplierError ? `Supplier error: ${notice.supplierError}` : null,
    ``,
    `Found another car for them? Reject the refund request in Stripe and contact the customer.`,
    `Otherwise approve it: the customer is then emailed that the fee is refunded.`,
    ``,
    `— CarRentDesk`,
  ].filter((line): line is string => line !== null);
  return {
    subject: `Refund to approve — ${notice.companyName} — ${notice.pickup}`,
    text: lines.join("\n"),
  };
}

/** Rental cancellation notice. No confirmation fee and no amount charged by CarRentDesk. */
export function rentalCancelledCopy(notice: BookingNotice): NoticeLetter {
  const lines = [
    `Hi ${notice.companyName},`,
    ``,
    notice.customerCancelled
      ? `${notice.customerName} cancelled this booking.`
      : `This booking is cancelled.`,
    ``,
    `Car: ${notice.carOffice}`,
    notice.plate ? `Plate: ${notice.plate}` : null,
    `Customer: ${notice.customerName}`,
    `Phone: ${notice.customerPhone}`,
    ``,
    ...tripLines(notice, false),
    notice.supplierNumber
      ? notice.supplierCancelled
        ? `Booking number in your system: ${notice.supplierNumber} (cancelled there too).`
        : `Booking number in your system: ${notice.supplierNumber}. Please cancel it there as well.`
      : null,
    ``,
    notice.officeUrl ? `Open the booking:` : null,
    notice.officeUrl,
    notice.officeUrl ? `` : null,
    `— CarRentDesk`,
  ].filter((line): line is string => line !== null);
  return {
    subject: `Booking cancelled — ${notice.carOffice} — ${notice.pickup}`,
    text: lines.join("\n"),
  };
}

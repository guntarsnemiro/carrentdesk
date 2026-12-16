import { NextResponse } from "next/server";
import { cancelOnlineBooking } from "@/lib/booking/cancel-online";
import { notifyBookingConfirmed } from "@/lib/booking/notices";
import { settleSupplierBooking } from "@/lib/booking/payment";
import { cancelRenteonBooking, findRenteonBookingNumber, renteonBookingActive } from "@/lib/renteon/booking";
import { renteonConfigured } from "@/lib/renteon/client";
import { createServiceRoleClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const STUCK_MINUTES = 15;

type Row = {
  id: string;
  status: string;
  external_status: string | null;
  external_number: string | null;
  external_connector_id: number | null;
  companies: { external_provider: string | null } | null;
};

/**
 * Vercel Cron → GET /api/cron/renteon (daily)
 * 1. Finish paid supplier bookings whose placement was interrupted.
 * 2. Cancel our booking (and refund the fee) when the supplier cancelled theirs.
 * 3. Retry supplier cancellations that failed.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return NextResponse.json({ error: "CRON_SECRET is not set." }, { status: 503 });
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  if (!renteonConfigured()) return NextResponse.json({ skipped: "Renteon is not configured." });

  const db = createServiceRoleClient();
  const stuckBefore = new Date(Date.now() - STUCK_MINUTES * 60 * 1000).toISOString();
  const summary = { placed: 0, recovered: 0, supplierCancelled: 0, cancelRetried: 0, errors: 0 };

  const { data: rows, error } = await db
    .from("bookings")
    .select("id, status, external_status, external_number, external_connector_id, companies(external_provider)")
    .eq("external_source", "renteon")
    .or(
      [
        `and(status.eq.confirmed,external_status.in.(pending,placing),external_synced_at.lt.${stuckBefore})`,
        `and(status.eq.confirmed,external_status.eq.pending,external_synced_at.is.null,fee_paid_at.lt.${stuckBefore})`,
        `and(status.eq.confirmed,external_status.eq.confirmed,end_at.gt.${new Date().toISOString()})`,
        `and(status.eq.confirmed,external_status.eq.cancelled)`,
        `and(status.eq.cancelled,external_status.in.(confirmed,cancel_failed))`,
      ].join(","),
    );
  if (error) {
    console.error("[cron/renteon] load", error);
    return NextResponse.json({ error: "Could not load bookings." }, { status: 500 });
  }

  for (const row of (rows ?? []) as unknown as Row[]) {
    try {
      const provider = row.companies?.external_provider;
      if (row.status === "cancelled") {
        if (await cancelRenteonBooking(row.id, "Cancelled via CarRentDesk")) summary.cancelRetried += 1;
        continue;
      }

      // Supplier cancelled earlier but our side did not finish (e.g. the run stopped mid-way).
      if (row.external_status === "cancelled") {
        await cancelOnlineBooking(row.id, "operator");
        summary.supplierCancelled += 1;
        continue;
      }

      if (row.external_status === "placing" && provider) {
        const number = await findRenteonBookingNumber(provider, row.id);
        if (number) {
          await db
            .from("bookings")
            .update({ external_status: "confirmed", external_number: number, external_error: null, external_synced_at: new Date().toISOString() })
            .eq("id", row.id);
          await notifyBookingConfirmed(row.id);
          summary.recovered += 1;
          continue;
        }
        await db.from("bookings").update({ external_status: "pending" }).eq("id", row.id).eq("external_status", "placing");
      }

      if (row.external_status === "pending" || row.external_status === "placing") {
        await settleSupplierBooking(row.id);
        summary.placed += 1;
        continue;
      }

      if (row.external_status === "confirmed" && row.external_number && row.external_connector_id) {
        const active = await renteonBookingActive(row.external_connector_id, row.external_number);
        if (active === false) {
          await db
            .from("bookings")
            .update({ external_status: "cancelled", external_synced_at: new Date().toISOString() })
            .eq("id", row.id);
          await cancelOnlineBooking(row.id, "operator");
          summary.supplierCancelled += 1;
        }
      }
    } catch (err) {
      summary.errors += 1;
      console.error("[cron/renteon]", row.id, err);
    }
  }

  return NextResponse.json(summary);
}

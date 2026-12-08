import "server-only";
import { createServiceRoleClient } from "@/lib/supabase/server";

/**
 * Kill switch for CarRentDesk "representative" supply (the seeded placeholder
 * cars). Stored in `platform_settings` under key `live_booking` so it can be
 * flipped instantly — from an admin toggle or by an operator via SQL — with no
 * deploy. Real rentals' cars are never affected by this switch.
 *
 *  ON         representative cars are live and bookable
 *  PAUSE_NEW  hidden from search / no new bookings (honor in-flight ones)
 *  OFF        fully hidden — site reverts to the directory-only experience
 *
 * `cityOverrides` lets a single weak city be pulled without touching the rest.
 */
export type LiveMode = "ON" | "PAUSE_NEW" | "OFF";

export type LiveBookingSettings = {
  mode: LiveMode;
  cityOverrides: Record<string, LiveMode>;
};

export async function getLiveBookingSettings(): Promise<LiveBookingSettings> {
  const db = createServiceRoleClient();
  const { data } = await db
    .from("platform_settings")
    .select("value")
    .eq("key", "live_booking")
    .maybeSingle();
  const v = (data?.value ?? {}) as { mode?: LiveMode; city_overrides?: Record<string, LiveMode> };
  return { mode: v.mode ?? "ON", cityOverrides: v.city_overrides ?? {} };
}

/** Representative cars need a partner arranged before pickup, so short-notice pickups are not offered. */
export const REPRESENTATIVE_MIN_NOTICE_HOURS = 48;

export function representativeNoticeMet(start: Date, now: Date): boolean {
  return start.getTime() - now.getTime() >= REPRESENTATIVE_MIN_NOTICE_HOURS * 60 * 60 * 1000;
}

/** Representative cars surface only when the effective mode is ON. */
export function representativeVisible(settings: LiveBookingSettings, city?: string | null): boolean {
  const effective = (city && settings.cityOverrides[city]) || settings.mode;
  return effective === "ON";
}

/**
 * Admin quick-add helper: copy car photos from ANY URL into our own Supabase
 * `vehicle-photos` bucket and link them to a car. Never store the external
 * link directly — the booking page only renders images hosted on Supabase.
 *
 * Usage:
 *   node scripts/ingest-car-photos.mjs <vehicleId> <url1> [url2] [url3] ...
 *
 * Example:
 *   node scripts/ingest-car-photos.mjs 5e521162-... \
 *     https://somerental.com/car-1.jpg https://somerental.com/car-2.jpg
 *
 * Behaviour:
 *   - Downloads each URL, uploads it to vehicle-photos/<companyId>/<vehicleId>/<uuid>.<ext>
 *   - REPLACES the car's photo_urls with the freshly stored Supabase URLs
 *   - Aborts without touching the DB if nothing could be downloaded
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";

const BUCKET = "vehicle-photos";

// --- read env from .env.local (no extra deps) ---
const env = Object.fromEntries(
  readFileSync(new URL("../.env.local", import.meta.url), "utf8")
    .split("\n")
    .filter((l) => l.trim() && !l.trim().startsWith("#"))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
    }),
);

const SUPABASE_URL = env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_ROLE = env.SUPABASE_SERVICE_ROLE_KEY;
if (!SUPABASE_URL || !SERVICE_ROLE) {
  console.error("Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY in .env.local");
  process.exit(1);
}

const [, , carId, ...urls] = process.argv;
if (!carId || urls.length === 0) {
  console.error("Usage: node scripts/ingest-car-photos.mjs <vehicleId> <url1> [url2] ...");
  process.exit(1);
}

const EXT_BY_TYPE = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
};

const db = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });

const { data: car, error: carErr } = await db
  .from("vehicles")
  .select("id, company_id")
  .eq("id", carId)
  .single();
if (carErr || !car) {
  console.error("Car not found:", carId, carErr?.message ?? "");
  process.exit(1);
}

const stored = [];
for (const url of urls) {
  if (stored.length >= 8) break;
  try {
    const res = await fetch(url);
    if (!res.ok) {
      console.error("skip (HTTP", res.status + ")", url);
      continue;
    }
    const type = (res.headers.get("content-type") || "").split(";")[0].trim();
    const ext = EXT_BY_TYPE[type] ?? "jpg";
    const buf = Buffer.from(await res.arrayBuffer());
    const path = `${car.company_id}/${car.id}/${crypto.randomUUID()}.${ext}`;
    const { error: upErr } = await db.storage.from(BUCKET).upload(path, buf, {
      contentType: type || "image/jpeg",
      upsert: false,
    });
    if (upErr) {
      console.error("upload failed:", url, upErr.message);
      continue;
    }
    const { data } = db.storage.from(BUCKET).getPublicUrl(path);
    stored.push(data.publicUrl);
    console.log("stored", data.publicUrl);
  } catch (e) {
    console.error("error:", url, e.message);
  }
}

if (stored.length === 0) {
  console.error("\nNothing stored — DB left unchanged.");
  process.exit(1);
}

const { error: updErr } = await db
  .from("vehicles")
  .update({ photo_urls: stored, updated_at: new Date().toISOString() })
  .eq("id", car.id);
if (updErr) {
  console.error("DB update failed:", updErr.message);
  process.exit(1);
}

console.log(`\nDone. ${stored.length} photo(s) stored on Supabase and linked to car ${car.id}.`);

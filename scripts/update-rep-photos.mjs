/**
 * Replace the representative-fleet photos with the real VW press images and
 * repoint every representative vehicle at the new (cache-busting) storage URL.
 *
 *   node scripts/update-rep-photos.mjs
 *
 * Idempotent. Uploads assets/class-<key>.jpg to vehicle-photos/representative/
 * <key>-r2.jpg and sets photo_urls for all representative vehicles of that
 * class (matched by model).
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";

const BUCKET = "vehicle-photos";
const ASSETS =
  "C:/Users/User/.cursor/projects/c-Users-User-Documents-GitHub-Carrentdesk/assets";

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
if (!SUPABASE_URL || !SERVICE_ROLE)
  throw new Error("Missing Supabase env in .env.local");

const db = createClient(SUPABASE_URL, SERVICE_ROLE, {
  auth: { persistSession: false },
});

// key -> the model string used for representative vehicles of that class
const CLASSES = [
  { key: "economy", model: "Golf or similar" },
  { key: "mid", model: "Passat or similar" },
  { key: "suv", model: "Tiguan or similar" },
  { key: "van", model: "Transporter or similar" },
];

async function main() {
  for (const c of CLASSES) {
    const buf = readFileSync(`${ASSETS}/class-${c.key}.jpg`);
    const path = `representative/${c.key}-r3.jpg`;
    const { error: upErr } = await db.storage
      .from(BUCKET)
      .upload(path, buf, { contentType: "image/jpeg", upsert: true });
    if (upErr) throw new Error(`upload ${c.key}: ${upErr.message}`);
    const url = db.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;

    const { data, error: updErr } = await db
      .from("vehicles")
      .update({ photo_urls: [url], updated_at: new Date().toISOString() })
      .eq("is_representative", true)
      .eq("model", c.model)
      .select("id");
    if (updErr) throw new Error(`update ${c.key}: ${updErr.message}`);
    console.log(`  ${c.key}: ${data?.length ?? 0} cars -> ${url}`);
  }
  console.log("Done.");
}

main().then(() => process.exit(0));

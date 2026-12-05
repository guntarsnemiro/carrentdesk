// Dev check (preview only):  npx tsx --env-file=.env.local scripts/try-website-import.ts <url>
// Dev check (full write to a throwaway company, then cleanup): add --apply <citySlug>
// `server-only` is a Next.js built-in; stub it via NODE_PATH for plain Node runs.
import { createClient } from "@supabase/supabase-js";
import { draftFromWebsite } from "@/lib/website-import";
import { applyWebsiteDraft, IMPORT_COMPANY_COLUMNS, sanitizeDraft, type Db, type ImportCompany } from "@/lib/website-import-apply";
import { DRAFT_BRAND } from "@/lib/onboarding";

const url = process.argv[2] ?? "https://varnarentals.eu";
const applyIdx = process.argv.indexOf("--apply");
const city = applyIdx > -1 ? process.argv[applyIdx + 1] : null;

async function main() {
  const started = Date.now();
  const draft = await draftFromWebsite(url);
  console.log(JSON.stringify(draft, null, 2));
  console.log(`\n${draft.cars.length} cars, ${draft.pagesRead.length} pages, ${((Date.now() - started) / 1000).toFixed(1)}s`);
  if (!city) return;

  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  }) as unknown as Db;
  const { data: sample } = await db.from("companies").select("country").eq("city", city).limit(1).single();
  const { data: created, error } = await db
    .from("companies")
    .insert({
      name: DRAFT_BRAND,
      slug: `draft-import-test-${Date.now()}`,
      city,
      country: sample!.country,
      onboarding_step: 0,
      is_representative: false,
    })
    .select(IMPORT_COMPANY_COLUMNS)
    .single();
  if (error || !created) throw error;
  const id = (created as ImportCompany).id;
  try {
    const t = Date.now();
    const result = await applyWebsiteDraft(db, created as ImportCompany, sanitizeDraft(draft));
    console.log("\nAPPLY RESULT", JSON.stringify(result, null, 2), `${((Date.now() - t) / 1000).toFixed(1)}s`);
    const [company, places, cars, insurance, offer] = await Promise.all([
      db.from("companies").select("name, slug, invoice_legal_name, phone, email, website, address, onboarding_step, listed_at").eq("id", id).single(),
      db.from("locations").select("kind, name, address, lat, lng, opens_at, closes_at, pickup_allowed, delivery_fee, iata_code").eq("company_id", id),
      db.from("vehicles").select("make, model, year, category, rate_1_day, deposit_basic, photo_urls").eq("company_id", id),
      db.from("company_insurance_options").select("code, price").eq("company_id", id),
      db.from("company_booking_offers").select("pay_cash, pay_card, pay_credit_card, deposit_pay_cash, deposit_pay_card, min_driver_age, city_delivery_enabled, city_delivery_price").eq("company_id", id).maybeSingle(),
    ]);
    console.log("\nCOMPANY", company.data);
    console.log("PLACES", places.data);
    console.log("CARS", (cars.data ?? []).map((v) => ({ ...v, photo_urls: v.photo_urls?.length })));
    console.log("PHOTO SAMPLE", cars.data?.[0]?.photo_urls?.[0]);
    console.log("INSURANCE", insurance.data);
    console.log("OFFER", offer.data);
  } finally {
    const { data: files } = await db.storage.from("vehicle-photos").list(id, { limit: 100 });
    for (const folder of files ?? []) {
      const { data: inner } = await db.storage.from("vehicle-photos").list(`${id}/${folder.name}`);
      const paths = (inner ?? []).map((f) => `${id}/${folder.name}/${f.name}`);
      if (paths.length) await db.storage.from("vehicle-photos").remove(paths);
    }
    await db.from("vehicles").delete().eq("company_id", id);
    await db.from("locations").delete().eq("company_id", id);
    await db.from("company_insurance_options").delete().eq("company_id", id);
    await db.from("company_booking_offers").delete().eq("company_id", id);
    await db.from("companies").delete().eq("id", id);
    console.log("\ncleaned up test company", id);
  }
}

main().catch((err) => {
  console.error("FAILED:", err);
  process.exit(1);
});

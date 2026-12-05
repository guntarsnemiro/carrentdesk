// Creates (or resets) an unlisted demo operator account at the start of setup.
// npx tsx --env-file=.env.local scripts/create-demo-operator.ts <email> <citySlug>
import { randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const email = process.argv[2] ?? "demo-import@carrentdesk.com";
const city = process.argv[3] ?? "varna";
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false },
});

async function main() {
  const password = `Demo-${randomBytes(6).toString("base64url")}`;
  const { data: list } = await db.auth.admin.listUsers({ perPage: 1000 });
  let user = list?.users.find((u) => u.email === email) ?? null;
  if (user) {
    await db.auth.admin.updateUserById(user.id, { password });
    const { data: members } = await db.from("company_members").select("company_id").eq("user_id", user.id);
    for (const m of members ?? []) {
      const id = m.company_id;
      const { data: folders } = await db.storage.from("vehicle-photos").list(id, { limit: 100 });
      for (const f of folders ?? []) {
        const { data: inner } = await db.storage.from("vehicle-photos").list(`${id}/${f.name}`);
        const paths = (inner ?? []).map((x) => `${id}/${f.name}/${x.name}`);
        if (paths.length) await db.storage.from("vehicle-photos").remove(paths);
      }
      await db.from("vehicles").delete().eq("company_id", id);
      await db.from("locations").delete().eq("company_id", id);
      await db.from("company_insurance_options").delete().eq("company_id", id);
      await db.from("company_booking_offers").delete().eq("company_id", id);
      await db.from("company_members").delete().eq("company_id", id);
      await db.from("companies").delete().eq("id", id);
    }
  } else {
    const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user) throw error;
    user = data.user;
  }

  const { data: sample } = await db.from("companies").select("country").eq("city", city).limit(1).single();
  const { data: company, error } = await db
    .from("companies")
    .insert({
      name: "New rental",
      slug: `draft-${user.id.replace(/-/g, "").slice(0, 12)}`,
      status: "claimed",
      city,
      country: sample!.country,
      phone: null,
      email: null,
      contact_person: "Demo",
      pipeline_stage: "active",
      listed_at: null,
      onboarding_step: 0,
      claimed_at: new Date().toISOString(),
      claimed_by_user_id: user.id,
    })
    .select("id")
    .single();
  if (error || !company) throw error;
  await db.from("company_members").insert({ user_id: user.id, company_id: company.id, role: "owner" });
  console.log(JSON.stringify({ email, password, city, companyId: company.id }));
}

main().catch((err) => {
  console.error("FAILED:", err);
  process.exit(1);
});

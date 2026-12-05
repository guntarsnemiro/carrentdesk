import { NextResponse } from "next/server";
import { createAuthServerClient } from "@/lib/supabase/auth-server";
import { createServiceRoleClient } from "@/lib/supabase/server";
import { draftFromWebsite, WebsiteImportError } from "@/lib/website-import";
import {
  applyWebsiteDraft,
  IMPORT_COMPANY_COLUMNS,
  sanitizeDraft,
  type ImportCompany,
} from "@/lib/website-import-apply";

// Crawling a few pages + the AI extraction + copying photos takes 10–40s.
export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    const authClient = await createAuthServerClient();
    const { data: { user } } = await authClient.auth.getUser();
    if (!user) return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });

    const body = await req.json();
    const companyId = typeof body.companyId === "string" ? body.companyId : "";
    const db = createServiceRoleClient();
    const { data: membership } = await db
      .from("company_members")
      .select("role")
      .eq("user_id", user.id)
      .eq("company_id", companyId)
      .maybeSingle();
    if (!membership) return NextResponse.json({ error: "Company not found." }, { status: 404 });
    const { data: company } = await db
      .from("companies")
      .select(IMPORT_COMPANY_COLUMNS)
      .eq("id", companyId)
      .maybeSingle();
    if (!company) return NextResponse.json({ error: "Company not found." }, { status: 404 });

    if (body.action === "preview") {
      const url = typeof body.url === "string" ? body.url : "";
      const draft = await draftFromWebsite(url);
      return NextResponse.json({ draft });
    }
    if (body.action === "apply") {
      const result = await applyWebsiteDraft(db, company as ImportCompany, sanitizeDraft(body.draft));
      return NextResponse.json({ ok: true, ...result });
    }
    return NextResponse.json({ error: "Unknown import action." }, { status: 400 });
  } catch (err) {
    if (err instanceof WebsiteImportError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    console.error("website import failed", err);
    return NextResponse.json({ error: "The import failed. Please try again." }, { status: 500 });
  }
}

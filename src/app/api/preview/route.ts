import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { PREVIEW_COOKIE, getRenteonSettings } from "@/lib/renteon/live";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * GET /api/preview?key=<secret>&next=/tirana
 * Turns on preview of suppliers that are connected but not live yet, for this
 * browser only. `key=off` turns it off again.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const key = url.searchParams.get("key") ?? "";
  const nextParam = url.searchParams.get("next") ?? "/";
  const next = nextParam.startsWith("/") && !nextParam.startsWith("//") ? nextParam : "/";
  const res = NextResponse.redirect(new URL(next, url.origin));

  if (key === "off") {
    res.cookies.delete(PREVIEW_COOKIE);
    return res;
  }
  const { previewKey } = await getRenteonSettings();
  if (!previewKey || !key || !sameSecret(key, previewKey)) {
    return NextResponse.json({ error: "Preview link is not valid." }, { status: 403 });
  }
  res.cookies.set(PREVIEW_COOKIE, previewKey, {
    httpOnly: true,
    secure: url.protocol === "https:",
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });
  return res;
}

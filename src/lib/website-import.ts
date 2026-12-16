/**
 * Website → onboarding draft.
 *
 * Reads a rental's own website (homepage + the few pages most likely to hold
 * the fleet, prices, contact details and terms) and asks an LLM to extract a
 * structured onboarding draft: company details, office + hours, pickup
 * options, payment rules, full insurance and the car list with photos.
 *
 * The draft is only a proposal. `applyWebsiteDraft` (in the import route)
 * writes it, filling blanks only, after the operator has reviewed it.
 */

import "server-only";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { normalizeHomepage } from "@/lib/onboarding";

const USER_AGENT =
  "Mozilla/5.0 (compatible; CarRentDeskImporter/1.0; +https://carrentdesk.com)";
const PAGE_TIMEOUT_MS = 12_000;
const MAX_HTML_BYTES = 1_500_000;
const MAX_SUBPAGES = 5;
const MAX_TEXT_PER_PAGE = 14_000;
const MAX_IMAGES = 150;

export const CAR_CATEGORIES = [
  "economy", "compact", "midsize", "suv", "van", "luxury", "electric", "cargo", "other",
] as const;
export const CAR_FUELS = ["petrol", "diesel", "hybrid", "electric", "lpg"] as const;
export const CAR_TRANSMISSIONS = ["automatic", "manual"] as const;

export type DraftCar = {
  make: string;
  model: string;
  year: number | null;
  category: (typeof CAR_CATEGORIES)[number];
  fuel: (typeof CAR_FUELS)[number] | null;
  seats: number | null;
  transmission: (typeof CAR_TRANSMISSIONS)[number] | null;
  dailyPrice: number | null;
  weeklyPrice: number | null;
  monthlyPrice: number | null;
  deposit: number | null;
  currency: string | null;
  photoUrls: string[];
};

export type PaidOption = { offered: boolean; fee: number | null; free: boolean };

export type WebsiteDraft = {
  homepage: string;
  company: {
    brandName: string | null;
    legalName: string | null;
    description: string | null;
    phone: string | null;
    email: string | null;
    address: string | null;
    alwaysOpen: boolean | null;
    opensAt: string | null;
    closesAt: string | null;
  };
  pickup: {
    officePickup: boolean;
    airportDelivery: PaidOption;
    cityDelivery: PaidOption;
  };
  payment: {
    cash: boolean | null;
    debitCard: boolean | null;
    creditCard: boolean | null;
    depositCash: boolean | null;
    depositCard: boolean | null;
    minDriverAge: number | null;
  };
  fullInsurance: { offered: boolean; pricePerDay: number | null; noDeposit: boolean };
  cars: DraftCar[];
  notes: string[];
  pagesRead: string[];
};

export class WebsiteImportError extends Error {}

// ── Network safety ──────────────────────────────────────────────────────────

function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    if (v === "::1" || v === "::") return true;
    if (v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80")) return true;
    const mapped = v.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    return mapped ? isPrivateAddress(mapped[1]) : false;
  }
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 10 || a === 127 || a === 0 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    a >= 224
  );
}

/** Only public http(s) hosts — never localhost or internal network addresses. */
export async function assertPublicUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new WebsiteImportError("That link is not a valid web address.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new WebsiteImportError("Only http and https links are supported.");
  }
  if (url.username || url.password) throw new WebsiteImportError("That link is not supported.");
  const host = url.hostname;
  if (isIP(host) || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new WebsiteImportError("That link is not supported.");
  }
  const addresses = await lookup(host, { all: true }).catch(() => []);
  if (addresses.length === 0) throw new WebsiteImportError(`Could not find the website ${host}.`);
  if (addresses.some((a) => isPrivateAddress(a.address))) {
    throw new WebsiteImportError("That link is not supported.");
  }
  return url;
}

async function fetchHtml(raw: string): Promise<{ url: string; html: string } | null> {
  const url = await assertPublicUrl(raw);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/xhtml+xml" },
      redirect: "follow",
      signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
      cache: "no-store",
    });
    if (!res.ok) return null;
    if (!(res.headers.get("content-type") ?? "").includes("html")) return null;
    // Redirects may land on another host — re-check it before trusting the body.
    await assertPublicUrl(res.url);
    const html = (await res.text()).slice(0, MAX_HTML_BYTES);
    return { url: res.url, html };
  } catch (err) {
    if (err instanceof WebsiteImportError) throw err;
    return null;
  }
}

/** JS-rendered sites return almost no HTML text; a reader proxy renders them. */
async function fetchRendered(raw: string): Promise<string | null> {
  try {
    const res = await fetch(`https://r.jina.ai/${raw}`, {
      headers: { Accept: "text/plain", "X-Return-Format": "markdown" },
      signal: AbortSignal.timeout(25_000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    return (await res.text()).slice(0, MAX_HTML_BYTES);
  } catch {
    return null;
  }
}

// ── HTML parsing (deliberately dependency-free) ─────────────────────────────

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&euro;/g, "€")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<(script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<\/(p|div|li|tr|h[1-6]|section|article|header|footer|td|th)>|<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

function attr(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return m ? decodeEntities(m[2] ?? m[3] ?? m[4] ?? "") : null;
}

function absolute(href: string, base: string): string | null {
  try {
    const u = new URL(href, base);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    u.hash = "";
    return u.toString();
  } catch {
    return null;
  }
}

type PageImage = { url: string; alt: string };

function extractImages(html: string, base: string): PageImage[] {
  const out: PageImage[] = [];
  for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0];
    const srcset = attr(tag, "data-srcset") ?? attr(tag, "srcset");
    const src =
      attr(tag, "data-src") ?? attr(tag, "data-lazy-src") ?? attr(tag, "src") ??
      srcset?.split(",").pop()?.trim().split(/\s+/)[0] ?? null;
    if (!src || src.startsWith("data:")) continue;
    const width = Number(attr(tag, "width") ?? "0");
    if (width > 0 && width < 120) continue;
    const url = absolute(src, base);
    if (!url || /\.svg(\?|$)/i.test(url) || /logo|icon|sprite|flag|avatar/i.test(url)) continue;
    out.push({ url, alt: (attr(tag, "alt") ?? attr(tag, "title") ?? "").slice(0, 120) });
  }
  for (const m of html.matchAll(/background(?:-image)?\s*:\s*url\((['"]?)([^'")]+)\1\)/gi)) {
    const url = absolute(m[2], base);
    if (url && !/\.svg(\?|$)/i.test(url)) out.push({ url, alt: "" });
  }
  return out;
}

function extractMarkdownImages(md: string, base: string): PageImage[] {
  const out: PageImage[] = [];
  for (const m of md.matchAll(/!\[([^\]]*)\]\(([^)\s]+)/g)) {
    const url = absolute(m[2], base);
    if (url && !/\.svg(\?|$)/i.test(url) && !/logo|icon/i.test(url)) out.push({ url, alt: m[1].slice(0, 120) });
  }
  return out;
}

/** "cars.varnarentals.eu" and "www.varnarentals.eu" share "varnarentals.eu". */
function siteKey(host: string): string {
  return host.toLowerCase().replace(/^www\./, "").split(".").slice(-2).join(".");
}

const LINK_HINTS =
  /fleet|cars?\b|vehicles?|auto|models?|price|pricing|rates?|tariff|offers?|rent|booking|contact|about|terms|conditions|insurance|faq|deposit|flot|autopark|avto|авто|автомобил|цени|контакт|услов|preise|fahrzeug|kontakt|prix|voiture|tarif|prezzi|noleggio|precios|coches|cenas|auto[- ]?noma/i;

/** Sections of multi-business sites that never hold rental cars. */
const NOT_CARS =
  /apartment|accommodation|hotel|villa|room|bikes?\b|bicycle|scooter|moto|quad|boat|yacht|tour|excursion|blog|news|privacy|cookie|login|account/i;

function pickSubpages(html: string, base: string, isMarkdown: boolean): string[] {
  const baseHost = new URL(base).hostname;
  const scored = new Map<string, number>();
  const links = isMarkdown
    ? [...html.matchAll(/(?<!!)\[([^\]]*)\]\(([^)\s]+)/g)].map((m) => ({ href: m[2], text: m[1] }))
    : [...html.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)].map((m) => ({
        href: attr(m[0], "href") ?? "",
        text: htmlToText(m[1]),
      }));
  for (const { href, text } of links) {
    const url = absolute(href, base);
    if (!url) continue;
    const u = new URL(url);
    if (siteKey(u.hostname) !== siteKey(baseHost)) continue;
    if (/\.(pdf|jpe?g|png|webp|gif|zip|docx?)$/i.test(u.pathname)) continue;
    if (u.toString().replace(/\/$/, "") === base.replace(/\/$/, "")) continue;
    const hay = `${u.hostname} ${u.pathname} ${text}`;
    if (!LINK_HINTS.test(hay) || NOT_CARS.test(`${u.hostname} ${u.pathname}`)) continue;
    let score = 1;
    if (/fleet|cars?\b|vehicles?|models?|flot|автомобил|fahrzeug|voiture|coches/i.test(hay)) score += 3;
    if (/price|rates?|tariff|цени|preise|prix|tarif|prezzi|precios/i.test(hay)) score += 2;
    if (/terms|conditions|insurance|deposit|услов/i.test(hay)) score += 2;
    if (/contact|kontakt|контакт/i.test(hay)) score += 1;
    if (u.hostname !== baseHost) score += 2; // e.g. a separate cars.* booking subdomain
    scored.set(u.toString(), Math.max(scored.get(u.toString()) ?? 0, score));
  }
  return [...scored.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_SUBPAGES)
    .map(([url]) => url);
}

type ReadPage = { url: string; text: string; images: PageImage[] };

/** SPAs (React/Vue/Vite) ship a mount point plus SEO filler; the fleet only exists after JS runs. */
function looksLikeAppShell(html: string): boolean {
  return (
    /<div[^>]+id=["'](root|app|__next|__nuxt|svelte)["']/i.test(html) &&
    /<script[^>]+type=["']module["']|\/_next\/static\/|\/_nuxt\//i.test(html)
  );
}

async function readPage(raw: string): Promise<{ page: ReadPage; links: string[] } | null> {
  const fetched = await fetchHtml(raw);
  const text = fetched ? htmlToText(fetched.html) : "";
  const needsRender = !fetched || text.length < 400 || (looksLikeAppShell(fetched.html) && text.length < 3000);
  if (fetched && !needsRender) {
    return {
      page: { url: fetched.url, text, images: extractImages(fetched.html, fetched.url) },
      links: pickSubpages(fetched.html, fetched.url, false),
    };
  }
  const md = await fetchRendered(raw);
  if (md && md.length > text.length) {
    return {
      page: { url: raw, text: md, images: extractMarkdownImages(md, raw) },
      links: pickSubpages(md, raw, true),
    };
  }
  if (!fetched) return null;
  return {
    page: { url: fetched.url, text, images: extractImages(fetched.html, fetched.url) },
    links: pickSubpages(fetched.html, fetched.url, false),
  };
}

async function crawl(homepage: string): Promise<ReadPage[]> {
  const home = await readPage(homepage);
  if (!home) throw new WebsiteImportError("We could not open that website. Check the link and try again.");
  const subpages = await Promise.all(
    home.links.map((url) => readPage(url).catch(() => null)),
  );
  return [home.page, ...subpages.filter((p): p is NonNullable<typeof p> => p != null).map((p) => p.page)];
}

// ── LLM extraction ──────────────────────────────────────────────────────────

const nullable = (type: string) => ({ type: [type, "null"] });
const paidOption = {
  type: "object",
  additionalProperties: false,
  required: ["offered", "fee", "free"],
  properties: { offered: { type: "boolean" }, fee: nullable("number"), free: { type: "boolean" } },
};

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["company", "pickup", "payment", "fullInsurance", "cars", "notes"],
  properties: {
    company: {
      type: "object",
      additionalProperties: false,
      required: ["brandName", "legalName", "description", "phone", "email", "address", "alwaysOpen", "opensAt", "closesAt"],
      properties: {
        brandName: nullable("string"),
        legalName: nullable("string"),
        description: nullable("string"),
        phone: nullable("string"),
        email: nullable("string"),
        address: nullable("string"),
        alwaysOpen: nullable("boolean"),
        opensAt: nullable("string"),
        closesAt: nullable("string"),
      },
    },
    pickup: {
      type: "object",
      additionalProperties: false,
      required: ["officePickup", "airportDelivery", "cityDelivery"],
      properties: { officePickup: { type: "boolean" }, airportDelivery: paidOption, cityDelivery: paidOption },
    },
    payment: {
      type: "object",
      additionalProperties: false,
      required: ["cash", "debitCard", "creditCard", "depositCash", "depositCard", "minDriverAge"],
      properties: {
        cash: nullable("boolean"),
        debitCard: nullable("boolean"),
        creditCard: nullable("boolean"),
        depositCash: nullable("boolean"),
        depositCard: nullable("boolean"),
        minDriverAge: nullable("integer"),
      },
    },
    fullInsurance: {
      type: "object",
      additionalProperties: false,
      required: ["offered", "pricePerDay", "noDeposit"],
      properties: { offered: { type: "boolean" }, pricePerDay: nullable("number"), noDeposit: { type: "boolean" } },
    },
    cars: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["make", "model", "year", "category", "fuel", "seats", "transmission", "dailyPrice", "weeklyPrice", "monthlyPrice", "deposit", "currency", "imageIds"],
        properties: {
          make: { type: "string" },
          model: { type: "string" },
          year: nullable("integer"),
          category: { type: "string", enum: [...CAR_CATEGORIES] },
          fuel: { type: ["string", "null"], enum: [...CAR_FUELS, null] },
          seats: nullable("integer"),
          transmission: { type: ["string", "null"], enum: [...CAR_TRANSMISSIONS, null] },
          dailyPrice: nullable("number"),
          weeklyPrice: nullable("number"),
          monthlyPrice: nullable("number"),
          deposit: nullable("number"),
          currency: nullable("string"),
          imageIds: { type: "array", items: { type: "integer" } },
        },
      },
    },
    notes: { type: "array", items: { type: "string" } },
  },
} as const;

const INSTRUCTIONS = `You extract onboarding data for a car rental company from the text of its own website.
Rules:
- Use ONLY facts stated on the pages. Never invent values; use null when a value is not stated.
- brandName: the name customers know. legalName: the registered company name (e.g. "SIA ...", "EOOD", "Ltd") only if stated.
- description: max 260 characters, plain English, factual, written about the company (third person), based only on the site.
- phone in international format if possible. opensAt/closesAt as 24-hour "HH:MM". alwaysOpen true only if the site says 24/7.
- address: the office street address with city, as written on the site.
- Pickup options: offered=true only if the site says it offers it. fee = the stated price in EUR; free=true only if the site says it is free.
- payment: true/false only when the site says so, otherwise null.
- fullInsurance: offered=true if the site sells a full/super/zero-excess cover. pricePerDay only if a per-day price is stated. noDeposit=true if that cover removes the deposit.
- cars: one entry per distinct CAR model offered for rent (cars, SUVs, vans only — never scooters, motorbikes, bicycles, quads, boats or apartments). Prices are per car:
  dailyPrice = price per day for a short (1-3 day) rental; if only one "from X/day" price exists, use it.
  weeklyPrice = TOTAL price for 7 days if stated or derivable from a per-day price for 7+ days, else null.
  monthlyPrice = TOTAL price for 30 days if stated or derivable, else null.
  deposit = the security deposit for that car (or the general deposit if one applies to all cars).
  currency = ISO code of the prices (e.g. EUR).
  category: economy (small city cars), compact, midsize (sedans/estates), suv, van (7-9 seat passenger), luxury (premium/sports), electric, cargo, other.
  transmission = "automatic" or "manual" only if the site states it for that car (e.g. "Automatic", "AT", "DSG", "Manual", "MT", "6-speed manual"); electric cars are automatic; otherwise null.
  imageIds = ids of the images that show THIS car (match by alt text, file name or position). Max 4. Empty if none match.
- notes: short English notes on anything important that was unclear or missing (e.g. "No deposit amounts stated").`;

function buildPrompt(pages: ReadPage[]): { content: string; images: string[] } {
  const images: string[] = [];
  const seen = new Set<string>();
  const parts = pages.map((page, i) => {
    const lines: string[] = [];
    for (const img of page.images) {
      if (seen.has(img.url) || images.length >= MAX_IMAGES) continue;
      seen.add(img.url);
      images.push(img.url);
      const file = img.url.split("/").pop()?.split("?")[0] ?? "";
      lines.push(`[${images.length - 1}] ${file}${img.alt ? ` — alt: ${img.alt}` : ""}`);
    }
    return `=== PAGE ${i + 1}: ${page.url}\nTEXT:\n${page.text.slice(0, MAX_TEXT_PER_PAGE)}\nIMAGES:\n${lines.join("\n") || "(none)"}`;
  });
  return { content: parts.join("\n\n"), images };
}

type LlmOutput = Omit<WebsiteDraft, "homepage" | "pagesRead" | "cars"> & {
  cars: (Omit<DraftCar, "photoUrls"> & { imageIds: number[] })[];
};

async function extractWithLlm(content: string): Promise<LlmOutput> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new WebsiteImportError("Website import is not configured.");
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(90_000),
    body: JSON.stringify({
      model: process.env.OPENAI_IMPORT_MODEL || "gpt-4o-mini",
      temperature: 0,
      messages: [
        { role: "system", content: INSTRUCTIONS },
        { role: "user", content },
      ],
      response_format: {
        type: "json_schema",
        json_schema: { name: "rental_onboarding", strict: true, schema: SCHEMA },
      },
    }),
  });
  if (!res.ok) {
    console.error("website import LLM error", res.status, await res.text().catch(() => ""));
    throw new WebsiteImportError("Could not read the website right now. Please try again.");
  }
  const json = await res.json();
  const raw = json?.choices?.[0]?.message?.content;
  if (typeof raw !== "string") throw new WebsiteImportError("Could not read the website right now.");
  return JSON.parse(raw) as LlmOutput;
}

// ── Public API ──────────────────────────────────────────────────────────────

const positive = (n: number | null | undefined) =>
  typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;

const clockOrNull = (v: string | null) => (v && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null);

export async function draftFromWebsite(rawUrl: string): Promise<WebsiteDraft> {
  let homepage: string;
  try {
    homepage = normalizeHomepage(rawUrl);
  } catch (err) {
    throw new WebsiteImportError(err instanceof Error ? err.message : "Enter a website link.");
  }
  const pages = await crawl(homepage);
  const { content, images } = buildPrompt(pages);
  const out = await extractWithLlm(content);

  const thisYear = new Date().getFullYear();
  const cars: DraftCar[] = out.cars
    .filter((c) => c.make.trim() && c.model.trim())
    .slice(0, 40)
    .map((c) => ({
      make: c.make.trim(),
      model: c.model.trim(),
      year: c.year && c.year >= 1980 && c.year <= thisYear + 1 ? c.year : null,
      category: CAR_CATEGORIES.includes(c.category) ? c.category : "other",
      fuel: c.fuel && CAR_FUELS.includes(c.fuel) ? c.fuel : null,
      seats: c.seats && c.seats > 0 && c.seats < 30 ? c.seats : null,
      transmission: c.transmission && CAR_TRANSMISSIONS.includes(c.transmission) ? c.transmission : c.fuel === "electric" ? "automatic" : null,
      dailyPrice: positive(c.dailyPrice),
      weeklyPrice: positive(c.weeklyPrice),
      monthlyPrice: positive(c.monthlyPrice),
      deposit: typeof c.deposit === "number" && c.deposit >= 0 ? Math.round(c.deposit) : null,
      currency: c.currency?.toUpperCase() ?? null,
      photoUrls: [...new Set(c.imageIds.filter((id) => images[id]).map((id) => images[id]))].slice(0, 4),
    }));

  return {
    homepage,
    company: {
      ...out.company,
      description: out.company.description?.slice(0, 280) ?? null,
      opensAt: clockOrNull(out.company.opensAt),
      closesAt: clockOrNull(out.company.closesAt),
    },
    pickup: out.pickup,
    payment: {
      ...out.payment,
      minDriverAge:
        out.payment.minDriverAge && out.payment.minDriverAge >= 18 && out.payment.minDriverAge <= 30
          ? out.payment.minDriverAge
          : null,
    },
    fullInsurance: { ...out.fullInsurance, pricePerDay: positive(out.fullInsurance.pricePerDay) },
    cars,
    notes: out.notes.slice(0, 8),
    pagesRead: pages.map((p) => p.url),
  };
}

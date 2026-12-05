"use client";

import { useEffect, useState } from "react";
import type { WebsiteDraft } from "@/lib/website-import";

type ApplyResult = {
  carsAdded: number;
  photosAdded: number;
  officeAdded: boolean;
  skipped: string[];
  warnings: string[];
};

const LOADING_STEPS = [
  "Opening your website…",
  "Reading your fleet and price pages…",
  "Finding cars, prices and deposits…",
  "Matching photos to each car…",
  "Almost there…",
];

const eur = (n: number) => `€${Number.isInteger(n) ? n : n.toFixed(2)}`;

async function call(body: Record<string, unknown>) {
  const res = await fetch("/api/setup/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? "Something went wrong.");
  return json;
}

export function WebsiteImport({ companyId, defaultOpen }: { companyId: string; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const [url, setUrl] = useState("");
  const [phase, setPhase] = useState<"idle" | "reading" | "preview" | "applying" | "done">("idle");
  const [loadingStep, setLoadingStep] = useState(0);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<WebsiteDraft | null>(null);
  const [picked, setPicked] = useState<boolean[]>([]);
  const [deposit, setDeposit] = useState("");
  const [result, setResult] = useState<ApplyResult | null>(null);

  useEffect(() => {
    if (phase !== "reading") return;
    const t = setInterval(() => setLoadingStep((s) => Math.min(s + 1, LOADING_STEPS.length - 1)), 2500);
    return () => clearInterval(t);
  }, [phase]);

  async function read(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setLoadingStep(0);
    setPhase("reading");
    try {
      const { draft } = (await call({ action: "preview", companyId, url })) as { draft: WebsiteDraft };
      setDraft(draft);
      setPicked(draft.cars.map((car) => car.dailyPrice != null));
      setPhase("preview");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read the website.");
      setPhase("idle");
    }
  }

  async function apply() {
    if (!draft) return;
    setError("");
    setPhase("applying");
    try {
      const fallbackDeposit = deposit.trim() === "" ? null : Number(deposit);
      const cars = draft.cars
        .filter((_, i) => picked[i])
        .map((car) => (car.deposit == null && fallbackDeposit != null ? { ...car, deposit: fallbackDeposit } : car));
      const res = (await call({ action: "apply", companyId, draft: { ...draft, cars } })) as ApplyResult;
      setResult(res);
      setPhase("done");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not import.");
      setPhase("preview");
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="mb-6 flex w-full items-center justify-between rounded-xl border border-brand-200 bg-brand-50 px-4 py-3 text-left text-sm font-medium text-brand-900 hover:bg-brand-100"
      >
        <span>✨ Have a website? Fill everything from one link</span>
        <span aria-hidden>→</span>
      </button>
    );
  }

  return (
    <section className="mb-8 rounded-2xl border border-brand-200 bg-gradient-to-b from-brand-50 to-white p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-brand-950">✨ Set up from your website</h2>
          <p className="mt-1 text-sm text-neutral-600">
            Paste your website link. We read it and fill in your company details, office, cars, prices,
            deposits and photos. You review everything before it is saved.
          </p>
        </div>
        {phase === "idle" && (
          <button type="button" onClick={() => setOpen(false)} className="text-xs text-neutral-400 hover:text-neutral-600">
            Hide
          </button>
        )}
      </div>

      {(phase === "idle" || phase === "reading") && (
        <form onSubmit={read} className="mt-4 flex flex-col gap-2 sm:flex-row">
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="yourrental.com"
            disabled={phase === "reading"}
            required
            className="block w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
          />
          <button
            type="submit"
            disabled={phase === "reading"}
            className="shrink-0 rounded-lg bg-brand-700 px-5 py-2 text-sm font-semibold text-white hover:bg-brand-800 disabled:opacity-60"
          >
            {phase === "reading" ? "Reading…" : "Read my website"}
          </button>
        </form>
      )}

      {phase === "reading" && (
        <p className="mt-3 flex items-center gap-2 text-sm text-brand-800">
          <span className="size-3 animate-spin rounded-full border-2 border-brand-300 border-t-brand-700" />
          {LOADING_STEPS[loadingStep]}
        </p>
      )}

      {error && <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

      {(phase === "preview" || phase === "applying") && draft && (
        <Preview
          draft={draft}
          picked={picked}
          onToggle={(i) => setPicked((p) => p.map((v, j) => (j === i ? !v : v)))}
          deposit={deposit}
          onDeposit={setDeposit}
          applying={phase === "applying"}
          onApply={apply}
          onReset={() => { setDraft(null); setDeposit(""); setPhase("idle"); }}
        />
      )}

      {phase === "done" && result && (
        <div className="mt-4 space-y-3">
          <p className="rounded-lg bg-green-50 px-3 py-2 text-sm font-medium text-green-800">
            Done — added {result.carsAdded} {result.carsAdded === 1 ? "car" : "cars"} with {result.photosAdded}{" "}
            {result.photosAdded === 1 ? "photo" : "photos"}
            {result.officeAdded ? ", your office" : ""} and your company details.
          </p>
          {result.warnings.length > 0 && (
            <div className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
              <p className="font-medium">Please check:</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">
                {result.warnings.map((w) => <li key={w}>{w}</li>)}
              </ul>
            </div>
          )}
          {result.skipped.length > 0 && (
            <p className="text-xs text-neutral-500">Not imported: {result.skipped.join(", ")}.</p>
          )}
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-lg bg-brand-700 px-5 py-2 text-sm font-semibold text-white hover:bg-brand-800"
          >
            Review and go live →
          </button>
        </div>
      )}
    </section>
  );
}

function Preview({
  draft,
  picked,
  onToggle,
  deposit,
  onDeposit,
  applying,
  onApply,
  onReset,
}: {
  draft: WebsiteDraft;
  picked: boolean[];
  onToggle: (i: number) => void;
  deposit: string;
  onDeposit: (v: string) => void;
  applying: boolean;
  onApply: () => void;
  onReset: () => void;
}) {
  const c = draft.company;
  const host = draft.homepage.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const hours = c.alwaysOpen ? "Open 24/7" : c.opensAt && c.closesAt ? `${c.opensAt}–${c.closesAt}` : null;
  const chips = [
    draft.pickup.airportDelivery.offered &&
      `Airport delivery ${draft.pickup.airportDelivery.free ? "free" : draft.pickup.airportDelivery.fee != null ? eur(draft.pickup.airportDelivery.fee) : "(no price)"}`,
    draft.pickup.cityDelivery.offered &&
      `Hotel delivery ${draft.pickup.cityDelivery.free ? "free" : draft.pickup.cityDelivery.fee != null ? eur(draft.pickup.cityDelivery.fee) : "(no price)"}`,
    draft.fullInsurance.offered &&
      `Full insurance ${draft.fullInsurance.pricePerDay != null ? `${eur(draft.fullInsurance.pricePerDay)}/day` : "(no price)"}`,
    draft.payment.minDriverAge && `Drivers ${draft.payment.minDriverAge}+`,
  ].filter(Boolean) as string[];
  const count = picked.filter(Boolean).length;
  const missingDeposit = draft.cars.filter((car, i) => picked[i] && car.deposit == null).length;
  const depositValid =
    missingDeposit === 0 || (deposit.trim() !== "" && Number.isFinite(Number(deposit)) && Number(deposit) >= 0);

  return (
    <div className="mt-5 space-y-5">
      <p className="text-xs text-neutral-500">
        Read {draft.pagesRead.length} {draft.pagesRead.length === 1 ? "page" : "pages"} on {host}.
      </p>

      <div className="rounded-xl bg-white p-4 ring-1 ring-border">
        <p className="text-xs font-semibold uppercase tracking-wider text-neutral-500">Company</p>
        <dl className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
          <Row label="Brand" value={c.brandName} />
          <Row label="Legal name" value={c.legalName} />
          <Row label="Phone" value={c.phone} />
          <Row label="Email" value={c.email} />
          <Row label="Office" value={c.address} />
          <Row label="Hours" value={hours} />
        </dl>
        {c.description && <p className="mt-3 text-sm text-neutral-600">{c.description}</p>}
        {chips.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {chips.map((chip) => (
              <span key={chip} className="rounded-full bg-brand-50 px-3 py-1 text-xs font-medium text-brand-900 ring-1 ring-brand-100">
                {chip}
              </span>
            ))}
          </div>
        )}
      </div>

      <div>
        <p className="text-xs font-semibold uppercase tracking-wider text-neutral-500">
          Cars found ({draft.cars.length})
        </p>
        {draft.cars.length === 0 ? (
          <p className="mt-2 rounded-xl bg-white p-4 text-sm text-neutral-600 ring-1 ring-border">
            We couldn&apos;t read your cars from this website yet. Your company details will still be filled
            in — add cars in the Cars step.
          </p>
        ) : (
          <ul className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {draft.cars.map((car, i) => (
              <li key={`${car.make}-${car.model}-${i}`}>
                <label
                  className={`flex cursor-pointer gap-3 rounded-xl bg-white p-2 ring-1 transition ${
                    picked[i] ? "ring-brand-300" : "opacity-50 ring-border"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={picked[i] ?? false}
                    disabled={car.dailyPrice == null}
                    onChange={() => onToggle(i)}
                    className="mt-1 size-4 shrink-0 accent-brand-700"
                  />
                  <div className="h-14 w-20 shrink-0 overflow-hidden rounded-lg bg-neutral-100">
                    {car.photoUrls[0] ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={car.photoUrls[0]} alt="" className="h-full w-full object-cover" />
                    ) : (
                      <span className="grid h-full place-items-center text-[10px] text-neutral-400">no photo</span>
                    )}
                  </div>
                  <div className="min-w-0 text-sm">
                    <p className="truncate font-medium text-brand-950">{car.make} {car.model}</p>
                    <p className="text-neutral-600">
                      {car.dailyPrice != null ? `${eur(car.dailyPrice)}/day` : "No price found"}
                      {" · "}
                      {car.deposit != null ? `deposit ${eur(car.deposit)}` : "no deposit found"}
                    </p>
                    {car.photoUrls.length > 1 && (
                      <p className="text-xs text-neutral-400">{car.photoUrls.length} photos</p>
                    )}
                  </div>
                </label>
              </li>
            ))}
          </ul>
        )}
      </div>

      {missingDeposit > 0 && (
        <div className="rounded-xl bg-amber-50 p-4 ring-1 ring-amber-200">
          <label htmlFor="import-deposit" className="text-sm font-medium text-amber-950">
            What deposit do you take?
          </label>
          <p className="mt-0.5 text-xs text-amber-900">
            Your website doesn&apos;t show a deposit for {missingDeposit === count ? "your cars" : `${missingDeposit} of these cars`}.
            Cars need a deposit before they can be booked. We&apos;ll use this amount — you can change any car later.
            Enter 0 if you don&apos;t take a deposit.
          </p>
          <div className="mt-2 flex items-center gap-2">
            <span className="text-sm text-neutral-600">€</span>
            <input
              id="import-deposit"
              type="number"
              inputMode="decimal"
              min={0}
              step={10}
              value={deposit}
              onChange={(e) => onDeposit(e.target.value)}
              placeholder="e.g. 300"
              className="w-32 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-sm shadow-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
            />
            <span className="text-xs text-neutral-500">per car</span>
          </div>
          {!depositValid && deposit.trim() !== "" && (
            <p className="mt-1 text-xs text-red-700">Enter an amount in euros.</p>
          )}
        </div>
      )}

      {draft.notes.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-xs text-neutral-500">
          {draft.notes.map((n) => <li key={n}>{n}</li>)}
        </ul>
      )}

      <p className="text-xs text-neutral-500">
        We only fill in what is still empty — nothing you have already entered is changed. You can edit
        everything in the next steps.
      </p>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onApply}
          disabled={applying || !depositValid}
          className="rounded-lg bg-brand-700 px-5 py-2 text-sm font-semibold text-white hover:bg-brand-800 disabled:opacity-60"
        >
          {applying ? "Adding photos and cars…" : count > 0 ? `Add ${count} ${count === 1 ? "car" : "cars"} and my details` : "Add my details"}
        </button>
        <button
          type="button"
          onClick={onReset}
          disabled={applying}
          className="rounded-lg px-4 py-2 text-sm font-medium text-neutral-600 hover:bg-neutral-100"
        >
          Try another link
        </button>
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="flex gap-2">
      <dt className="w-20 shrink-0 text-neutral-500">{label}</dt>
      <dd className={value ? "text-neutral-900" : "text-neutral-400"}>{value ?? "not found"}</dd>
    </div>
  );
}

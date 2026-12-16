"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { BookableCarCard } from "@/components/booking/bookable-car-card";
import { DateRangeBar } from "@/components/booking/date-range-bar";
import {
  addDaysYmd,
  defaultPickupYmd,
  defaultReturnYmd,
  DEFAULT_PICKUP_TIME,
  DEFAULT_RETURN_TIME,
  formatDateRange,
  isValidDateTimeRange,
  isValidRange,
  ymdToIso,
} from "@/lib/booking/dates";
import { matchesPublicType, type AvailableCarsResult } from "@/lib/booking/public-types";
import { VEHICLE_TYPES } from "@/lib/vehicle-types";

type Props = {
  citySlug: string;
  cityName: string;
  companySlug?: string;
  /** Office time zone: the picked times are its wall clock. */
  timeZone: string;
};

export function BookableCarsSection({ citySlug, companySlug, timeZone }: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const urlPickup = searchParams.get("pickup") ?? "";
  const urlReturn = searchParams.get("return") ?? "";
  const urlPickupTime = searchParams.get("pickupTime") ?? "";
  const urlReturnTime = searchParams.get("returnTime") ?? "";
  const typeParam = searchParams.get("type") ?? undefined;
  const automaticOnly = searchParams.get("gear") === "automatic";

  const [defaults] = useState(() => {
    const pickup = defaultPickupYmd();
    return {
      pickup,
      returnDate: defaultReturnYmd(pickup),
      pickupTime: DEFAULT_PICKUP_TIME,
      returnTime: DEFAULT_RETURN_TIME,
    };
  });
  const appliedPickup = urlPickup || defaults.pickup;
  const appliedReturn =
    urlReturn && isValidRange(appliedPickup, urlReturn)
      ? urlReturn
      : urlPickup
        ? defaultReturnYmd(urlPickup)
        : defaults.returnDate;
  const appliedPickupTime = urlPickupTime || defaults.pickupTime;
  const appliedReturnTime = urlReturnTime || defaults.returnTime;

  const [pickup, setPickup] = useState(appliedPickup);
  const [returnDate, setReturnDate] = useState(appliedReturn);
  const [pickupTime, setPickupTime] = useState(appliedPickupTime);
  const [returnTime, setReturnTime] = useState(appliedReturnTime);
  const [result, setResult] = useState<AvailableCarsResult | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const fetchCars = useCallback(
    async (startYmd: string, endYmd: string, startTime: string, endTime: string) => {
      if (!isValidDateTimeRange(startYmd, startTime, endYmd, endTime)) {
        setError("Return must be after pickup.");
        setResult(null);
        setLoading(false);
        return;
      }
      setLoading(true);
      setError("");
      const params = new URLSearchParams({
        start: ymdToIso(startYmd, startTime, timeZone),
        end: ymdToIso(endYmd, endTime, timeZone),
      });
      if (companySlug) params.set("slug", companySlug);
      else params.set("city", citySlug);

      try {
        const res = await fetch(`/api/booking/available?${params}`);
        const data = (await res.json()) as AvailableCarsResult & { error?: string };
        if (!res.ok) {
          setError(data.error || "Could not load cars.");
          setResult(null);
          return;
        }
        setResult(data);
      } catch {
        setError("Could not load cars.");
        setResult(null);
      } finally {
        setLoading(false);
      }
    },
    [citySlug, companySlug, timeZone],
  );

  // Sync URL params → local state when navigating back/forward or sharing a link
  useEffect(() => {
    if (urlPickup) setPickup(urlPickup);
    if (urlReturn) setReturnDate(urlReturn);
    if (urlPickupTime) setPickupTime(urlPickupTime);
    if (urlReturnTime) setReturnTime(urlReturnTime);
  }, [urlPickup, urlReturn, urlPickupTime, urlReturnTime]);

  // Auto-fetch (and update prices) whenever dates change — no button click needed
  const autoFetchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    clearTimeout(autoFetchTimer.current);
    autoFetchTimer.current = setTimeout(() => {
      void fetchCars(pickup, returnDate, pickupTime, returnTime);
    }, 300);
    return () => clearTimeout(autoFetchTimer.current);
  }, [pickup, returnDate, pickupTime, returnTime, fetchCars]);

  function writeWhen(next: {
    pickup: string;
    returnDate: string;
    pickupTime: string;
    returnTime: string;
  }) {
    const params = new URLSearchParams(searchParams.toString());
    params.set("pickup", next.pickup);
    params.set("return", next.returnDate);
    params.set("pickupTime", next.pickupTime);
    params.set("returnTime", next.returnTime);
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }

  function onPickupChange(value: string) {
    setPickup(value);
    const nextReturn = isValidDateTimeRange(value, pickupTime, returnDate, returnTime)
      ? returnDate
      : addDaysYmd(value, 3);
    if (nextReturn !== returnDate) setReturnDate(nextReturn);
  }

  function onPickupTimeChange(value: string) {
    setPickupTime(value);
    if (!isValidDateTimeRange(pickup, value, returnDate, returnTime)) {
      setReturnDate(addDaysYmd(pickup, 3));
    }
  }

  function setAutomaticOnly(on: boolean) {
    const params = new URLSearchParams(searchParams.toString());
    if (on) params.set("gear", "automatic");
    else params.delete("gear");
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }

  const cars = useMemo(() => {
    const list = result?.cars ?? [];
    return list.filter(
      (car) => matchesPublicType(car, typeParam) && (!automaticOnly || car.transmission === "automatic"),
    );
  }, [result, typeParam, automaticOnly]);

  const typeLabel = VEHICLE_TYPES.find((v) => v.key === typeParam)?.label;
  const validApplied = isValidDateTimeRange(
    appliedPickup,
    appliedPickupTime,
    appliedReturn,
    appliedReturnTime,
  );
  const startIso = result?.start ?? (validApplied ? ymdToIso(appliedPickup, appliedPickupTime, timeZone) : "");
  const endIso = result?.end ?? (validApplied ? ymdToIso(appliedReturn, appliedReturnTime, timeZone) : "");

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-2xl font-semibold tracking-tight text-brand-950">
          {companySlug ? "Choose dates and a car" : "Cars you can book now"}
        </h2>
        <p className="mt-1 max-w-2xl text-sm text-neutral-600">
          Pay a small card fee to confirm — the rental is paid at the office on pickup.
        </p>
      </div>

      <DateRangeBar
        pickup={pickup}
        returnDate={returnDate}
        pickupTime={pickupTime}
        returnTime={returnTime}
        onPickupChange={onPickupChange}
        onReturnChange={setReturnDate}
        onPickupTimeChange={onPickupTimeChange}
        onReturnTimeChange={setReturnTime}
        onSubmit={() => writeWhen({ pickup, returnDate, pickupTime, returnTime })}
        submitting={loading}
      />

      {error && (
        <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700 ring-1 ring-red-100">
          {error}
        </p>
      )}

      {loading && (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3 lg:gap-4">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="h-36 animate-pulse rounded-xl bg-surface-soft ring-1 ring-border lg:h-80"
            />
          ))}
        </div>
      )}

      {!loading && !error && result && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-neutral-600">
              {cars.length === 0
                ? typeLabel
                  ? `No ${typeLabel.toLowerCase()} ${automaticOnly ? "automatic " : ""}cars free ${formatDateRange(appliedPickup, appliedReturn)}.`
                  : `No ${automaticOnly ? "automatic " : ""}cars free ${formatDateRange(appliedPickup, appliedReturn)}.`
                : `${cars.length} ${cars.length === 1 ? "car" : "cars"} · ${formatDateRange(appliedPickup, appliedReturn)} · ${appliedPickupTime}–${appliedReturnTime} · ${result.days} ${result.days === 1 ? "day" : "days"}`}
            </p>
            <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-neutral-700">
              <input
                type="checkbox"
                checked={automaticOnly}
                onChange={(e) => setAutomaticOnly(e.target.checked)}
                className="size-4 accent-brand-700"
              />
              Automatic only
            </label>
          </div>
          {result.minNoticeHours != null && (
            <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-100">
              More cars are available with a pickup at least {result.minNoticeHours} hours from now.
            </p>
          )}
          {cars.length > 0 ? (
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-3 lg:gap-4">
              {cars.map((car) => (
                <BookableCarCard
                  key={car.id}
                  car={car}
                  startIso={startIso}
                  endIso={endIso}
                  pickupYmd={appliedPickup}
                  returnYmd={appliedReturn}
                  pickupTime={appliedPickupTime}
                  returnTime={appliedReturnTime}
                />
              ))}
            </div>
          ) : (
            <div className="rounded-2xl border border-dashed border-border bg-surface-soft p-8 text-center">
              <p className="text-sm text-neutral-600">
                Try other dates{typeLabel ? " or another car type" : ""}{automaticOnly ? " or include manual cars" : ""}. Other local rentals are listed below — you can still contact them directly.
              </p>
            </div>
          )}
        </>
      )}
    </div>
  );
}

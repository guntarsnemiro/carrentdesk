import type {
  RenteonAvailability,
  RenteonAvailabilityRequest,
  RenteonBooking,
  RenteonBookingListItem,
  RenteonCreateRequest,
  RenteonProviderSetup,
} from "@/lib/renteon/types";

const DEFAULT_BASE_URL = "https://aggregator.renteon.com";
const TIMEOUT_MS = 20_000;

export class RenteonError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(message);
    this.name = "RenteonError";
  }
}

export function renteonConfigured(): boolean {
  return Boolean(process.env.RENTEON_USERNAME?.trim() && process.env.RENTEON_PASSWORD?.trim());
}

function authHeader(): string {
  const user = process.env.RENTEON_USERNAME?.trim();
  const pass = process.env.RENTEON_PASSWORD?.trim();
  if (!user || !pass) throw new RenteonError("Renteon is not configured.", 503, "");
  return `Basic ${Buffer.from(`${user}:${pass}`, "utf8").toString("base64")}`;
}

async function call<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown, timeoutMs = TIMEOUT_MS): Promise<T> {
  const base = (process.env.RENTEON_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(/\/$/, "");
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      Authorization: authHeader(),
      Accept: "application/json",
      "Accept-Language": "en",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new RenteonError(`Renteon ${method} ${path} failed with ${res.status}`, res.status, text.slice(0, 2000));
  }
  return (text ? JSON.parse(text) : null) as T;
}

export function getProviderSetup(providerCode: string): Promise<RenteonProviderSetup> {
  return call("GET", `/api/setup/provider/${encodeURIComponent(providerCode)}`);
}

export async function searchAvailability(
  req: RenteonAvailabilityRequest,
  opts: { timeoutMs?: number } = {},
): Promise<RenteonAvailability[]> {
  return (await call<RenteonAvailability[] | null>("POST", "/api/bookings/availability", req, opts.timeoutMs)) ?? [];
}

/** Prices the booking and returns an unsaved booking with mandatory and optional services. */
export function createBooking(req: RenteonCreateRequest): Promise<RenteonBooking> {
  return call("POST", "/api/bookings/create", req);
}

export function calculateBooking(booking: RenteonBooking): Promise<RenteonBooking> {
  return call("POST", "/api/bookings/calculate", booking);
}

export function saveBooking(booking: RenteonBooking): Promise<RenteonBooking> {
  return call("POST", "/api/bookings/save", booking);
}

export function openBooking(connectorId: number, number: string): Promise<RenteonBooking> {
  return call("POST", "/api/bookings/open", { ConnectorId: connectorId, Number: number });
}

export function cancelBooking(connectorId: number, number: string, reason?: string): Promise<RenteonBooking> {
  return call("DELETE", "/api/bookings/cancel", {
    ConnectorId: connectorId,
    Number: number,
    ...(reason ? { Description: reason } : {}),
  });
}

export async function searchBookings(filter: {
  Provider: string;
  VoucherNumber?: string;
  DateCreatedFrom?: string;
  IsCancelled?: boolean | null;
}): Promise<RenteonBookingListItem[]> {
  return (await call<RenteonBookingListItem[] | null>("POST", "/api/bookings/search", filter)) ?? [];
}

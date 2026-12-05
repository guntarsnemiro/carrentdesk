/**
 * Vehicle photo storage rules.
 *
 * Every photo shown on a booking page MUST be hosted in our own Supabase
 * Storage bucket (`vehicle-photos`). Next.js `Image` only renders images from
 * `*.supabase.co/storage/...` (see `next.config.ts`), so an external link
 * (e.g. pasted from a rental's own website) saves fine but renders blank.
 *
 * Use `isStoredPhotoUrl` to reject any URL that is not one of ours before it
 * is written to `vehicles.photo_urls`.
 */

/** The bucket that holds all public vehicle photos. */
export const VEHICLE_PHOTOS_BUCKET = "vehicle-photos";

/** Public path prefix for objects in the vehicle-photos bucket. */
function storagePrefix(): string | null {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!base) return null;
  return `${base.replace(/\/$/, "")}/storage/v1/object/public/${VEHICLE_PHOTOS_BUCKET}/`;
}

/**
 * True only when `url` points at an object inside our own vehicle-photos
 * bucket. External links (rental websites, CDNs, etc.) return false.
 */
export function isStoredPhotoUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  const prefix = storagePrefix();
  // Fallback: when the env var is absent (e.g. some build steps), still require
  // the canonical Supabase storage path for the bucket.
  if (!prefix) {
    return /^https:\/\/[a-z0-9-]+\.supabase\.co\/storage\/v1\/object\/public\/vehicle-photos\//.test(
      url,
    );
  }
  return url.startsWith(prefix);
}

/** Keep only photo URLs that live in our storage, capped at `max`. */
export function keepStoredPhotoUrls(urls: unknown, max = 8): string[] {
  if (!Array.isArray(urls)) return [];
  return urls.filter(isStoredPhotoUrl).slice(0, max);
}

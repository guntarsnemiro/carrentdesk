/**
 * Renteon providers connected to CarRentDesk and how their offices map onto
 * our city pages. Each city gets one company row; its locations carry the
 * Renteon location code used for availability searches.
 */

export type RenteonLocationMap = {
  code: string;
  kind: "airport" | "office";
  name: string;
  iataCode?: string;
};

export type RenteonCityMap = {
  city: string;
  /** Existing company row to reuse for this city (keeps its page and SEO). */
  companySlug?: string;
  timeZone: string;
  locations: RenteonLocationMap[];
};

export type RenteonProviderConfig = {
  code: string;
  name: string;
  /** Test providers are never listed on the public site. */
  test?: boolean;
  phone?: string;
  email?: string;
  website?: string;
  cities: RenteonCityMap[];
};

const ALBANIA = "Europe/Tirane";
const MONTENEGRO = "Europe/Podgorica";

export const RENTEON_PROVIDERS: RenteonProviderConfig[] = [
  {
    code: "CityRent",
    name: "City Rent Albania",
    phone: "+355697082828",
    email: "cityrentalbania@gmail.com",
    website: "https://cityrent.al",
    cities: [
      {
        city: "tirana",
        companySlug: "city-rent-albania",
        timeZone: ALBANIA,
        locations: [
          { code: "AL-TIR-TIA", kind: "airport", name: "Tirana Airport (TIA)", iataCode: "TIA" },
          { code: "AL-TIR-DT", kind: "office", name: "Tirana city office" },
        ],
      },
      { city: "durres", timeZone: ALBANIA, locations: [{ code: "AL-DUR-PT", kind: "office", name: "Durrës port office" }] },
      { city: "saranda", timeZone: ALBANIA, locations: [{ code: "AL-SAR-DT", kind: "office", name: "Sarandë office" }] },
      { city: "vlore", timeZone: ALBANIA, locations: [{ code: "AL-VLO-PT", kind: "office", name: "Vlorë office" }] },
      {
        city: "podgorica",
        timeZone: MONTENEGRO,
        locations: [
          { code: "ME-POD-TGD", kind: "airport", name: "Podgorica Airport (TGD)", iataCode: "TGD" },
          { code: "ME-POD-DT", kind: "office", name: "Podgorica city office" },
        ],
      },
      { city: "kotor", timeZone: MONTENEGRO, locations: [{ code: "ME-KOT-DT", kind: "office", name: "Kotor office" }] },
      { city: "budva", timeZone: MONTENEGRO, locations: [{ code: "ME-BUD-DT", kind: "office", name: "Budva (Bečići) office" }] },
      { city: "tivat", timeZone: MONTENEGRO, locations: [{ code: "ME-TIV-DT", kind: "airport", name: "Tivat Airport (TIV)", iataCode: "TIV" }] },
      { city: "bar", timeZone: MONTENEGRO, locations: [{ code: "ME-BAR-PT", kind: "office", name: "Bar office" }] },
    ],
  },
  {
    code: "demo",
    name: "Renteon Demo",
    test: true,
    cities: [
      { city: "split", timeZone: "Europe/Zagreb", locations: [{ code: "HR-SPL-SPU", kind: "airport", name: "Split Airport (SPU)", iataCode: "SPU" }] },
    ],
  },
];

export function renteonProvider(code: string): RenteonProviderConfig | undefined {
  return RENTEON_PROVIDERS.find((p) => p.code === code);
}

export function renteonCity(providerCode: string, city: string): RenteonCityMap | undefined {
  return renteonProvider(providerCode)?.cities.find((c) => c.city === city);
}

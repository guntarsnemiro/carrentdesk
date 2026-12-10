-- Rentals connected through an external booking system (Renteon first).
-- Their cars are car types ("Fiat Panda or similar"), priced and checked live
-- against the supplier; bookings are created in the supplier's system after
-- the customer pays the CarRentDesk fee.

alter table public.companies
  add column if not exists external_source text,
  add column if not exists external_provider text;

comment on column public.companies.external_source is
  'Booking system this company is connected through, e.g. renteon. Null for rentals managed in CarRentDesk.';
comment on column public.companies.external_provider is
  'Provider code in the external system (Renteon codes are case-sensitive, e.g. CityRent).';

alter table public.vehicles
  add column if not exists external_category text;

comment on column public.vehicles.external_category is
  'ACRISS car category in the external system (e.g. MDMR). Set only for cars of externally connected companies.';

create unique index if not exists vehicles_company_external_category_key
  on public.vehicles (company_id, external_category)
  where external_category is not null;

alter table public.locations
  add column if not exists external_code text;

comment on column public.locations.external_code is
  'Location code in the external system (e.g. AL-TIR-TIA) used for availability searches.';

alter table public.bookings
  add column if not exists external_source text,
  add column if not exists external_number text,
  add column if not exists external_connector_id integer,
  add column if not exists external_status text,
  add column if not exists external_error text,
  add column if not exists external_quote jsonb,
  add column if not exists external_synced_at timestamptz;

comment on column public.bookings.external_status is
  'pending | saved | failed | cancelled — state of the booking in the external system.';
comment on column public.bookings.external_quote is
  'Availability row the customer booked from (connector, offices, pricelist, price date, amount).';

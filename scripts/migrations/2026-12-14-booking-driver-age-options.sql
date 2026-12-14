-- Keep everything the customer filled in at online checkout, for every booking
-- (not only bookings placed with a connected supplier).
alter table public.bookings
  add column if not exists driver_age smallint,
  add column if not exists selection jsonb,
  add column if not exists price_lines jsonb;

comment on column public.bookings.driver_age is 'Driver age entered at online checkout.';
comment on column public.bookings.selection is 'Options chosen at online checkout: insurance, places, extras, times.';
comment on column public.bookings.price_lines is 'Price breakdown shown at checkout: [{id, label, amount}], paid at pickup.';

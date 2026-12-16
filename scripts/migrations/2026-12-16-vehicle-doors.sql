alter table public.vehicles add column if not exists doors smallint check (doors between 2 and 6);

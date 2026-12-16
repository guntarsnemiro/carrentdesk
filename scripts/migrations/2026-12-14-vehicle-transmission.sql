alter table public.vehicles
  add column if not exists transmission text
  check (transmission in ('manual', 'automatic'));

-- Existing fleet defaults to automatic; supplier car types follow their ACRISS code (3rd letter A/B/D = automatic).
update public.vehicles
set transmission = case
  when external_category is not null and length(external_category) >= 3
    then case when upper(substr(external_category, 3, 1)) in ('A', 'B', 'D') then 'automatic' else 'manual' end
  else 'automatic'
end
where transmission is null;

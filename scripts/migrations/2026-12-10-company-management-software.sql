alter table public.companies add column if not exists management_software text;
comment on column public.companies.management_software is 'Rental management software the operator uses, from onboarding (e.g. Renteon, Rently, none).';

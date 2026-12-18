-- "Did you update the disposition in GHL?" on the closer's call report and the triager's EOD.
-- Yes or not yet, answered by the rep; null on rows saved before this existed. Additive only.
alter table public.closer_calls add column ghl_updated boolean;
alter table public.triager_eod  add column ghl_updated boolean;

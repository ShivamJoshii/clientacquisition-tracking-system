-- Simpler lead entry for setters and triagers: a name, the call time and two handoff checkboxes.
-- Source, intent and finances stay on the table but are no longer required.
alter table public.leads alter column source_id drop not null;
alter table public.leads alter column intent drop not null;
alter table public.leads alter column finances drop not null;
alter table public.leads add column call_time time;
alter table public.leads add column group_chat_done boolean not null default false;
alter table public.leads add column handoff_in_drive boolean not null default false;

-- Optional: bulk-load reps in the Supabase SQL Editor. Each rep still needs a login:
-- set a temporary password for them on the Admin screen (Logins and passwords).
-- role is one of: setter, triager, closer, manager. Emails must be the ones reps sign in with.
insert into public.reps (name, email, role) values
  ('Sara Example',   'sara@yourcompany.com',   'manager'),
  ('Setter One',     'setter1@yourcompany.com', 'setter'),
  ('Triager One',    'triager1@yourcompany.com','triager'),
  ('Closer One',     'closer1@yourcompany.com', 'closer');

-- Team time zone and daily cut-off (can also be changed later on the Admin screen).
update public.settings set time_zone = 'America/New_York', cutoff_time = '20:00';

begin;

create table public.companies (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[A-Z0-9_-]{3,40}$'),
  name text not null,
  admin_user_id uuid not null unique references auth.users(id) on delete restrict,
  created_at timestamptz not null default now()
);

alter table public.profiles add column company_id uuid references public.companies(id),
  add column login_id text, add column sign_in_enabled boolean not null default true;
alter table public.employees add column company_id uuid references public.companies(id), add column login_id text;
alter table public.office_geofences add column company_id uuid references public.companies(id);
alter table public.hr_access_settings add column company_id uuid references public.companies(id);
alter table public.attendance add column company_id uuid references public.companies(id),
  add column attendance_type text not null default 'IN_OFFICE'
    check (attendance_type in ('IN_OFFICE', 'OUT_OF_OFFICE', 'ON_DUTY')),
  add column location_captured_at timestamptz;
alter table public.duty_requests add column company_id uuid references public.companies(id);

-- Every existing Admin gets a workspace. Ownership that cannot be inferred stays
-- unassigned and inaccessible until the operator supplies the correct mapping.
insert into public.companies(code, name, admin_user_id)
select 'C-' || upper(replace(user_id::text, '-', '')), full_name || ' company', user_id
from public.profiles where role = 'ADMIN';

update public.profiles p set company_id = c.id from public.companies c where p.user_id = c.admin_user_id;
update public.employees e set company_id = p.company_id from public.profiles p
where e.created_by = p.user_id and p.role = 'ADMIN';
update public.profiles p set company_id = e.company_id from public.employees e
where p.role = 'EMPLOYEE' and p.user_id = e.auth_user_id;
-- With a single company the existing shared settings and HR ownership are unambiguous.
do $$ begin
  if (select count(*) from public.companies) = 1 then
    update public.profiles set company_id = (select id from public.companies) where company_id is null;
    update public.employees set company_id = (select id from public.companies) where company_id is null;
    update public.office_geofences set company_id = (select id from public.companies);
    update public.hr_access_settings set company_id = (select id from public.companies);
  end if;
end $$;
update public.employees set login_id = employee_id;
update public.profiles set login_id = employee_id;
update public.attendance a set company_id = e.company_id from public.employees e where a.employee_id = e.employee_id;
update public.duty_requests d set company_id = e.company_id from public.employees e where d.employee_id = e.employee_id;
update public.office_geofences o set company_id = p.company_id from public.profiles p
where o.company_id is null and o.updated_by = p.user_id and p.role = 'ADMIN';
update public.hr_access_settings s set company_id = p.company_id from public.profiles p
where s.company_id is null and s.updated_by = p.user_id and p.role = 'ADMIN';

create unique index profiles_one_admin_per_company on public.profiles(company_id) where role = 'ADMIN';
create unique index profiles_company_login on public.profiles(company_id, login_id);
create unique index employees_company_login on public.employees(company_id, login_id);
alter table public.office_geofences drop constraint office_geofences_singleton_key;
alter table public.office_geofences add constraint office_company_unique unique(company_id);
alter table public.hr_access_settings drop constraint hr_access_settings_pkey;
alter table public.hr_access_settings add column id uuid primary key default gen_random_uuid();
alter table public.hr_access_settings add constraint hr_settings_company_unique unique(company_id);
insert into public.hr_access_settings(company_id, permissions)
select c.id, '{"hr_add_employee":true,"hr_manage_employee_accounts":true,"hr_geotag_monitor":true,"hr_od_approvals":true,"hr_monthly_download":true}'::jsonb
from public.companies c on conflict(company_id) do nothing;
update public.hr_access_settings set permissions = '{"hr_manage_employee_accounts":true}'::jsonb || permissions;

create table public.account_events (
  id uuid primary key default gen_random_uuid(), company_id uuid not null references public.companies(id),
  actor_id uuid not null references auth.users(id), target_id uuid references auth.users(id),
  action text not null check (action in ('CREATE_EMPLOYEE','CREATE_HR','CHANGE_PASSWORD','DISABLE_SIGN_IN','ENABLE_SIGN_IN')),
  outcome text not null default 'STARTED' check (outcome in ('STARTED','SUCCEEDED','FAILED')),
  created_at timestamptz not null default now()
);
create unique index account_events_one_active_change on public.account_events(target_id)
where target_id is not null and outcome = 'STARTED';

create or replace function public.current_company_id() returns uuid language sql stable security definer
set search_path = public as $$ select company_id from public.profiles where user_id = auth.uid() and sign_in_enabled $$;
create or replace function public.current_app_role() returns public.app_role language sql stable security definer
set search_path = public as $$ select role from public.profiles where user_id = auth.uid() and sign_in_enabled and company_id is not null $$;
revoke all on function public.current_company_id() from public;
grant execute on function public.current_company_id() to authenticated;

-- Replace shared-workspace policies rather than adding permissive policies alongside them.
do $$ declare pol record; begin
  for pol in select tablename, policyname from pg_policies where schemaname = 'public'
    and tablename in ('profiles','employees','office_geofences','hr_access_settings','attendance','duty_requests')
  loop execute format('drop policy %I on public.%I', pol.policyname, pol.tablename); end loop;
end $$;
create policy profiles_company_read on public.profiles for select to authenticated
using (user_id = auth.uid() or (company_id = public.current_company_id() and public.current_app_role() in ('ADMIN','HR')));
create policy employees_company_read on public.employees for select to authenticated
using (company_id = public.current_company_id() and (auth_user_id = auth.uid() or public.current_app_role() in ('ADMIN','HR')));
create policy offices_company_read on public.office_geofences for select to authenticated using (company_id = public.current_company_id());
create policy settings_company_read on public.hr_access_settings for select to authenticated using (company_id = public.current_company_id());
create policy attendance_company_read on public.attendance for select to authenticated
using (company_id = public.current_company_id() and (employee_id = (select employee_id from public.profiles where user_id = auth.uid()) or public.current_app_role() = 'ADMIN'
or (public.current_app_role() = 'HR' and exists (select 1 from public.hr_access_settings s where s.company_id = public.current_company_id() and ((s.permissions->>'hr_geotag_monitor')::boolean or (s.permissions->>'hr_monthly_download')::boolean)))));
create policy duty_company_read on public.duty_requests for select to authenticated
using (company_id = public.current_company_id() and (employee_id = (select employee_id from public.profiles where user_id = auth.uid()) or public.current_app_role() = 'ADMIN'
or (public.current_app_role() = 'HR' and exists (select 1 from public.hr_access_settings s where s.company_id = public.current_company_id() and (s.permissions->>'hr_od_approvals')::boolean))));
revoke insert, update, delete on public.employees, public.office_geofences, public.hr_access_settings, public.duty_requests from authenticated, anon;
drop policy if exists employee_face_photos_hr_read on storage.objects;
-- Photos are served by authenticated routes after checking company and HR permission.
alter table public.companies enable row level security;
alter table public.account_events enable row level security;
create policy company_read on public.companies for select to authenticated using (id = public.current_company_id());
create policy account_events_admin_read on public.account_events for select to authenticated using (company_id = public.current_company_id() and public.current_app_role() = 'ADMIN');
grant select on public.companies, public.account_events to authenticated;
grant all on public.companies, public.account_events to service_role;

-- Require the same company on related rows even for privileged server writes.
create or replace function public.check_employee_company() returns trigger language plpgsql set search_path = public as $$
begin
  if new.company_id is null or not exists(select 1 from employees e where e.employee_id = new.employee_id and e.company_id = new.company_id) then
    raise exception 'Employee company does not match';
  end if;
  return new;
end $$;
create trigger attendance_company_guard before insert or update on public.attendance for each row execute function public.check_employee_company();
create trigger duty_company_guard before insert or update on public.duty_requests for each row execute function public.check_employee_company();

create or replace function public.check_profile_company() returns trigger language plpgsql set search_path = public as $$
begin
  if new.company_id is null then raise exception 'Company assignment is required'; end if;
  if new.role = 'ADMIN' and not exists(select 1 from companies c where c.id = new.company_id and c.admin_user_id = new.user_id) then
    raise exception 'Admin must own this company';
  end if;
  if new.role = 'EMPLOYEE' and not exists(select 1 from employees e where e.company_id = new.company_id and e.employee_id = new.employee_id) then
    raise exception 'Employee company does not match';
  end if;
  return new;
end $$;
create trigger profile_company_guard before insert or update on public.profiles for each row execute function public.check_profile_company();

create or replace function public.review_company_duty_request(p_company_id uuid, p_actor_id uuid, p_id uuid, p_status text)
returns void language plpgsql security definer set search_path = public as $$
declare r public.duty_requests; actor public.profiles;
begin
  select * into actor from profiles where user_id = p_actor_id and company_id = p_company_id and sign_in_enabled;
  if actor.role is null or actor.role not in ('ADMIN','HR') then raise exception 'Not permitted'; end if;
  if actor.role = 'HR' and not exists(select 1 from hr_access_settings where company_id = p_company_id and (permissions->>'hr_od_approvals')::boolean) then raise exception 'Not permitted'; end if;
  if p_status not in ('APPROVED','REJECTED') then raise exception 'Invalid status'; end if;
  select * into r from duty_requests where id = p_id and company_id = p_company_id for update;
  if r.id is null or r.status <> 'PENDING' then raise exception 'Request already reviewed or missing'; end if;
  update duty_requests set status = p_status, reviewed_by = p_actor_id, reviewed_at = now() where id = p_id;
  if p_status = 'APPROVED' then
    insert into attendance(company_id, employee_id, attendance_date, checked_in_at, attendance_type,
      latitude, longitude, accuracy_meters, distance_from_office_meters, face_similarity, face_model_id)
    values(p_company_id, r.employee_id, (r.created_at at time zone 'Asia/Kolkata')::date, r.created_at, 'ON_DUTY',
      r.latitude, r.longitude, r.accuracy_meters, 0, r.face_similarity, r.face_model_id)
    on conflict(employee_id, attendance_date) do nothing;
  end if;
end $$;
revoke all on function public.review_company_duty_request(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.review_company_duty_request(uuid, uuid, uuid, text) to service_role;

create table public.login_rate_limits (key text primary key, window_start timestamptz not null, attempts integer not null);
alter table public.login_rate_limits enable row level security;
create or replace function public.consume_login_attempt(p_key text, p_limit integer) returns boolean
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  insert into login_rate_limits(key, window_start, attempts) values(p_key, now(), 1)
  on conflict(key) do update set attempts = case when login_rate_limits.window_start < now() - interval '1 minute' then 1 else login_rate_limits.attempts + 1 end,
    window_start = case when login_rate_limits.window_start < now() - interval '1 minute' then now() else login_rate_limits.window_start end
  returning attempts into n;
  return n <= p_limit;
end $$;
revoke all on function public.consume_login_attempt(text, integer) from public, anon, authenticated;
grant execute on function public.consume_login_attempt(text, integer) to service_role;

commit;

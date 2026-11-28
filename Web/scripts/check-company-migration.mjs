// Usage: node Web/scripts/check-company-migration.mjs /path/to/pglite/dist/index.js
// PGlite is installed in a temporary tooling directory, outside application dependencies.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const { PGlite } = await import(pathToFileURL(process.argv[2]).href);
const db = new PGlite();
await db.exec(`
  create role anon;
  create role authenticated;
  create role service_role bypassrls;
  create schema auth;
  create schema storage;
  create schema extensions;
  create table auth.users(id uuid primary key, email text);
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects(id uuid default gen_random_uuid(), bucket_id text, name text);
  grant usage on schema public, auth, storage to authenticated;
`);

// The migration under test does not touch vectors. Replace only the baseline's
// pgvector column and RPC definitions because this local runtime lacks pgvector.
let baseline = await readFile(new URL("../../supabase/migrations/202611040001_production_foundation.sql", import.meta.url), "utf8");
baseline = baseline.replace("create extension if not exists vector with schema extensions;", "")
  .replaceAll("extensions.vector(128)", "double precision[]")
  .replace(/create or replace function public.upsert_employee_face_template[\s\S]*?create index attendance_checked_in_at_idx/, "create index attendance_checked_in_at_idx")
  .split("\n").filter((line) => !line.includes("on function public.upsert_employee_face_template") && !line.includes("on function public.match_employee_face")).join("\n");
await db.exec(baseline);
const adminA = "10000000-0000-0000-0000-000000000001";
const adminB = "10000000-0000-0000-0000-000000000002";
const hr = "10000000-0000-0000-0000-000000000003";
const employeeA = "10000000-0000-0000-0000-000000000004";
const employeeB = "10000000-0000-0000-0000-000000000005";
await db.exec(`
  insert into auth.users(id) values('${adminA}'),('${adminB}'),('${hr}'),('${employeeA}'),('${employeeB}');
  insert into profiles(user_id,role,employee_id,full_name) values
    ('${adminA}','ADMIN',null,'Admin A'),('${adminB}','ADMIN',null,'Admin B'),('${hr}','HR','HR001','Legacy HR'),
    ('${employeeA}','EMPLOYEE','EMP001','Employee A');
  insert into employees(employee_id,auth_user_id,full_name,work_email,department,designation,created_by)
    values('EMP001','${employeeA}','Employee A','employee-a@example.test','IT','Engineer','${adminA}');
  insert into office_geofences(name,latitude,longitude,radius_meters,updated_by)
    values('Office A',17.45,78.38,250,'${adminA}');
  insert into attendance(employee_id,attendance_date,latitude,longitude,accuracy_meters,distance_from_office_meters,face_similarity,face_model_id)
    values('EMP001','2026-11-01',17.45,78.38,10,0,0.8,'fixture');
`);
const migration = await readFile(new URL("../../supabase/migrations/202611280001_company_accounts_attendance.sql", import.meta.url), "utf8");
await db.exec(migration);
const rows = async (sql) => (await db.query(sql)).rows;
const companies = await rows("select id, admin_user_id from companies");
const companyA = companies.find((c) => c.admin_user_id === adminA).id;
const companyB = companies.find((c) => c.admin_user_id === adminB).id;
assert.equal((await rows("select company_id from profiles where role='HR'"))[0].company_id, null, "Ambiguous legacy HR remains unassigned");
assert.equal((await rows("select count(*)::int as n from attendance"))[0].n, 1, "Old attendance is preserved");
await db.exec(`
  update profiles set company_id='${companyA}' where user_id='${hr}';
  insert into employees(employee_id,login_id,company_id,auth_user_id,full_name,work_email,department,designation)
    values('INTERNALB','EMP001','${companyB}','${employeeB}','Employee B','employee-b@example.test','IT','Engineer');
  insert into profiles(user_id,employee_id,login_id,company_id,role,full_name)
    values('${employeeB}','INTERNALB','EMP001','${companyB}','EMPLOYEE','Employee B');
  insert into office_geofences(company_id,name,latitude,longitude,radius_meters)
    values('${companyB}','Office B',18,79,200)
    on conflict(company_id) do update set name=excluded.name;
`);
async function asUser(id, check) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${id}',false);`);
  try { await check(); } finally { await db.exec("reset role"); }
}
await asUser(adminA, async () => {
  assert.equal((await rows("select * from employees")).length, 1);
  assert.equal((await rows("select * from attendance")).length, 1);
  assert.equal((await rows(`select * from employees where company_id='${companyB}'`)).length, 0);
  assert.equal((await rows("select * from office_geofences"))[0].name, "Office A");
  await assert.rejects(db.exec(`update employees set full_name='unauthorized'`));
});
await asUser(adminB, async () => {
  assert.equal((await rows("select * from attendance")).length, 0);
  assert.equal((await rows("select * from employees"))[0].full_name, "Employee B");
});
await asUser(hr, async () => assert.equal((await rows("select * from attendance")).length, 1));
await db.exec(`update hr_access_settings set permissions=permissions || '{"hr_geotag_monitor":false,"hr_monthly_download":false}'::jsonb where company_id='${companyA}'`);
await asUser(hr, async () => assert.equal((await rows("select * from attendance")).length, 0, "HR attendance permission is enforced by RLS"));
await asUser(employeeA, async () => {
  assert.equal((await rows("select * from employees")).length, 1);
  assert.equal((await rows("select * from attendance")).length, 1);
});
await db.exec(`update profiles set sign_in_enabled=false where user_id='${employeeA}'`);
await asUser(employeeA, async () => {
  assert.equal((await rows("select * from employees")).length, 0);
  assert.equal((await rows("select * from attendance")).length, 0);
});
await assert.rejects(db.exec(`insert into attendance(company_id,employee_id,attendance_date,latitude,longitude,accuracy_meters,distance_from_office_meters,face_similarity,face_model_id)
  values('${companyB}','EMP001','2026-11-02',17,78,10,0,0.8,'fixture')`), /Employee company does not match/);
await db.exec(`insert into duty_requests(company_id,employee_id,location_name,reason,latitude,longitude,accuracy_meters,face_similarity,face_model_id,created_at)
  values('${companyA}','EMP001','Client office','Visit',17,78,10,0.8,'fixture','2026-11-02T10:00:00Z')`);
const requestId = (await rows("select id from duty_requests"))[0].id;
await assert.rejects(db.exec(`select review_company_duty_request('${companyA}','${adminB}','${requestId}','APPROVED')`));
await db.exec(`select review_company_duty_request('${companyA}','${adminA}','${requestId}','APPROVED')`);
assert.equal((await rows("select attendance_type from attendance where attendance_date='2026-11-02'"))[0].attendance_type, "ON_DUTY");
await assert.rejects(db.exec(`select review_company_duty_request('${companyA}','${adminA}','${requestId}','REJECTED')`));
for (let i = 0; i < 10; i++) assert.equal((await rows("select consume_login_attempt('fixture',10) as allowed"))[0].allowed, true);
assert.equal((await rows("select consume_login_attempt('fixture',10) as allowed"))[0].allowed, false);
await db.exec(`insert into account_events(company_id,actor_id,target_id,action) values('${companyA}','${adminA}','${employeeA}','CHANGE_PASSWORD')`);
await assert.rejects(db.exec(`insert into account_events(company_id,actor_id,target_id,action) values('${companyA}','${adminA}','${employeeA}','DISABLE_SIGN_IN')`));
await db.exec(`update account_events set outcome='SUCCEEDED'; insert into account_events(company_id,actor_id,target_id,action) values('${companyA}','${adminA}','${employeeA}','DISABLE_SIGN_IN')`);
console.log("PASS: company migration, legacy preservation, shared employee login IDs, company RLS, disabled access, company guards, duty approval, login rate limit");
await db.close();

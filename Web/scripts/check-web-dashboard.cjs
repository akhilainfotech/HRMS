// Isolated fixture integration check: never calls a hosted database.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const { NextRequest } = require("next/server");
class AuthError extends Error { constructor(status, message) { super(message); this.status = status; } }
let role = "ADMIN", failReads = false, writes = 0;
const employees = Array.from({ length: 105 }, (_, i) => ({ employee_id: String(i).padStart(4, "0"), login_id: `EMP${i}`, full_name: `Employee ${i}`, department: "IT", designation: "Engineer", work_email: `employee${i}@fixture.test`, face_enrolled_at: "2026-11-01" }));
const calls = [];
const client = {
  from(table) {
    const filters = [], orders = [];
    let selection = "", head = false, range, write = false;
    const query = {
      select(value, options) { selection = value; head = options?.head; return query; },
      eq(key, value) { filters.push([key, value]); return query; },
      in(key, value) { filters.push([key, value]); return query; },
      gte() { return query; }, lt() { return query; }, lte() { return query; },
      order(key) { orders.push(key); return query; },
      range(start, end) { range = [start, end]; return query; },
      upsert() { write = true; writes++; return query; },
      single() { return query; }, maybeSingle() { return query; },
      then(resolve, reject) {
        try {
          calls.push({ table, selection, filters, range, orders, head });
          if (write) return Promise.resolve({ data: { id: "office-a" }, error: null }).then(resolve, reject);
          if (failReads) return Promise.resolve({ data: null, error: { message: "Fixture database unavailable" } }).then(resolve, reject);
          if (table !== "companies") assert.ok(filters.some(([key, value]) => key === "company_id" && value === "company-a"), `Company filter on ${table}`);
          let data = [], count = 0;
          if (table === "employees") { count = employees.length; data = employees.slice(...[range[0], range[1] + 1]); }
          if (table === "office_geofences") data = { id: "office-a", name: "TRP", latitude: 17.45, longitude: 78.38, radius_meters: 250 };
          if (table === "hr_access_settings") data = { permissions: { hr_add_employee: true, hr_geotag_monitor: true, hr_manage_employee_accounts: true, hr_monthly_download: true, hr_od_approvals: true } };
          if (table === "companies") data = { id: "company-a", code: "TRP", name: "TRP company" };
          if (table === "attendance" && head) count = 237;
          if (table === "duty_requests" && head) count = 12;
          if (table === "profiles" && selection === "employee_id,sign_in_enabled") {
            const keys = filters.find(([key]) => key === "employee_id")[1];
            data = keys.map((employee_id) => ({ employee_id, sign_in_enabled: true }));
          }
          return Promise.resolve({ data, count, error: null }).then(resolve, reject);
        } catch (error) { return Promise.reject(error).then(resolve, reject); }
      },
    };
    return query;
  },
};
const cache = {};
function load(relative) {
  const file = path.join(__dirname, "..", relative);
  if (cache[file]) return cache[file];
  const module = { exports: {} }; cache[file] = module.exports;
  const code = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function("require", "module", "exports", code)((name) => {
    if (name.endsWith("supabase/request-auth")) return {
      AuthError,
      requireAppRole: async () => ({ supabase: client, user: { id: "admin-a" }, profile: { user_id: "admin-a", company_id: "company-a", role } }),
      requireSameOriginMutation: (request) => { if (request.headers.get("origin") !== new URL(request.url).origin) throw new AuthError(403, "Wrong origin"); },
    };
    if (name.endsWith("supabase/admin")) return { createAdminClient: () => client };
    if (name.startsWith("@/")) return load(`${name.slice(2)}.ts`);
    if (name === "./business-time") return load("lib/business-time.ts");
    return require(name);
  }, module, module.exports);
  return module.exports;
}
const route = load("app/api/dashboard/route.ts");
const request = () => new NextRequest("https://hrms.test/api/dashboard?month=2026-11&page=2");
(async () => {
  let response = await route.GET(request());
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.employees.length, 5);
  assert.equal(result.employeesMeta.total, 105);
  assert.equal(result.employeesMeta.page, 2);
  assert.equal(result.employees[0].id, "EMP100");
  assert.ok(result.employees.every((employee) => employee.signInEnabled));
  assert.equal(result.summary.presentToday, 237, "Daily count is independent of the visible page");
  assert.equal(result.summary.pendingRequests, 12);
  assert.ok(calls.some((call) => call.table === "attendance" && call.head && call.filters.some(([key]) => key === "attendance_date")));
  assert.ok(calls.filter((call) => call.table === "profiles" && call.selection === "employee_id,sign_in_enabled").every((call) => call.filters.some(([key, value]) => key === "employee_id" && value.length === 5)));
  const writeRequest = () => new NextRequest("https://hrms.test/api/dashboard", { method: "POST", headers: { origin: "https://hrms.test", "Content-Type": "application/json" }, body: JSON.stringify({ action: "office", office: { name: "TRP", lat: 17.45, lng: 78.38, allowedRadiusMeters: 250 } }) });
  failReads = true;
  response = await route.POST(writeRequest());
  assert.equal(response.status, 503);
  assert.equal((await response.json()).mutationSaved, true, "A successful write followed by an outage must not be reported as a failed save");
  assert.equal(writes, 1);
  response = await route.GET(request());
  assert.equal(response.status, 503, "A database outage is not an empty dashboard");
  role = "HR";
  response = await route.POST(writeRequest());
  assert.equal(response.status, 403);
  assert.equal(writes, 1, "HR cannot overwrite the company office");
  console.log("PASS: actual dashboard route; company filters, paged employee linkage, independent daily counts and confirmed-save/refresh-failure handling");
})().catch((error) => { console.error(error); process.exitCode = 1; });

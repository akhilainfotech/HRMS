const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

class AuthError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function check({ action = "password", password = "12341234", role = "HR", permitted = true,
  targetCompany = "company-a", targetRole = "EMPLOYEE", expected }) {
  const authChanges = [];
  const writes = [];
  const admin = {
    from(table) {
      const filters = {};
      const query = {
        eq(key, value) { filters[key] = value; return query; },
        select() { return query; },
        insert(data) { writes.push({ table, data }); return query; },
        update(data) { writes.push({ table, data }); return query; },
        maybeSingle: async () => ({ data: filters.company_id === targetCompany ? { auth_user_id: "target-user" } : null, error: null }),
        single: async () => ({ data: table === "hr_access_settings" ? { permissions: { hr_manage_employee_accounts: permitted } }
          : table === "profiles" ? { role: targetRole, sign_in_enabled: true } : { id: "event-id" }, error: null }),
        then(resolve, reject) { return Promise.resolve({ error: null }).then(resolve, reject); },
      };
      return query;
    },
    auth: { admin: { updateUserById: async (id, changes) => { authChanges.push({ id, changes }); return { error: null }; } } },
  };
  const auth = { AuthError, requireSameOriginMutation: () => {},
    requireAppRole: async () => ({ user: { id: "actor-user" }, profile: { company_id: "company-a", role } }) };
  const imports = { "next/server": { NextResponse: { json: (body, options) => ({ body, status: options?.status ?? 200 }) } },
    "./supabase/admin": { createAdminClient: () => admin }, "./supabase/request-auth": auth,
    "@/lib/supabase/admin": { createAdminClient: () => admin }, "@/lib/supabase/request-auth": auth };
  function load(relativePath) {
    const source = fs.readFileSync(path.join(__dirname, relativePath), "utf8");
    const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const module = { exports: {} };
    new Function("require", "module", "exports", code)((name) => {
      assert.ok(imports[name], `Unexpected import ${name}`); return imports[name];
    }, module, module.exports);
    return module.exports;
  }
  imports["@/lib/account-management"] = load("../lib/account-management.ts");
  const route = load("../app/api/employees/[employeeId]/reset-password/route.ts");
  const response = await route.POST({ json: async () => ({ action, password }) }, { params: Promise.resolve({ employeeId: "EMP001" }) });
  assert.equal(response.status, expected, JSON.stringify(response.body));
  assert.ok(!JSON.stringify(response.body).includes("12341234"), "Responses never return chosen passwords");
  if (expected === 200) {
    assert.equal(authChanges.length, 1);
    assert.equal(authChanges[0].id, "target-user");
    if (action !== "disable") assert.equal(authChanges[0].changes.password, password);
    if (action === "disable") assert.ok(writes.some((w) => w.table === "profiles" && w.data.sign_in_enabled === false));
    if (action === "enable") assert.ok(writes.some((w) => w.table === "profiles" && w.data.sign_in_enabled === true));
    assert.ok(writes.some((w) => w.table === "account_events" && w.data.company_id === "company-a" && w.data.actor_id === "actor-user"));
    assert.ok(writes.some((w) => w.table === "account_events" && w.data.outcome === "SUCCEEDED"));
  } else assert.equal(authChanges.length, 0, "Rejected actions must not change Auth credentials");
  assert.ok(!JSON.stringify(writes).includes("12341234"), "Password values never enter database or audit writes");
}

(async () => {
  await check({ expected: 200 });
  await check({ role: "ADMIN", expected: 200 });
  await check({ password: "short", expected: 400 });
  await check({ permitted: false, expected: 403 });
  await check({ targetCompany: "company-b", expected: 404 });
  await check({ targetRole: "ADMIN", expected: 409 });
  await check({ action: "disable", password: "", expected: 200 });
  await check({ action: "enable", expected: 200 });
  await check({ action: "enable", password: "", expected: 400 });
  console.log("PASS: actual employee account route and permission helper; chosen passwords, HR/Admin access, company isolation, audit records, disable/enable and no stored or returned passwords");
})().catch((error) => { console.error(error); process.exitCode = 1; });

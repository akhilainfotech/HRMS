const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const { randomUUID } = require("node:crypto");

class AuthError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function check({ latitude = 17.45, longitude = 78.38, accuracy = 10, stale = false,
  matched = true, companyMatches = true, uploadFails = false, duplicate = false, expectedStatus, expectedType }) {
  const writes = [];
  let uploaded = false;
  let removed = false;
  const admin = {
    from(table) {
      const filters = {};
      const query = {
        select() { return query; },
        eq(key, value) { filters[key] = value; return query; },
        maybeSingle: async () => {
          assert.equal(filters.company_id, "company-a", "Every privileged read is scoped to the signed-in company");
          return { data: table === "employees" ? companyMatches ? { employee_id: "internal-a" } : null
            : { name: "Office", latitude: 17.45, longitude: 78.38, radius_meters: 250 }, error: null };
        },
        insert(value) { writes.push(value); return query; },
        single: async () => duplicate ? { data: null, error: { code: "23505" } }
          : { data: { id: writes[0].id, checked_in_at: "2026-11-28T10:00:00Z" }, error: null },
      };
      return query;
    },
    storage: { from: () => ({
      upload: async () => { uploaded = true; return { error: uploadFails ? new Error("fixture") : null }; },
      remove: async () => { removed = true; return { error: null }; },
    }) },
  };
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, "../app/api/attendance/route.ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const imports = {
    "next/server": { NextResponse: { json: (body, options) => ({ status: options?.status ?? 200, body }) } },
    "@/lib/supabase/request-auth": { AuthError, requireAppRole: async () => ({ profile: { employee_id: "internal-a", company_id: "company-a", user_id: "user-a" } }) },
    "@/lib/supabase/admin": { createAdminClient: () => admin },
    "@/lib/attendance-data": {},
    "@/lib/business-time": { businessDate: (date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(date) },
  };
  const fakeFetch = async () => ({ ok: true, json: async () => ({ employee_id: "internal-a", model_id: "fixture", similarity: 0.8, matched }) });
  new Function("require", "module", "exports", "fetch", "process", "crypto", code)(
    (name) => { assert.ok(imports[name], `Unexpected import ${name}`); return imports[name]; }, module, module.exports,
    fakeFetch, { env: { FACE_API_URL: "https://fixture.invalid", FACE_API_TOKEN: "fixture" } }, { randomUUID },
  );
  const form = new FormData();
  form.append("photo", new File([new Uint8Array([1, 2, 3])], "fixture.jpg", { type: "image/jpeg" }));
  form.append("latitude", String(latitude));
  form.append("longitude", String(longitude));
  form.append("accuracyMeters", String(accuracy));
  form.append("locationCapturedAt", String(Date.now() - (stale ? 120000 : 0)));
  const result = await module.exports.POST({ formData: async () => form });
  assert.equal(result.status, expectedStatus, JSON.stringify(result.body));
  if (expectedType) {
    assert.equal(writes[0].attendance_type, expectedType);
    assert.equal(writes[0].company_id, "company-a");
    assert.equal(writes[0].employee_id, "internal-a");
    assert.equal(writes[0].attendance_date, new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(writes[0].checked_in_at)), "Attendance date and saved timestamp agree in IST");
    assert.equal(result.body.attendanceType, expectedType);
    assert.ok(uploaded);
  } else if (duplicate) {
    assert.ok(removed, "Duplicate check-in removes its unused photo");
    assert.equal(result.body.alreadyMarked, true);
  } else {
    assert.equal(writes.length, 0, "Rejected requests must not create attendance");
  }
}

(async () => {
  await check({ expectedStatus: 201, expectedType: "IN_OFFICE" });
  await check({ longitude: 78.39, expectedStatus: 201, expectedType: "OUT_OF_OFFICE" });
  await check({ longitude: 78.38235, accuracy: 50, expectedStatus: 422 });
  await check({ accuracy: 80, expectedStatus: 400 });
  await check({ stale: true, expectedStatus: 400 });
  await check({ matched: false, expectedStatus: 403 });
  await check({ companyMatches: false, expectedStatus: 403 });
  await check({ uploadFails: true, expectedStatus: 503 });
  await check({ duplicate: true, expectedStatus: 409 });
  console.log("PASS: actual attendance route with isolated Auth, face and storage fixtures; inside/outside/boundary, stale GPS, face mismatch, company linkage, storage failure and duplicate cleanup");
})().catch((error) => { console.error(error); process.exitCode = 1; });

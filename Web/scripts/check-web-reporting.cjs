const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
class AuthError extends Error { constructor(status, message) { super(message); this.status = status; } }
function load(file, imports = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function("require", "module", "exports", code)((name) => {
    assert.ok(imports[name], `Unexpected import ${name}`); return imports[name];
  }, module, module.exports);
  return module.exports;
}
const time = load(path.join(__dirname, "../lib/business-time.ts"));
const { attendanceOptions, attendancePage } = load(path.join(__dirname, "../lib/attendance-data.ts"), {
  "./business-time": time, "./supabase/request-auth": { AuthError },
});
const entries = Array.from({ length: 1105 }, (_, index) => ({
  id: String(index).padStart(5, "0"), company_id: "company-a", employee_id: `internal-${index}`, employee: { login_id: `EMP${index}`, full_name: "Employee" },
  attendance_date: "2026-11-28", checked_in_at: "2026-11-28T10:00:00Z", created_at: "2026-11-28T10:00:01Z",
  attendance_type: index % 2 ? "OUT_OF_OFFICE" : "IN_OFFICE", latitude: 17, longitude: 78, accuracy_meters: 10, distance_from_office_meters: 0,
}));
entries.push({ ...entries[0], id: "other-company", company_id: "company-b" }, { ...entries[0], id: "other-month", attendance_date: "2026-10-31" });
const client = {
  from(table) {
    assert.equal(table, "attendance");
    let values = [...entries];
    const order = [];
    const query = {
      select() { return query; },
      eq(key, value) { values = values.filter((r) => r[key] === value); return query; },
      gte(key, value) { values = values.filter((r) => r[key] >= value); return query; },
      lt(key, value) { values = values.filter((r) => r[key] < value); return query; },
      lte(key, value) { values = values.filter((r) => r[key] <= value); return query; },
      order(key) { order.push(key); return query; },
      async range(start, end) {
        values.sort((a, b) => {
          for (const key of order) { const comparison = b[key].localeCompare(a[key]); if (comparison) return comparison; }
          return 0;
        });
        return { data: values.slice(start, end + 1), count: values.length, error: null };
      },
    };
    return query;
  },
};
(async () => {
  assert.equal(time.businessDate("2026-11-28T18:29:59.999Z"), "2026-11-28");
  assert.equal(time.businessDate("2026-11-28T18:30:00.000Z"), "2026-11-29");
  assert.equal(time.formatBusinessTime("2026-11-28T10:56:09Z"), "16:26:09 IST");
  assert.deepEqual(time.monthRange("2024-02"), { start: "2024-02-01", end: "2024-03-01" });
  assert.deepEqual(time.monthRange("2026-12"), { start: "2026-12-01", end: "2027-01-01" });
  assert.throws(() => time.monthRange("2026-13"));
  for (const value of ["=SUM(A1)", "  +SUM(A1)", "@formula", "-formula", "\tformula"]) assert.ok(time.csvCell(value).startsWith('"\''));
  assert.equal(time.csvCell('A "quoted" name'), '"A ""quoted"" name"');
  const params = new URLSearchParams({ month: "2026-11", mode: "ALL", asOf: "2026-11-28T11:00:00Z" });
  const options = attendanceOptions(params);
  const first = await attendancePage(client, "company-a", options);
  assert.equal(first.total, 1105);
  assert.equal(first.records.length, 100);
  entries.push({ ...entries[0], id: "later-entry", created_at: "2026-11-28T11:01:00Z" });
  const ids = first.records.map((r) => r.id);
  for (let page = 2; page <= 12; page++) {
    const result = await attendancePage(client, "company-a", { ...options, page });
    assert.equal(result.total, 1105, "A report cutoff excludes check-ins created during export");
    ids.push(...result.records.map((r) => r.id));
  }
  assert.equal(ids.length, 1105, "Reports include records beyond the previous 500-row limit");
  assert.equal(new Set(ids).size, 1105, "Stable pagination has no duplicated or missing rows");
  const outside = await attendancePage(client, "company-a", { ...options, mode: "OUT_OF_OFFICE" });
  assert.ok(outside.records.every((r) => r.mode === "OUT_OF_OFFICE"));
  assert.throws(() => attendanceOptions(new URLSearchParams({ month: "wrong" })));
  assert.throws(() => attendanceOptions(new URLSearchParams({ page: "0" })));
  assert.throws(() => attendanceOptions(new URLSearchParams({ mode: "INVALID" })));
  console.log("PASS: IST midnight boundaries, leap/year month ranges, safe CSV cells, company/month/type filters, complete paginated reports and stable export cutoff");
})().catch((error) => { console.error(error); process.exitCode = 1; });

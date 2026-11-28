// Usage: node scripts/check-web-refresh.cjs /absolute/path/to/jsdom/lib/api.js
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const { JSDOM } = require(process.argv[2]);
const dom = new JSDOM('<div id="root"></div>', { url: "https://hrms.test/?month=2026-11#attendance" });
global.window = dom.window;
global.document = dom.window.document;
global.HTMLElement = dom.window.HTMLElement;
dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
dom.window.HTMLDialogElement.prototype.close = function () { this.open = false; };
global.IS_REACT_ACT_ENVIRONMENT = true;
const React = require("react");
const { act } = React;
const { createRoot } = require("react-dom/client");
const pending = [];
global.fetch = (url, options) => new Promise((resolve) => pending.push({ url, options, resolve }));
const cache = {};
function load(file) {
  if (cache[file]) return cache[file];
  const compiled = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const module = { exports: {} };
  new Function("require", "module", "exports", "process", compiled)((name) => {
    if (name.endsWith(".css")) return {};
    if (name.startsWith("@/")) return load(path.join(__dirname, "..", `${name.slice(2)}.ts`));
    if (name === "./check-in-photo") return load(path.join(__dirname, "../app/check-in-photo.tsx"));
    if (name === "./password-fields") return load(path.join(__dirname, "../app/password-fields.tsx"));
    return require(name);
  }, module, module.exports, { env: { NEXT_PUBLIC_APP_VERSION: "fixture-release" } });
  cache[file] = module.exports;
  return module.exports;
}
const Home = load(path.join(__dirname, "../app/page.tsx")).default;
const fixture = (changes = {}) => ({
  role: "ADMIN", release: "fixture-release", accountId: "admin-a", company: { id: "company-a", code: "TRP", name: "TRP company" },
  permissions: { hr_add_employee: true, hr_manage_employee_accounts: true, hr_geotag_monitor: true, hr_od_approvals: true, hr_monthly_download: true },
  office: { name: "TRP", lat: 17.45, lng: 78.38, allowedRadiusMeters: 250 }, employees: [], hrUsers: [], requests: [], accountEvents: [],
  attendance: [{ id: "attendance-a", employeeId: "EMP001", employeeName: "Uma", occurredAt: "2026-11-28T10:56:09Z", attendanceDate: "2026-11-28", mode: "IN_OFFICE_GEOTAG", locationLabel: "Office check-in (19 m)" }],
  summary: { today: "2026-11-28", employees: 1, presentToday: 1, pendingRequests: 0 },
  attendanceMeta: { total: 1, page: 1, pageSize: 100, month: "2026-11", mode: "ALL" },
  requestsMeta: { total: 0, page: 1, pageSize: 100 }, accountEventsMeta: { total: 0, page: 1, pageSize: 100 },
  employeesMeta: { total: 0, page: 1, pageSize: 100 }, hrUsersMeta: { total: 0, page: 1, pageSize: 100 },
  asOf: "2026-11-28T10:56:10Z", ...changes,
});
const text = () => document.body.textContent;
const button = (label) => [...document.querySelectorAll("button")].find((b) => b.textContent === label);
async function click(label) {
  const element = button(label); assert.ok(element, `Button ${label} exists`);
  await act(async () => { element.click(); });
}
async function respond(request, body, status = 200) {
  assert.ok(request, "Expected a pending request");
  await act(async () => { request.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })); });
}
function input(label) {
  return [...document.querySelectorAll("label")].find((l) => l.firstChild?.textContent === label)?.querySelector("input");
}
let root;
(async () => {
  root = createRoot(document.getElementById("root"));
  await act(async () => root.render(React.createElement(Home)));
  assert.ok(text().includes("Loading your workspace"));
  assert.ok(!text().includes("Admin and HR sign in"), "Restoring a session must not flash sign-in");
  await respond(pending.shift(), fixture());
  assert.ok(button("Attendance").classList.contains("active"), "Refresh restores the tab from the URL");
  assert.ok(text().includes("16:26:09 IST"), "Attendance renders in IST");
  await click("View submitted selfie");
  await respond(pending.shift(), { error: "No selfie was retained for this check-in." }, 404);
  assert.ok(text().includes("No selfie was retained"), "An older check-in's missing photo has a readable state");
  await click("Close");
  await click("Overview");
  await respond(pending.shift(), fixture());
  const field = input("Office name"); assert.ok(field);
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(field, "Unsaved office");
    field.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  assert.equal(field.value, "Unsaved office");
  const leave = new window.Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leave);
  assert.ok(leave.defaultPrevented, "Unsaved fields trigger the browser leave warning");

  await click("Refresh workspace"); const stale = pending.shift();
  await click("Attendance"); const newer = pending.shift();
  const newest = fixture({ attendance: [{ ...fixture().attendance[0], employeeName: "Latest Uma" }] });
  await respond(newer, newest);
  await respond(stale, fixture({ attendance: [] }));
  assert.ok(text().includes("Latest Uma"), "An older response cannot overwrite newer data");
  await click("Overview"); await respond(pending.shift(), newest);
  assert.equal(input("Office name").value, "Unsaved office", "Refresh preserves the office draft");
  const form = input("Office name").closest("form");
  await act(async () => {
    form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  });
  assert.equal(pending.length, 1, "Double submission sends one save request");
  assert.equal(pending[0].options.method, "POST");
  await respond(pending.shift(), fixture({ office: { ...fixture().office, name: "Unsaved office" } }));
  assert.ok(text().includes("Office geofence saved"));
  const savedLeave = new window.Event("beforeunload", { cancelable: true }); window.dispatchEvent(savedLeave);
  assert.ok(!savedLeave.defaultPrevented, "Confirmed saved fields no longer warn on refresh");
  await click("Refresh workspace"); await respond(pending.shift(), fixture({ release: "next-release" }));
  assert.ok(text().includes("A website update is available"), "An open tab notices a newer deployment");
  await click("Refresh workspace"); await respond(pending.shift(), fixture());

  await click("Employees");
  await respond(pending.shift(), fixture({ employees: [{ id: "EMP001", name: "First employee", department: "IT", designation: "Engineer", faceEnrolled: true }], employeesMeta: { total: 101, page: 1, pageSize: 100 } }));
  assert.ok(text().includes("First employee"));
  await click("Next");
  assert.ok(pending[0].url.includes("page=2"));
  assert.ok(!text().includes("First employee"), "A previous page is not shown under the next page number");
  await respond(pending.shift(), fixture({ employees: [{ id: "EMP101", name: "Last employee", department: "IT", designation: "Engineer", faceEnrolled: true }], employeesMeta: { total: 101, page: 2, pageSize: 100 } }));
  assert.ok(text().includes("Last employee"));
  assert.ok(text().includes("101 records · Page 2 of 2"));
  assert.ok(button("Next").disabled);
  await click("HR accounts");
  await respond(pending.shift(), fixture({ hrUsers: [{ id: "HR001", accountId: "hr-a", name: "HR manager", department: "People" }], hrUsersMeta: { total: 1, page: 1, pageSize: 100 } }));
  assert.ok(text().includes("HR manager"));
  await click("Overview");
  await respond(pending.shift(), fixture({ role: "HR", summary: { today: "2026-11-28", employees: 1250, presentToday: 237, pendingRequests: 12 } }));
  const hrStats = [...document.querySelectorAll(".stat")].map((element) => element.textContent);
  assert.ok(hrStats.includes("Present today237"), "HR overview uses the complete server count for today, not a limited month page");

  await click("Refresh workspace"); await respond(pending.shift(), { error: "Temporary database outage" }, 503);
  assert.ok(text().includes("TRP company"));
  assert.ok(text().includes("Temporary database outage"));
  assert.ok(!text().includes("Admin and HR sign in"), "A temporary failure must not sign the user out");
  await click("Refresh workspace"); await respond(pending.shift(), { error: "Sign in is required." }, 401);
  assert.ok(text().includes("Admin and HR sign in"), "An expired session returns to sign-in");
  assert.ok(!text().includes("Unsaved office"), "Account data is cleared on session expiry");
  await act(async () => root.unmount());
  dom.window.close();
  console.log("PASS: actual React workspace restores navigation and IST, preserves unsaved fields, warns before refresh, ignores stale responses, prevents double saves, survives temporary outages, clears expired sessions");
})().catch(async (error) => {
  console.error(error);
  if (root) await act(async () => root.unmount());
  dom.window.close(); process.exitCode = 1;
});

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const { NextRequest } = require("next/server");
const originalFetch = global.fetch;
const cookies = new Map();
const requests = [];
let allowed = true;
let outage = false;
let profile = { role: "ADMIN", company_id: "company-a", sign_in_enabled: true };
const user = { id: "10000000-0000-0000-0000-000000000001", email: "admin@example.test", aud: "authenticated", role: "authenticated" };
const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const token = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: user.id, exp: Math.floor(Date.now() / 1000) + 3600, role: "authenticated" })}.fixture`;
function response(body, status = 200) { return new Response(body === null ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }); }
global.fetch = async (input, options = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url);
  assert.equal(url.origin, "https://fixture.supabase.test", "Only isolated fixture requests are allowed");
  requests.push({ path: url.pathname, body: options.body });
  if (url.pathname === "/rest/v1/rpc/consume_login_attempt") return response(allowed);
  if (url.pathname === "/auth/v1/token") {
    if (outage) return response({ message: "Fixture service unavailable" }, 503);
    const body = JSON.parse(options.body);
    if (body.password !== "12341234") return response({ error: "invalid_grant", error_description: "Invalid credentials", code: "invalid_credentials" }, 400);
    return response({ access_token: token, refresh_token: "fixture-refresh", expires_in: 3600, token_type: "bearer", user });
  }
  if (url.pathname === "/rest/v1/profiles") return response(profile);
  if (url.pathname === "/auth/v1/logout") return response(null, 204);
  throw new Error(`Unexpected fixture request ${url.pathname}`);
};
const cache = {};
function load(relative) {
  const file = path.join(__dirname, "..", relative);
  if (cache[file]) return cache[file];
  const module = { exports: {} }; cache[file] = module.exports;
  const code = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function("require", "module", "exports", "process", code)((name) => {
    if (name === "next/headers") return { cookies: async () => ({
      getAll: () => [...cookies.entries()].map(([name, value]) => ({ name, value })),
      set: (name, value, options) => options?.maxAge === 0 ? cookies.delete(name) : cookies.set(name, value),
    }) };
    if (name.startsWith("@/")) return load(`${name.slice(2)}.ts`);
    if (name.startsWith("./")) return load(path.relative(path.join(__dirname, ".."), path.resolve(path.dirname(file), `${name}.ts`)));
    return require(name);
  }, module, module.exports, { env: {
    NEXT_PUBLIC_SUPABASE_URL: "https://fixture.supabase.test", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "fixture-publishable", SUPABASE_SECRET_KEY: "fixture-secret",
  } });
  return module.exports;
}
const route = load("app/api/session/route.ts");
function request(body, origin = "https://hrms.test") {
  return new NextRequest("https://hrms.test/api/session", { method: "POST", headers: { origin, "Content-Type": "application/json" }, body: JSON.stringify(body) });
}
(async () => {
  let result = await route.POST(request({ action: "sign-in", email: user.email, password: "12341234" }));
  assert.equal(result.status, 200, await result.text());
  assert.ok(cookies.size > 0, "Successful server sign-in writes the SSR session cookie");
  assert.ok([...cookies.keys()].some((key) => key.startsWith("sb-")));
  result = await route.POST(request({ action: "sign-out" }));
  assert.equal(result.status, 200);
  assert.equal(cookies.size, 0, "Local sign-out clears this browser's cookies");
  result = await route.POST(request({ action: "sign-in", email: user.email, password: "wrong-password" }));
  assert.equal(result.status, 401);
  assert.equal(cookies.size, 0);
  profile = { ...profile, role: "EMPLOYEE" };
  result = await route.POST(request({ action: "sign-in", email: user.email, password: "12341234" }));
  assert.equal(result.status, 403);
  assert.equal(cookies.size, 0, "An employee account cannot leave a web-admin session behind");
  profile = { ...profile, role: "ADMIN", sign_in_enabled: false };
  result = await route.POST(request({ action: "sign-in", email: user.email, password: "12341234" }));
  assert.equal(result.status, 403);
  assert.equal(cookies.size, 0, "A disabled account leaves no signed-in browser session");
  result = await route.POST(request({ action: "sign-in", email: user.email, password: "12341234" }, "https://another-site.test"));
  assert.equal(result.status, 403, "Cross-origin mutations are rejected");
  allowed = false;
  const attemptsBeforeLimit = requests.filter((r) => r.path === "/auth/v1/token").length;
  result = await route.POST(request({ action: "sign-in", email: user.email, password: "12341234" }));
  assert.equal(result.status, 429);
  assert.equal(requests.filter((r) => r.path === "/auth/v1/token").length, attemptsBeforeLimit);
  allowed = true; outage = true;
  result = await route.POST(request({ action: "sign-in", email: user.email, password: "12341234" }));
  assert.equal(result.status, 503, "An Auth outage is not reported as invalid credentials");
  const rateBodies = requests.filter((r) => r.path.includes("consume_login_attempt")).map((r) => JSON.parse(r.body));
  assert.ok(rateBodies.every((body) => /^[a-f0-9]{64}$/.test(body.p_key)), "Rate keys store hashes rather than passwords or emails");
  console.log("PASS: actual server sign-in with Supabase SSR client, cookie creation/clearing, role rejection, same-origin enforcement, throttling and service-outage handling using isolated fetch fixtures");
})().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => { global.fetch = originalFetch; });

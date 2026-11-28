import { createClient } from "@supabase/supabase-js";

// Supply these through the environment. Passwords are never printed or written.
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const secret = process.env.SUPABASE_SECRET_KEY;
const name = process.env.HRMS_COMPANY_NAME?.trim();
const code = process.env.HRMS_COMPANY_CODE?.trim().toUpperCase();
const email = process.env.HRMS_ADMIN_EMAIL?.trim().toLowerCase();
const password = process.env.HRMS_ADMIN_PASSWORD;
if (!url || !secret || !name || name.length > 120 || !code || !/^[A-Z0-9_-]{3,40}$/.test(code) || !email?.includes("@") || !password || password.length < 8 || password.length > 128) {
  throw new Error("Set the Supabase URL and secret, HRMS_COMPANY_NAME, HRMS_COMPANY_CODE, HRMS_ADMIN_EMAIL and HRMS_ADMIN_PASSWORD (8–128 characters).");
}
const admin = createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });
let userId;
let companyId;
try {
  const { data: created, error: authError } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (authError || !created.user) throw new Error(authError?.message ?? "Could not create Admin sign-in.");
  userId = created.user.id;
  const { data: company, error: companyError } = await admin.from("companies")
    .insert({ name, code, admin_user_id: userId }).select("id").single();
  if (companyError || !company) throw new Error("Could not create company. Check whether the code is already in use.");
  companyId = company.id;
  const { error: profileError } = await admin.from("profiles").insert({
    user_id: userId, company_id: companyId, role: "ADMIN", full_name: name, sign_in_enabled: true,
  });
  if (profileError) throw new Error("Could not link the Admin profile.");
  const { error: settingsError } = await admin.from("hr_access_settings").insert({
    company_id: companyId, permissions: {
      hr_add_employee: true, hr_manage_employee_accounts: true, hr_geotag_monitor: true, hr_od_approvals: true, hr_monthly_download: true,
    },
  });
  if (settingsError) throw new Error("Could not create company permissions.");
  console.log("Company and Admin created. Sign in with the email and password supplied.");
} catch (error) {
  // Only compensate objects created by this invocation, never an existing account.
  if (userId) await admin.from("profiles").delete().eq("user_id", userId);
  if (companyId) {
    await admin.from("hr_access_settings").delete().eq("company_id", companyId);
    await admin.from("companies").delete().eq("id", companyId);
  }
  if (userId) await admin.auth.admin.deleteUser(userId);
  throw error;
}

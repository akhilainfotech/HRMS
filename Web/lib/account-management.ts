import { createAdminClient } from "./supabase/admin";
import { AuthError } from "./supabase/request-auth";

export function validatePassword(password: unknown): asserts password is string {
  if (typeof password !== "string" || password.length < 8 || password.length > 128) {
    throw new AuthError(400, "Choose a password with 8 to 128 characters.");
  }
}

export async function requireEmployeeAccountPermission(profile: { role: string; company_id: string }) {
  if (profile.role === "ADMIN") return;
  const { data, error } = await createAdminClient().from("hr_access_settings").select("permissions")
    .eq("company_id", profile.company_id).single();
  if (error || data.permissions?.hr_manage_employee_accounts !== true) {
    throw new AuthError(403, "Admin has disabled employee sign-in management for HR.");
  }
}

export async function startAccountEvent(companyId: string, actorId: string, targetId: string | null, action: string) {
  const { data, error } = await createAdminClient().from("account_events").insert({
    company_id: companyId, actor_id: actorId, target_id: targetId, action,
  }).select("id").single();
  if (error?.code === "23505") throw new AuthError(409, "Another account change is in progress. Wait before retrying.");
  if (error || !data) throw new AuthError(503, "Could not record the account change. Try again.");
  return data.id as string;
}

export async function finishAccountEvent(id: string, succeeded: boolean, targetId?: string) {
  const { error } = await createAdminClient().from("account_events").update({
    outcome: succeeded ? "SUCCEEDED" : "FAILED", ...(targetId ? { target_id: targetId } : {}),
  }).eq("id", id);
  // A pending event remains visible if an Auth change completed but logging failed.
  if (error) console.error("Account event completion failed", id);
}

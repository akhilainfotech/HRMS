import { NextResponse, type NextRequest } from "next/server";
import { AuthError, requireAppRole, requireSameOriginMutation } from "@/lib/supabase/request-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { validatePassword, requireEmployeeAccountPermission, startAccountEvent, finishAccountEvent } from "@/lib/account-management";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, context: { params: Promise<{ employeeId: string }> }) {
  let eventId: string | undefined;
  try {
    requireSameOriginMutation(request);
    const { user, profile } = await requireAppRole(request, ["ADMIN", "HR"]);
    await requireEmployeeAccountPermission(profile);
    const { employeeId } = await context.params;
    const body = await request.json();
    if (!["password", "disable", "enable"].includes(body.action)) throw new AuthError(400, "Choose a sign-in action.");
    if (body.action !== "disable") validatePassword(body.password);
    const admin = createAdminClient();
    const { data: employee, error } = await admin.from("employees").select("auth_user_id")
      .eq("company_id", profile.company_id).eq("login_id", employeeId).maybeSingle();
    if (error) throw new AuthError(503, "Could not load the employee account.");
    if (!employee?.auth_user_id) throw new AuthError(404, "Employee sign-in account not found in your company.");
    const targetId = employee.auth_user_id;
    const { data: target, error: targetError } = await admin.from("profiles").select("role,sign_in_enabled")
      .eq("user_id", targetId).eq("company_id", profile.company_id).single();
    if (targetError || target?.role !== "EMPLOYEE") throw new AuthError(409, "Employee account linkage needs review.");
    const action = body.action === "disable" ? "DISABLE_SIGN_IN" : body.action === "enable" ? "ENABLE_SIGN_IN" : "CHANGE_PASSWORD";
    eventId = await startAccountEvent(profile.company_id, user.id, targetId, action);
    // Disabling the profile first also stops requests from existing sessions.
    if (body.action === "disable") {
      const { error: disableError } = await admin.from("profiles").update({ sign_in_enabled: false })
        .eq("user_id", targetId).eq("company_id", profile.company_id);
      if (disableError) throw new AuthError(503, "Could not disable sign-in.");
    }
    const { error: authError } = await admin.auth.admin.updateUserById(targetId, body.action === "disable"
      ? { ban_duration: "876000h" }
      : { password: body.password, ...(body.action === "enable" ? { ban_duration: "none" } : {}) });
    if (authError) throw new AuthError(400, body.action === "disable"
      ? "Employee app access is disabled, but the Auth ban could not be confirmed. Refresh the employee list before retrying."
      : authError.message);
    if (body.action === "enable") {
      const { error: enableError } = await admin.from("profiles").update({ sign_in_enabled: true })
        .eq("user_id", targetId).eq("company_id", profile.company_id);
      if (enableError) throw new AuthError(503, "Password updated, but enabling app access failed. Retry Enable sign-in.");
    }
    await finishAccountEvent(eventId, true);
    return NextResponse.json({ employeeId, message: body.action === "disable" ? "Employee sign-in disabled."
      : body.action === "enable" ? "Employee sign-in enabled with the password you entered." : "Employee password updated." }, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    if (eventId) await finishAccountEvent(eventId, false);
    return NextResponse.json({ error: error instanceof AuthError ? error.message : "Could not update employee sign-in." }, {
      status: error instanceof AuthError ? error.status : 500, headers: { "Cache-Control": "private, no-store" },
    });
  }
}

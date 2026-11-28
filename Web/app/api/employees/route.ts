import { NextResponse, type NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { AuthError, requireAppRole, requireSameOriginMutation } from "@/lib/supabase/request-auth";
import { createAdminClient } from "@/lib/supabase/admin";

import { validatePassword, startAccountEvent, finishAccountEvent } from "@/lib/account-management";

export const dynamic = "force-dynamic";
const employeeIdPattern = /^[A-Z0-9][A-Z0-9_-]{1,31}$/;
// Keep uploads below Vercel Functions' 4.5 MB request-body ceiling.
const maxPhotoBytes = 4 * 1024 * 1024;

export async function POST(request: NextRequest) {
  let eventId: string | undefined;
  let insertedEmployeeId: string | undefined;
  let createdAuthUserId: string | undefined;
  let cleanupFaceEnrollment = false;
  let admin: ReturnType<typeof createAdminClient> | undefined;
  try {
    requireSameOriginMutation(request);
    const { supabase, user, profile } = await requireAppRole(request, ["ADMIN", "HR"]);
    admin = createAdminClient();
    if (profile.role === "HR") {
      const { data: settings } = await supabase.from("hr_access_settings").select("permissions").eq("company_id", profile.company_id).maybeSingle();
      if (settings?.permissions?.hr_add_employee !== true) throw new AuthError(403, "Admin has disabled employee onboarding for HR.");
    }

    const form = await request.formData();
    const loginId = String(form.get("employeeId") ?? "").trim().toUpperCase();
    const fullName = String(form.get("fullName") ?? "").trim();
    const department = String(form.get("department") ?? "").trim();
    const designation = String(form.get("designation") ?? "").trim();
    const workEmail = String(form.get("workEmail") ?? "").trim().toLowerCase();
    const initialPassword = form.get("password");
    validatePassword(initialPassword);
    const employeeId = randomUUID().replaceAll("-", "").toUpperCase();
    const consent = form.get("faceConsent") === "true";
    const photo = form.get("photo");

    if (!employeeIdPattern.test(loginId) || !fullName || !department || !designation || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(workEmail)) {
      return NextResponse.json({ error: "Enter a valid employee ID, name, work email, department, and designation." }, { status: 400 });
    }
    if (!consent) return NextResponse.json({ error: "Record the employee’s consent before face enrollment." }, { status: 400 });
    if (!(photo instanceof File) || !["image/jpeg", "image/png"].includes(photo.type) || photo.size < 1 || photo.size > maxPhotoBytes) {
      return NextResponse.json({ error: "Choose a JPEG or PNG face photo no larger than 4 MB." }, { status: 400 });
    }

    eventId = await startAccountEvent(profile.company_id, user.id, null, "CREATE_EMPLOYEE");
    const { data: employee, error: insertError } = await admin.from("employees").insert({
      employee_id: employeeId, login_id: loginId, company_id: profile.company_id, full_name: fullName, work_email: workEmail, department, designation,
      created_by: user.id, face_consent_at: new Date().toISOString(), face_consent_by: user.id,
    }).select("employee_id").single();
    if (insertError || !employee) throw new AuthError(insertError?.code === "23505" ? 409 : 500, insertError?.code === "23505" ? "Employee ID or email is already registered." : "Could not create employee record.");
    insertedEmployeeId = employee.employee_id;

    const faceApiUrl = process.env.FACE_API_URL;
    const faceApiToken = process.env.FACE_API_TOKEN;
    if (!faceApiUrl || !faceApiToken) throw new AuthError(503, "Face service is not configured on the web server.");
    const faceForm = new FormData();
    faceForm.append("enrolled_by", user.id);
    faceForm.append("image", new Blob([await photo.arrayBuffer()], { type: photo.type }), photo.name || `${employeeId}.jpg`);
    let faceResponse: Response;
    try {
      faceResponse = await fetch(`${faceApiUrl.replace(/\/$/, "")}/internal/employees/${encodeURIComponent(employeeId)}/enrollment`, {
        method: "POST", headers: { Authorization: `Bearer ${faceApiToken}` }, body: faceForm, cache: "no-store",
      });
    } catch (error) {
      // The face service may have completed the write before the connection
      // failed, so compensate when the outcome is unknown.
      cleanupFaceEnrollment = true;
      throw error;
    }
    if (!faceResponse.ok) {
      // A client error (notably 422 face-quality rejection) happens before
      // any enrollment data is stored. Avoid a second cold-start API request.
      cleanupFaceEnrollment = faceResponse.status >= 500;
      const detail = await faceResponse.json().catch(() => ({}));
      throw new Error(detail.detail ?? "Face enrollment failed. Check the photo and face service.");
    }
    cleanupFaceEnrollment = true;

    let authUserId: string;
    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email: workEmail,
      password: initialPassword,
      email_confirm: true,
      user_metadata: { employee_id: employeeId },
    });
    if (created.user && !createError) {
      authUserId = created.user.id;
      createdAuthUserId = authUserId;

    } else {
      throw new AuthError(createError?.code === "email_exists" ? 409 : 400,
        createError?.message ?? "Could not create the employee sign-in account.");
    }
    const { error: profileError } = await admin.from("profiles").upsert({
      user_id: authUserId, role: "EMPLOYEE", employee_id: employeeId, login_id: loginId, company_id: profile.company_id, full_name: fullName, department,
    }, { onConflict: "user_id" });
    if (profileError) throw new Error("Could not link the employee account to its HRMS profile.");
    const { error: linkError } = await admin.from("employees").update({ auth_user_id: authUserId }).eq("employee_id", employeeId);
    if (linkError) throw new Error("Could not link the employee account to the employee record.");
    await finishAccountEvent(eventId, true, authUserId);
    return NextResponse.json({ employeeId: loginId, enrolled: true }, { status: 201, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (eventId) await finishAccountEvent(eventId, false);
    const faceApiUrl = process.env.FACE_API_URL;
    const faceApiToken = process.env.FACE_API_TOKEN;
    if (cleanupFaceEnrollment && insertedEmployeeId && faceApiUrl && faceApiToken) {
      await fetch(`${faceApiUrl.replace(/\/$/, "")}/internal/employees/${encodeURIComponent(insertedEmployeeId)}/enrollment`, { method: "DELETE", headers: { Authorization: `Bearer ${faceApiToken}` }, cache: "no-store" }).catch(() => undefined);
    }
    if (createdAuthUserId && admin) await admin.auth.admin.deleteUser(createdAuthUserId).catch(() => undefined);
    if (insertedEmployeeId && admin) await admin.from("employees").delete().eq("employee_id", insertedEmployeeId);
    const status = error instanceof AuthError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Employee enrollment failed.";
    return NextResponse.json({ error: message }, { status, headers: { "Cache-Control": "private, no-store" } });
  }
}


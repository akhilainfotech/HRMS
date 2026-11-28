import { NextResponse, type NextRequest } from "next/server";
import { AuthError, requireAppRole, requireSameOriginMutation } from "@/lib/supabase/request-auth";
import { createAdminClient } from "@/lib/supabase/admin";

import { attendanceOptions, attendancePage } from "@/lib/attendance-data";
import { businessDate } from "@/lib/business-time";

export const dynamic = "force-dynamic";

const defaultPermissions = { hr_add_employee: true, hr_manage_employee_accounts: true, hr_geotag_monitor: true, hr_od_approvals: true, hr_monthly_download: true };
const officeView = (row: any) => row ? ({ id: row.id, name: row.name, lat: row.latitude, lng: row.longitude, allowedRadiusMeters: row.radius_meters, accuracyMeters: row.anchor_accuracy_meters ?? undefined, capturedAt: row.captured_at ?? undefined }) : { name: "", lat: 0, lng: 0, allowedRadiusMeters: 250 };
const errorResponse = (error: unknown) => {
  const status = error instanceof AuthError ? error.status : 500;
  const message = error instanceof Error ? error.message : "Request failed";
  return NextResponse.json({ error: message }, { status, headers: { "Cache-Control": "private, no-store" } });
};

export async function GET(request: NextRequest) {
  try {
    const { supabase, profile } = await requireAppRole(request, ["ADMIN", "HR"]);
    const options = attendanceOptions(new URL(request.url).searchParams);
    const today = businessDate();
    const [officeResult, settingsResult, employeeResult, attendanceResult, requestsResult, hrUsersResult, todayResult, pendingResult] = await Promise.all([
      createAdminClient().from("office_geofences").select("*").eq("company_id", profile.company_id).maybeSingle(),
      supabase.from("hr_access_settings").select("permissions").eq("company_id", profile.company_id).maybeSingle(),
      supabase.from("employees").select("employee_id,login_id,full_name,department,designation,work_email,face_enrolled_at", { count: "exact" }).eq("company_id", profile.company_id).order("employee_id").range((options.page - 1) * 100, options.page * 100 - 1),
      attendancePage(supabase, profile.company_id, options),
      supabase.from("duty_requests").select("*,employee:employees!inner(login_id,full_name)", { count: "exact" }).eq("company_id", profile.company_id).order("created_at", { ascending: false }).order("id", { ascending: false }).range((options.page - 1) * 100, options.page * 100 - 1),
      supabase.from("profiles").select("user_id,employee_id,login_id,full_name,department", { count: "exact" }).eq("role", "HR").eq("company_id", profile.company_id).order("employee_id").range((options.page - 1) * 100, options.page * 100 - 1),
      supabase.from("attendance").select("id", { count: "exact", head: true }).eq("company_id", profile.company_id).eq("attendance_date", today),
      supabase.from("duty_requests").select("id", { count: "exact", head: true }).eq("company_id", profile.company_id).eq("status", "PENDING"),
    ]);
    const failure = [officeResult, settingsResult, employeeResult, requestsResult, hrUsersResult, todayResult, pendingResult].find((result) => result.error);
    if (failure?.error) return NextResponse.json({ error: "Could not load HRMS data" }, { status: 503, headers: { "Cache-Control": "private, no-store" } });
    const { data: company, error: companyError } = await supabase.from("companies").select("id,code,name")
      .eq("id", profile.company_id).single();
    const employeeKeys = (employeeResult.data ?? []).map((e) => e.employee_id);
    const { data: employeeProfiles, error: employeeProfileError } = employeeKeys.length ? await supabase.from("profiles")
      .select("employee_id,sign_in_enabled").eq("company_id", profile.company_id).eq("role", "EMPLOYEE").in("employee_id", employeeKeys)
      : { data: [], error: null };
    if (companyError || employeeProfileError) throw new Error("Could not load company accounts.");
    const enabled = new Map((employeeProfiles ?? []).map((p) => [p.employee_id, p.sign_in_enabled]));
    const { data: accountEvents, error: eventsError, count: eventsCount } = await supabase.from("account_events")
      .select("id,actor_id,target_id,action,outcome,created_at", { count: "exact" }).eq("company_id", profile.company_id)
      .order("created_at", { ascending: false }).order("id", { ascending: false }).range((options.page - 1) * 100, options.page * 100 - 1);
    if (eventsError) throw new Error("Could not load account activity.");
    const eventAccountIds = [...new Set((accountEvents ?? []).flatMap((e) => [e.actor_id, e.target_id]).filter(Boolean))];
    const { data: accountNames, error: namesError } = eventAccountIds.length ? await supabase.from("profiles")
      .select("user_id,full_name").eq("company_id", profile.company_id).in("user_id", eventAccountIds)
      : { data: [], error: null };
    if (namesError) throw new Error("Could not load account names.");
    const names = new Map((accountNames ?? []).map((p) => [p.user_id, p.full_name]));
    const permissions = settingsResult.data?.permissions ?? defaultPermissions;
    return NextResponse.json({
      role: profile.role,
      release: process.env.NEXT_PUBLIC_APP_VERSION ?? "local",
      accountId: profile.user_id,
      asOf: new Date().toISOString(),
      summary: { today, employees: employeeResult.count ?? 0, presentToday: todayResult.count ?? 0, pendingRequests: pendingResult.count ?? 0 },
      employeesMeta: { total: employeeResult.count ?? 0, page: options.page, pageSize: 100 },
      hrUsersMeta: { total: hrUsersResult.count ?? 0, page: options.page, pageSize: 100 },
      requestsMeta: { total: requestsResult.count ?? 0, page: options.page, pageSize: 100 },
      accountEventsMeta: { total: eventsCount ?? 0, page: options.page, pageSize: 100 },
      attendanceMeta: { total: attendanceResult.total, page: attendanceResult.page, pageSize: attendanceResult.pageSize, month: attendanceResult.month, mode: attendanceResult.mode },
      company,
      accountEvents: (accountEvents ?? []).map((event) => ({ id: event.id, action: event.action, outcome: event.outcome,
        actor: names.get(event.actor_id) ?? "Account", target: names.get(event.target_id) ?? "Account setup", occurredAt: event.created_at })),
      permissions,
      office: officeView(officeResult.data),
      hrUsers: profile.role === "ADMIN" ? (hrUsersResult.data ?? []).map((hr) => ({ id: hr.login_id ?? hr.employee_id ?? "Unassigned", accountId: hr.user_id, name: hr.full_name, department: hr.department ?? "" })) : [],
      employees: (profile.role === "ADMIN" || permissions.hr_add_employee || permissions.hr_manage_employee_accounts ? employeeResult.data ?? [] : []).map((e) => ({ id: e.login_id ?? e.employee_id, signInEnabled: enabled.get(e.employee_id) ?? false, name: e.full_name, department: e.department, designation: e.designation, email: e.work_email, faceEnrolled: !!e.face_enrolled_at })),
      attendance: (profile.role === "ADMIN" || permissions.hr_geotag_monitor || permissions.hr_monthly_download) ? attendanceResult.records : [],
      requests: profile.role === "ADMIN" || permissions.hr_od_approvals ? (requestsResult.data ?? []).map((row) => {
        const employee = Array.isArray(row.employee) ? row.employee[0] : row.employee;
        return { id: row.id, employeeId: employee?.login_id ?? row.employee_id, employeeName: employee?.full_name ?? row.employee_id,
          locationName: row.location_name, reason: row.reason, status: row.status, createdAt: row.created_at };
      }) : [],
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) { return errorResponse(error); }
}

export async function POST(request: NextRequest) {
  try {
    requireSameOriginMutation(request);
    const { supabase, user, profile } = await requireAppRole(request, ["ADMIN", "HR"]);
    const body = await request.json();
    if (body.action === "company") {
      if (profile.role !== "ADMIN") throw new AuthError(403, "Only Admin can change company settings.");
      const code = String(body.code ?? "").trim().toUpperCase();
      const name = String(body.name ?? "").trim();
      if (!/^[A-Z0-9_-]{3,40}$/.test(code) || !name || name.length > 120) throw new AuthError(400, "Enter a company name and code (3–40 letters, digits, hyphens or underscores).");
      const { error } = await createAdminClient().from("companies").update({ code, name }).eq("id", profile.company_id);
      if (error) throw new AuthError(409, "Could not update company settings. The code may already be in use.");
    } else if (body.action === "office") {
      if (profile.role !== "ADMIN") throw new AuthError(403, "Only Admin can change the office geofence.");
      const office = body.office;
      if (!office || typeof office.name !== "string" || !office.name.trim() || !Number.isFinite(office.lat) || office.lat < -90 || office.lat > 90 || !Number.isFinite(office.lng) || office.lng < -180 || office.lng > 180 || !Number.isInteger(office.allowedRadiusMeters) || office.allowedRadiusMeters < 25 || office.allowedRadiusMeters > 5000) {
        return NextResponse.json({ error: "Enter a valid office name, coordinates, and radius (25–5000 m)." }, { status: 400 });
      }
      if (office.lat === 0 && office.lng === 0) {
        return NextResponse.json({ error: "The office coordinates are still 0, 0. Capture the actual office location or enter its verified coordinates before saving." }, { status: 400 });
      }
      if (office.accuracyMeters !== undefined && (!Number.isFinite(office.accuracyMeters) || office.accuracyMeters < 0 || office.accuracyMeters > 50)) {
        return NextResponse.json({ error: "GPS fix is too imprecise. Capture a new location with 50 m accuracy or better." }, { status: 400 });
      }
      const values = { name: office.name.trim(), latitude: office.lat, longitude: office.lng, radius_meters: office.allowedRadiusMeters, anchor_accuracy_meters: office.accuracyMeters ?? null, captured_at: office.capturedAt ?? null, updated_by: user.id, updated_at: new Date().toISOString() };
      const { data: saved, error } = await createAdminClient().from("office_geofences")
        .upsert({ company_id: profile.company_id, singleton: true, ...values }, { onConflict: "company_id" })
        .select("id").single();
      if (error || !saved) {
        console.error("Office geofence save failed", error?.code ?? "no_row");
        throw new AuthError(503, "Could not confirm the office geofence in the database. Retry saving or contact your administrator.");
      }
    } else if (body.action === "permissions") {
      if (profile.role !== "ADMIN") throw new AuthError(403, "Only Admin can change HR permissions.");
      const permissions = body.permissions;
      if (!permissions || Object.keys(defaultPermissions).some((key) => typeof permissions[key] !== "boolean")) return NextResponse.json({ error: "Invalid HR permissions." }, { status: 400 });
      const { error } = await createAdminClient().from("hr_access_settings").upsert({ company_id: profile.company_id, singleton: true, permissions, updated_by: user.id, updated_at: new Date().toISOString() }, { onConflict: "company_id" });
      if (error) throw error;
    } else if (body.action === "decision") {
      if (profile.role === "HR") {
        const { data: settings } = await supabase.from("hr_access_settings").select("permissions").eq("company_id", profile.company_id).maybeSingle();
        if (settings?.permissions?.hr_od_approvals !== true) throw new AuthError(403, "Admin has disabled on-duty approvals for HR.");
      }
      if (!body.id || !["APPROVED", "REJECTED"].includes(body.status)) return NextResponse.json({ error: "Invalid request decision." }, { status: 400 });
      const { error } = await createAdminClient().rpc("review_company_duty_request", {
        p_company_id: profile.company_id, p_actor_id: user.id, p_id: body.id, p_status: body.status,
      });
      if (error) throw new AuthError(409, "This request could not be reviewed. It may already be decided.");
    } else {
      return NextResponse.json({ error: "Unsupported action. Use the dedicated employee enrollment and attendance endpoints." }, { status: 400 });
    }

    const refreshed = await GET(request);
    if (!refreshed.ok) return NextResponse.json({
      error: "Your change was saved, but the refreshed workspace could not be loaded. Select Refresh workspace before retrying the change.",
      mutationSaved: true,
    }, { status: 503, headers: { "Cache-Control": "private, no-store" } });
    return refreshed;
  } catch (error) { return errorResponse(error); }
}

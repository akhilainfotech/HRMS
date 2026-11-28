import { NextResponse, type NextRequest } from "next/server";
import { AuthError, requireAppRole } from "@/lib/supabase/request-auth";

import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const { supabase, profile } = await requireAppRole(request, ["EMPLOYEE"]);
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    const [office, attendance] = await Promise.all([
      createAdminClient().from("office_geofences").select("name,latitude,longitude,radius_meters").eq("company_id", profile.company_id).maybeSingle(),
      supabase.from("attendance").select("id,employee_id,checked_in_at").eq("employee_id", profile.employee_id).eq("attendance_date", today).maybeSingle(),
    ]);
    if (office.error || attendance.error) return NextResponse.json({ error: "Could not load attendance settings." }, { status: 503 });
    const { data: company, error: companyError } = await supabase.from("companies").select("name,code").eq("id", profile.company_id).single();
    if (companyError) throw new Error("Could not load company settings.");
    return NextResponse.json({
      company,
      profile: { id: profile.login_id ?? profile.employee_id, name: profile.full_name, department: profile.department ?? "" },
      office: office.data ? { name: office.data.name, lat: office.data.latitude, lng: office.data.longitude, allowedRadiusMeters: office.data.radius_meters } : null,
      todayAttendance: attendance.data ? { id: attendance.data.id, occurredAt: attendance.data.checked_in_at } : null,
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    const status = error instanceof AuthError ? error.status : 500;
    return NextResponse.json({ error: error instanceof Error ? error.message : "Request failed" }, { status });
  }
}

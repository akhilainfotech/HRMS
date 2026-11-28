import type { SupabaseClient } from "@supabase/supabase-js";
import type { AttendanceRecord } from "./types";
import { AuthError } from "./supabase/request-auth";
import { businessDate, monthRange } from "./business-time";

export const attendancePageSize = 100;
const types: Record<string, string> = {
  IN_OFFICE_GEOTAG: "IN_OFFICE", OUT_OF_OFFICE: "OUT_OF_OFFICE", ON_DUTY_OUT_OF_GEOTAG: "ON_DUTY",
};

export function attendanceOptions(params: URLSearchParams) {
  const month = params.get("month") ?? businessDate().slice(0, 7);
  let range;
  try { range = monthRange(month); } catch { throw new AuthError(400, "Select a valid attendance month."); }
  const page = Number(params.get("page") ?? "1");
  const mode = params.get("mode") ?? "ALL";
  const asOf = params.get("asOf") ?? new Date().toISOString();
  if (!Number.isFinite(Date.parse(asOf)) || Date.parse(asOf) > Date.now() + 10000) throw new AuthError(400, "Select a valid report time.");
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000000 || (mode !== "ALL" && !types[mode])) {
    throw new AuthError(400, "Select a valid attendance page and type.");
  }
  return { month, page, mode, asOf, ...range };
}

export async function attendancePage(supabase: SupabaseClient, companyId: string, options: ReturnType<typeof attendanceOptions>) {
  let query = supabase.from("attendance").select(
    "id,employee_id,attendance_date,checked_in_at,attendance_type,latitude,longitude,accuracy_meters,distance_from_office_meters,employee:employees!inner(login_id,full_name)",
    { count: "exact" },
  ).eq("company_id", companyId).gte("attendance_date", options.start).lt("attendance_date", options.end).lte("created_at", options.asOf);
  if (options.mode !== "ALL") query = query.eq("attendance_type", types[options.mode]);
  const { data, error, count } = await query.order("checked_in_at", { ascending: false }).order("id", { ascending: false })
    .range((options.page - 1) * attendancePageSize, options.page * attendancePageSize - 1);
  if (error) throw new AuthError(503, "Could not load attendance records. Retry refreshing.");
  const records: AttendanceRecord[] = (data ?? []).map((row) => {
    const employee = Array.isArray(row.employee) ? row.employee[0] : row.employee;
    const mode = row.attendance_type === "OUT_OF_OFFICE" ? "OUT_OF_OFFICE"
      : row.attendance_type === "ON_DUTY" ? "ON_DUTY_OUT_OF_GEOTAG" : "IN_OFFICE_GEOTAG";
    return { id: row.id, employeeId: employee?.login_id ?? row.employee_id,
      employeeName: employee?.full_name ?? row.employee_id, occurredAt: row.checked_in_at, attendanceDate: row.attendance_date,
      mode, locationLabel: `${mode === "OUT_OF_OFFICE" ? "Out-of-office" : mode === "ON_DUTY_OUT_OF_GEOTAG" ? "On-duty" : "Office"} check-in (${Math.round(row.distance_from_office_meters)} m)`,
      latitude: row.latitude, longitude: row.longitude, accuracyMeters: row.accuracy_meters };
  });
  return { records, total: count ?? 0, page: options.page, pageSize: attendancePageSize, month: options.month, mode: options.mode, asOf: options.asOf };
}

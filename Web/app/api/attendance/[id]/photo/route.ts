import { NextResponse, type NextRequest } from "next/server";
import { AuthError, requireAppRole } from "@/lib/supabase/request-auth";
import { createAdminClient } from "@/lib/supabase/admin";

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
  try {
    const { supabase, profile } = await requireAppRole(request, ["ADMIN", "HR"]);
    if (profile.role === "HR") {
      const { data, error } = await supabase.from("hr_access_settings").select("permissions").eq("company_id", profile.company_id).maybeSingle();
      if (error) throw new AuthError(503, "Could not check attendance access.");
      if (data && data.permissions?.hr_geotag_monitor !== true) throw new AuthError(403, "Attendance monitor access is required.");
    }
    const { id } = await context.params;
    if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id)) throw new AuthError(400, "Invalid attendance record.");
    const { data: record, error: recordError } = await supabase.from("attendance").select("id").eq("id", id).eq("company_id", profile.company_id).maybeSingle();
    if (recordError) throw new AuthError(503, "Could not load the attendance record.");
    if (!record) throw new AuthError(404, "Attendance record not found.");
    const { data, error } = await createAdminClient().storage.from("attendance-evidence").download(id);
    if (error || !data) {
      const storageError = error as { status?: number; statusCode?: string; message?: string } | null;
      const status = Number(storageError?.statusCode ?? storageError?.status);
      const missing = status === 404 || (status === 400 && /not found|does not exist/i.test(storageError?.message ?? ""));
      if (error && !missing) throw new AuthError(503, "Could not load the check-in selfie. Retry shortly.");
      throw new AuthError(404, "No selfie was retained for this check-in.");
    }
    if (!["image/jpeg", "image/png"].includes(data.type)) throw new AuthError(503, "Unsupported selfie format.");
    return new NextResponse(data, { headers: { ...headers, "Content-Type": data.type } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof AuthError ? error.message : "Could not load the check-in selfie." }, {
      status: error instanceof AuthError ? error.status : 500, headers,
    });
  }
}

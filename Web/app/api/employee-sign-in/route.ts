import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";

const invalid = () => NextResponse.json({ error: "Check your company code, employee ID or email, and password." }, { status: 401 });

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const login = typeof body.login === "string" ? body.login.trim() : "";
    const code = typeof body.companyCode === "string" ? body.companyCode.trim().toUpperCase() : "";
    if (!login || login.length > 254 || code.length > 40 || typeof body.password !== "string" || body.password.length > 128) return invalid();
    const admin = createAdminClient();
    const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
    const keys = [`ip:${ip}`, `account:${code}:${login.toLowerCase()}`];
    for (const [index, value] of keys.entries()) {
      const { data, error } = await admin.rpc("consume_login_attempt", {
        p_key: createHash("sha256").update(value).digest("hex"), p_limit: index === 0 ? 30 : 10,
      });
      if (error) throw new Error("Rate limit unavailable");
      if (data !== true) return NextResponse.json({ error: "Too many sign-in attempts. Try again in a minute." }, { status: 429 });
    }
    const { data: company, error: companyError } = await admin.from("companies").select("id").eq("code", code).maybeSingle();
    if (companyError) throw companyError;
    if (!company && !login.includes("@")) return invalid();
    let email = login.toLowerCase();
    if (!login.includes("@")) {
      const { data: employee, error } = await admin.from("employees").select("work_email")
        .eq("company_id", company!.id).eq("login_id", login.toUpperCase()).maybeSingle();
      if (error) throw error;
      // Still perform password authentication for unknown IDs, without exposing a lookup result.
      email = employee?.work_email ?? "unknown-employee@invalid.example";
    }
    const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    });
    const { data: auth, error } = await client.auth.signInWithPassword({ email, password: body.password });
    if (error || !auth.session) return invalid();
    const { data: profile, error: profileError } = await admin.from("profiles").select("company_id,role,sign_in_enabled")
      .eq("user_id", auth.user.id).single();
    if (profileError || !profile?.company_id || profile.role !== "EMPLOYEE" || !profile.sign_in_enabled || (code && profile.company_id !== company?.id)) {
      await client.auth.signOut({ scope: "local" });
      return invalid();
    }
    return NextResponse.json({ access_token: auth.session.access_token, refresh_token: auth.session.refresh_token }, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch {
    return NextResponse.json({ error: "Employee sign-in is temporarily unavailable. Try again." }, { status: 503 });
  }
}

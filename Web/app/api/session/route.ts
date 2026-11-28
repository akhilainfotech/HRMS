import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { AuthError, requireAppRole, requireSameOriginMutation } from "@/lib/supabase/request-auth";
import { validatePassword } from "@/lib/account-management";

export async function POST(request: NextRequest) {
  const headers = { "Cache-Control": "private, no-store" };
  try {
    requireSameOriginMutation(request);
    const body = await request.json();
    if (!["sign-in", "sign-out", "recover", "password"].includes(body.action)) throw new AuthError(400, "Choose a valid sign-in action.");
    const client = await createClient();
    if (body.action === "sign-in" || body.action === "recover") {
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      if (!email.includes("@") || email.length > 254) throw new AuthError(400, "Enter your work email.");
      const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
      for (const [value, limit] of [[`web-ip:${ip}`, 30], [`web-email:${email}`, 10]] as const) {
        const { data, error } = await createAdminClient().rpc("consume_login_attempt", {
          p_key: createHash("sha256").update(value).digest("hex"), p_limit: limit,
        });
        if (error) throw new AuthError(503, "Sign-in is temporarily unavailable. Retry shortly.");
        if (data !== true) throw new AuthError(429, "Too many attempts. Try again in a minute.");
      }
      if (body.action === "recover") {
        const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo: `${new URL(request.url).origin}/reset-password` });
        if (error) throw new AuthError(error.status && error.status < 500 ? 400 : 503, "Could not send the reset link. Retry shortly.");
      } else {
        if (typeof body.password !== "string" || !body.password || body.password.length > 128) throw new AuthError(400, "Enter your password.");
        const { data, error } = await client.auth.signInWithPassword({ email, password: body.password });
        if (error || !data.user) throw new AuthError(error?.status && error.status < 500 ? 401 : 503,
          error?.status && error.status < 500 ? "Check your email and password." : "The sign-in service is temporarily unavailable. Retry shortly.");
        const { data: profile, error: profileError } = await client.from("profiles").select("role,company_id,sign_in_enabled").eq("user_id", data.user.id).single();
        if (profileError || !profile || !profile.sign_in_enabled || !profile.company_id || !["ADMIN", "HR"].includes(profile.role)) {
          await client.auth.signOut({ scope: "local" });
          if (profileError && profileError.code !== "PGRST116") throw new AuthError(503, "Could not load your account. Retry signing in.");
          throw new AuthError(403, "This account needs an enabled Admin or HR profile assigned to a company.");
        }
      }
    } else if (body.action === "password") {
      await requireAppRole(request, ["ADMIN", "HR"]);
      validatePassword(body.password);
      const { error } = await client.auth.updateUser({ password: body.password });
      if (error) throw new AuthError(400, error.message);
    } else {
      const { error } = await client.auth.signOut({ scope: "local" });
      if (error) throw new AuthError(503, "Could not sign out. Retry shortly.");
    }
    return NextResponse.json({ success: true }, { headers });
  } catch (error) {
    return NextResponse.json({ error: error instanceof AuthError ? error.message : "Could not complete this sign-in action. Retry shortly." }, {
      status: error instanceof AuthError ? error.status : 503, headers,
    });
  }
}

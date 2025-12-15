import { randomBytes } from "crypto";
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { createRouteHandlerClient } from "@supabase/auth-helpers-nextjs";

function generateToken() {
  return randomBytes(32).toString("base64url"); // long token to reduce brute-force risk
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) {
  try {
    const { projectId } = await context.params;
    const supabase = createRouteHandlerClient({ cookies });
    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();

    if (sessionError) {
      return NextResponse.json(
        { error: "Unable to verify session" },
        { status: 500 },
      );
    }

    const session = sessionData.session;
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
    }

    const body = (await req.json()) ?? {};
    const { enable, regenerate, expiresAt } = body as {
      enable?: boolean;
      regenerate?: boolean;
      expiresAt?: string | null;
    };

    if (typeof enable !== "boolean") {
      return NextResponse.json({ error: "Missing enable flag" }, { status: 400 });
    }

    const { data: project, error: projectError } = await supabase
      .from("projects")
      .select("id, user_id, share_token, share_enabled, share_expires_at")
      .eq("id", projectId)
      .single();

    if (projectError) {
      const status = projectError.code === "PGRST116" ? 404 : 500;
      return NextResponse.json({ error: "Project not found" }, { status });
    }

    if (!project) {
      return NextResponse.json({ error: "Project not found" }, { status: 404 });
    }

    if (project.user_id !== session.user.id) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    if (enable) {
      const token = regenerate || !project.share_token ? generateToken() : project.share_token;
      const updateBody: Record<string, unknown> = { share_enabled: true, share_token: token };

      if (expiresAt === null) {
        updateBody.share_expires_at = null;
      } else if (typeof expiresAt === "string" && !Number.isNaN(Date.parse(expiresAt))) {
        updateBody.share_expires_at = expiresAt;
      }

      const { data: updated, error: updateError } = await supabase
        .from("projects")
        .update(updateBody)
        .eq("id", projectId)
        .eq("user_id", session.user.id)
        .select("share_token, share_expires_at")
        .single();

      if (updateError || !updated) {
        return NextResponse.json(
          { error: "Failed to enable sharing" },
          { status: 500 },
        );
      }

      const url = `${req.nextUrl.origin}/share/${updated.share_token}`;
      return NextResponse.json({ url, expiresAt: updated.share_expires_at });
    }

    const { error: disableError } = await supabase
      .from("projects")
      .update({ share_enabled: false })
      .eq("id", projectId)
      .eq("user_id", session.user.id);

    if (disableError) {
      return NextResponse.json(
        { error: "Failed to disable sharing" },
        { status: 500 },
      );
    }

    return NextResponse.json({ disabled: true });
  } catch (error) {
    console.error("Error toggling project sharing", error);
    return NextResponse.json(
      { error: "Unexpected server error" },
      { status: 500 },
    );
  }
}

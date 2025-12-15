import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

function getBearerToken(req: Request) {
  const header = req.headers.get("authorization") ?? req.headers.get("Authorization");
  if (!header) return null;
  const [type, token] = header.split(" ");
  if (!type || type.toLowerCase() !== "bearer") return null;
  if (!token) return null;
  return token.trim();
}

function createSupabaseUserClient(token: string) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) {
    throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY");
  }

  return createClient(url, key, {
    global: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
    auth: {
      persistSession: false,
    },
  });
}

function base64UrlEncode(bytes: Uint8Array) {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes)
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
  }

  if (typeof btoa === "function") {
    let binary = "";
    bytes.forEach((b) => {
      binary += String.fromCharCode(b);
    });
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }

  throw new Error("Unable to generate share token in this runtime.");
}

function generateToken() {
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj?.getRandomValues) {
    throw new Error("Secure random not available.");
  }

  const bytes = new Uint8Array(32);
  cryptoObj.getRandomValues(bytes);
  return base64UrlEncode(bytes); // long token to reduce brute-force risk
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) {
  try {
    const { projectId } = await context.params;
    const token = getBearerToken(req);
    if (!token) {
      return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
    }

    const supabase = createSupabaseUserClient(token);
    const { data: userData, error: userError } = await supabase.auth.getUser(token);
    const userId = userData.user?.id;

    if (userError || !userId) {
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
      if (projectError.code === "PGRST116") {
        return NextResponse.json({ error: "Project not found" }, { status: 404 });
      }

      const message =
        process.env.NODE_ENV === "production"
          ? "Failed to load project"
          : projectError.message;
      return NextResponse.json({ error: message }, { status: 500 });
    }

    if (!project) {
      return NextResponse.json({ error: "Project not found" }, { status: 404 });
    }

    if (project.user_id !== userId) {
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
        .eq("user_id", userId)
        .select("share_token, share_expires_at")
        .single();

      if (updateError || !updated) {
        const message =
          process.env.NODE_ENV === "production"
            ? "Failed to enable sharing"
            : updateError?.message || "Failed to enable sharing";
        return NextResponse.json({ error: message }, { status: 500 });
      }

      const url = `${req.nextUrl.origin}/share/${updated.share_token}`;
      return NextResponse.json({ url, expiresAt: updated.share_expires_at });
    }

    const { error: disableError } = await supabase
      .from("projects")
      .update({ share_enabled: false })
      .eq("id", projectId)
      .eq("user_id", userId);

    if (disableError) {
      const message =
        process.env.NODE_ENV === "production"
          ? "Failed to disable sharing"
          : disableError.message;
      return NextResponse.json({ error: message }, { status: 500 });
    }

    return NextResponse.json({ disabled: true });
  } catch (error) {
    console.error("Error toggling project sharing", error);
    const message =
      process.env.NODE_ENV === "production"
        ? "Unexpected server error"
        : error instanceof Error
          ? error.message
          : "Unexpected server error";

    return NextResponse.json({ error: message }, { status: 500 });
  }
}

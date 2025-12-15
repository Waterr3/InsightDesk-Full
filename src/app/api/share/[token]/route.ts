import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

export const runtime = "nodejs";

type ProjectRow = {
  id: string;
  name: string;
  created_at: string;
  client_id: string | null;
  share_expires_at: string | null;
  clients?: { name: string }[] | null;
};

type InsightRow = {
  id: string;
  content: string;
  status: string | null;
  tags: string[] | string | null;
  created_at: string;
};

export async function GET(
  _req: Request,
  context: { params: Promise<{ token: string }> },
) {
  const { token } = await context.params;
  if (!token) {
    return NextResponse.json({ error: "token is required" }, { status: 400 });
  }

  let admin;
  try {
    admin = supabaseAdmin();
  } catch (err) {
    const message = err instanceof Error ? err.message : "Missing server configuration";
    return NextResponse.json({ error: message }, { status: 501 });
  }

  const { data: project, error: projectError } = await admin
    .from("projects")
    .select("id, name, created_at, client_id, share_expires_at, clients(name)")
    .eq("share_token", token)
    .eq("share_enabled", true)
    .maybeSingle();

  if (projectError) {
    console.error("Share token project lookup failed", projectError);
    return NextResponse.json({ error: "Failed to load shared project" }, { status: 500 });
  }

  if (!project) {
    return NextResponse.json({ error: "This link is invalid or has expired." }, { status: 404 });
  }

  if (project.share_expires_at) {
    const expires = new Date(project.share_expires_at).getTime();
    if (!Number.isNaN(expires) && expires <= Date.now()) {
      return NextResponse.json({ error: "This link is invalid or has expired." }, { status: 404 });
    }
  }

  const { data: insights, error: insightsError } = await admin
    .from("insights")
    .select("id, content, status, tags, created_at")
    .eq("project_id", project.id)
    .order("created_at", { ascending: false })
    .limit(500);

  if (insightsError) {
    console.error("Share token insights lookup failed", insightsError);
    return NextResponse.json({ error: "Failed to load shared insights" }, { status: 500 });
  }

  return NextResponse.json({
    project: project as ProjectRow,
    insights: (insights ?? []) as InsightRow[],
  });
}


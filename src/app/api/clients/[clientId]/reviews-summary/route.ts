import OpenAI from "openai";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getModelName } from "@/lib/modelName";

type ReviewRow = {
  rating: number | null;
  content: string | null;
};

function buildPrompt(reviews: ReviewRow[]) {
  const lines = reviews.map((r) => {
    const rating = typeof r.rating === "number" ? `${r.rating}/5` : "n/a";
    const text = (r.content ?? "").replace(/\s+/g, " ").trim().slice(0, 280);
    return `- (${rating}) ${text}`;
  });

  return [
    "You are helping analyze customer reviews for a single client.",
    "Return a short summary with:",
    "Pros: 3-5 bullets",
    "Cons: 3-5 bullets",
    "Overall: 2-3 short sentences",
    "Keep it concise and actionable. Do not mention PII.",
    "",
    "Reviews:",
    ...lines,
  ].join("\n");
}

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

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ clientId: string }> },
) {
  try {
    const { clientId } = await context.params;
    if (!clientId) {
      return NextResponse.json({ error: "clientId is required" }, { status: 400 });
    }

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

    const { data: projects, error: projectsError } = await supabase
      .from("projects")
      .select("id")
      .eq("user_id", userId)
      .eq("client_id", clientId);

    if (projectsError) {
      return NextResponse.json({ error: projectsError.message }, { status: 500 });
    }

    const projectIds = (projects ?? []).map((p: { id: string }) => p.id).filter(Boolean);
    if (projectIds.length === 0) {
      return NextResponse.json(
        { error: "No projects found for this client." },
        { status: 404 },
      );
    }

    const { data: reviewsData, error: reviewsError } = await supabase
      .from("reviews")
      .select("rating, content")
      .eq("user_id", userId)
      .in("project_id", projectIds)
      .order("created_at", { ascending: false })
      .limit(80);

    if (reviewsError) {
      return NextResponse.json({ error: reviewsError.message }, { status: 400 });
    }

    const reviews = (reviewsData ?? []) as ReviewRow[];
    if (reviews.length === 0) {
      return NextResponse.json({ error: "No reviews found for this client." }, { status: 404 });
    }

    const apiKey = process.env.OPENAI_API_KEY;
    const hasKey = Boolean(apiKey);
    const model = getModelName(hasKey);

    if (!hasKey) {
      return NextResponse.json({
        summary:
          "[DEV MODE] Add OPENAI_API_KEY to generate a pros/cons summary for this client.",
        model,
        totalReviews: reviews.length,
      });
    }

    const openai = new OpenAI({ apiKey });
    const completion = await openai.chat.completions.create({
      model,
      messages: [
        {
          role: "system",
          content: "You summarize customer reviews into pros/cons and an overall takeaway.",
        },
        { role: "user", content: buildPrompt(reviews) },
      ],
    });

    const summary = completion.choices[0]?.message?.content?.trim() ?? "";
    if (!summary) {
      return NextResponse.json({ error: "No content returned from model" }, { status: 500 });
    }

    return NextResponse.json({ summary, model, totalReviews: reviews.length });
  } catch (error) {
    console.error("Error generating client reviews summary", error);
    return NextResponse.json(
      { error: "Server error while generating summary" },
      { status: 500 },
    );
  }
}

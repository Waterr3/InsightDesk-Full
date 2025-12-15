import OpenAI from "openai";
import { NextRequest, NextResponse } from "next/server";
import { getModelName } from "@/lib/modelName";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) ?? {};
    const { prompt } = body;

    if (!prompt || typeof prompt !== "string") {
      return NextResponse.json({ error: "prompt is required" }, { status: 400 });
    }

    const apiKey = process.env.OPENAI_API_KEY;
    const hasKey = Boolean(apiKey);
    const model = getModelName(hasKey);

    if (!hasKey) {
      const preview = prompt.slice(0, 120);
      return NextResponse.json({
        content: `[DEV MODE] Example insight based on your prompt: ${preview}...`,
        model,
      });
    }

    const openai = new OpenAI({ apiKey });
    const completion = await openai.chat.completions.create({
      model,
      messages: [
        {
          role: "system",
          content: "You are an AI analyst. Return a short actionable insight (3-6 sentences).",
        },
        { role: "user", content: prompt },
      ],
    });

    const content = completion.choices[0]?.message?.content?.trim() ?? "";
    if (!content) {
      return NextResponse.json({ error: "No content returned from model" }, { status: 500 });
    }

    return NextResponse.json({ content, model });
  } catch (error) {
    console.error("Error generating insight", error);
    return NextResponse.json(
      { error: "Server error while generating insight" },
      { status: 500 },
    );
  }
}


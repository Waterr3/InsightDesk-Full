"use client";

import { FormEvent, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabaseClient";

type Template = {
  id: string;
  name: string;
  template_text: string;
  created_at: string;
};

export default function TemplatesPage() {
  const router = useRouter();

  const [templates, setTemplates] = useState<Template[]>([]);
  const [name, setName] = useState("");
  const [templateText, setTemplateText] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const init = async () => {
      try {
        setError(null);
        const { data, error: sessionError } = await supabase.auth.getSession();
        if (sessionError) {
          setError(sessionError.message);
          setLoading(false);
          return;
        }

        const session = data.session;
        if (!session) {
          router.push("/auth/login");
          return;
        }

        const { data: templateData, error: templateError } = await supabase
          .from("prompt_templates")
          .select("id, name, template_text, created_at")
          .eq("user_id", session.user.id)
          .order("created_at", { ascending: false });

        if (templateError) {
          console.error("Failed to load templates", templateError);
          setError(templateError.message);
        } else {
          setTemplates(templateData ?? []);
        }

        setLoading(false);
      } catch (err) {
        console.error("Error loading templates", err);
        setError("Failed to load templates.");
        setLoading(false);
      }
    };

    void init();
  }, [router]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!name.trim() || !templateText.trim()) {
      setError("Name and template text are required.");
      return;
    }

    setSaving(true);
    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) {
        setError(sessionError.message);
        setSaving(false);
        return;
      }
      const session = sessionData.session;
      if (!session) {
        router.push("/auth/login");
        return;
      }

      const { data, error: insertError } = await supabase
        .from("prompt_templates")
        .insert({
          user_id: session.user.id,
          name: name.trim(),
          template_text: templateText.trim(),
        })
        .select("id, name, template_text, created_at")
        .single();

      if (insertError || !data) {
        console.error("Failed to save template", insertError);
        setError(insertError?.message || "Failed to save template.");
        setSaving(false);
        return;
      }

      setTemplates((prev) => [data as Template, ...prev]);
      setName("");
      setTemplateText("");
    } catch (err) {
      console.error("Unexpected error saving template", err);
      setError("Failed to save template.");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    const { error: deleteError } = await supabase
      .from("prompt_templates")
      .delete()
      .eq("id", id);

    if (deleteError) {
      console.error("Failed to delete template", deleteError);
      setError(deleteError.message);
      return;
    }

    setTemplates((prev) => prev.filter((t) => t.id !== id));
  };

  const handleLogout = async () => {
    await supabase.auth.signOut();
    router.push("/auth/login");
  };

  if (loading) {
    return <div style={{ padding: "40px" }}>Loading...</div>;
  }

  return (
    <div style={{ padding: "40px", maxWidth: "800px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h1>Prompt templates</h1>
        <div style={{ display: "flex", gap: "12px" }}>
          <button type="button" onClick={() => router.push("/dashboard")}>
            Back to dashboard
          </button>
          <button type="button" onClick={handleLogout} disabled={saving}>
            Logout
          </button>
        </div>
      </div>

      <section style={{ marginTop: "24px" }}>
        <h2>Create template</h2>
        <form onSubmit={handleCreate} style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          <input
            type="text"
            placeholder="Template name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            style={{ padding: "8px" }}
          />
          <textarea
            rows={5}
            placeholder="Template text"
            value={templateText}
            onChange={(e) => setTemplateText(e.target.value)}
            style={{ padding: "8px" }}
          />
          <button type="submit" disabled={saving}>
            {saving ? "Saving..." : "Save template"}
          </button>
        </form>
      </section>

      <section style={{ marginTop: "24px" }}>
        <h2>Your templates</h2>
        {templates.length === 0 && <p>No templates yet.</p>}
        <ul style={{ listStyle: "none", padding: 0 }}>
          {templates.map((t) => (
            <li key={t.id} style={{ marginBottom: "12px", borderBottom: "1px solid #ddd", paddingBottom: "8px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <div>
                  <div style={{ fontWeight: "bold" }}>{t.name}</div>
                  <div style={{ opacity: 0.7, fontSize: "0.85rem" }}>{new Date(t.created_at).toLocaleString()}</div>
                </div>
                <button type="button" onClick={() => void handleDelete(t.id)}>
                  Delete
                </button>
              </div>
              <div style={{ marginTop: "6px", whiteSpace: "pre-wrap" }}>{t.template_text}</div>
            </li>
          ))}
        </ul>
      </section>

      {error && (
        <p style={{ color: "red", marginTop: "16px" }}>
          {error}
        </p>
      )}
    </div>
  );
}

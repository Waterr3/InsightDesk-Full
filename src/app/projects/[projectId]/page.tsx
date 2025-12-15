"use client";

import { FormEvent, useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { supabase } from "@/lib/supabaseClient";
import { getModelName } from "@/lib/modelName";

type Project = {
  id: string;
  name: string;
  created_at: string;
  share_enabled: boolean;
  share_token: string | null;
  client_id: string | null;
};

type Insight = {
  id: string;
  content: string;
  created_at: string;
  status: "open" | "pinned" | "resolved";
  tags: string[];
};

type Template = {
  id: string;
  name: string;
  template_text: string;
  created_at: string;
};

export default function ProjectPage() {
  const params = useParams();
  const router = useRouter();
  const projectId = params?.projectId as string | undefined;

  const [email, setEmail] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [project, setProject] = useState<Project | null>(null);
  const [insights, setInsights] = useState<Insight[]>([]);
  const [prompt, setPrompt] = useState("");

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<{
    insights: number;
    uploads: number;
    apiCalls: number;
    lastActivity: string | null;
  }>({ insights: 0, uploads: 0, apiCalls: 0, lastActivity: null });
  const [tagInputs, setTagInputs] = useState<Record<string, string>>({});
  const [statusFilter, setStatusFilter] = useState<"All" | "Open" | "Pinned" | "Resolved">("All");
  const [tagFilter, setTagFilter] = useState("");
  const [shareEnabled, setShareEnabled] = useState(false);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [shareLoading, setShareLoading] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [clientName, setClientName] = useState<string | null>(null);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [templateError, setTemplateError] = useState<string | null>(null);

  const setErrorMessage = (message: string | null) => setError(message);

  const filteredInsights = insights.filter((insight) => {
    const statusMatches =
      statusFilter === "All" ||
      (statusFilter === "Open" && insight.status === "open") ||
      (statusFilter === "Pinned" && insight.status === "pinned") ||
      (statusFilter === "Resolved" && insight.status === "resolved");

    const tagMatches =
      tagFilter.trim().length === 0 ||
      (insight.tags || []).some((tag) => tag.toLowerCase().includes(tagFilter.trim().toLowerCase()));

    return statusMatches && tagMatches;
  });

  async function logApiEvent(
    uid: string,
    pid: string,
    {
      endpoint,
      model,
      status,
      details,
    }: { endpoint: string; model: string; status: "success" | "error"; details?: string },
  ) {
    await supabase.from("api_logs").insert({
      user_id: uid,
      project_id: pid,
      endpoint,
      model,
      status,
      details,
    });
  }

  async function loadMetrics(pid: string, uid: string) {
    try {
      const [insightsRes, uploadsRes, apiLogsRes] = await Promise.all([
        supabase
          .from("insights")
          .select("id", { count: "exact", head: true })
          .eq("user_id", uid)
          .eq("project_id", pid),
        supabase
          .from("uploads")
          .select("id", { count: "exact", head: true })
          .eq("user_id", uid)
          .eq("project_id", pid),
        supabase
          .from("api_logs")
          .select("id", { count: "exact", head: true })
          .eq("user_id", uid)
          .eq("project_id", pid),
      ]);

      if (insightsRes.error || uploadsRes.error || apiLogsRes.error) {
        const message =
          insightsRes.error?.message ||
          uploadsRes.error?.message ||
          apiLogsRes.error?.message ||
          "Failed to load metrics.";
        setError(message);
        return;
      }

      const insightsTotal = insightsRes.count ?? 0;
      const uploadsTotal = uploadsRes.count ?? 0;
      const apiCallsTotal = apiLogsRes.count ?? 0;

      const [latestInsightRes, latestUploadRes, latestApiLogRes] = await Promise.all([
        supabase
          .from("insights")
          .select("created_at")
          .eq("user_id", uid)
          .eq("project_id", pid)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle(),
        supabase
          .from("uploads")
          .select("created_at")
          .eq("user_id", uid)
          .eq("project_id", pid)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle(),
        supabase
          .from("api_logs")
          .select("created_at")
          .eq("user_id", uid)
          .eq("project_id", pid)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle(),
      ]);

      if (latestInsightRes.error || latestUploadRes.error || latestApiLogRes.error) {
        const message =
          latestInsightRes.error?.message ||
          latestUploadRes.error?.message ||
          latestApiLogRes.error?.message ||
          "Failed to load metrics.";
        setError(message);
        return;
      }

      const timestamps = [
        latestInsightRes.data?.created_at,
        latestUploadRes.data?.created_at,
        latestApiLogRes.data?.created_at,
      ].filter(Boolean) as string[];

      const lastActivity =
        timestamps.length > 0
          ? new Date(
              timestamps.reduce((latest, curr) => (new Date(curr) > new Date(latest) ? curr : latest), timestamps[0]),
            ).toISOString()
          : null;

      setMetrics({
        insights: insightsTotal,
        uploads: uploadsTotal,
        apiCalls: apiCallsTotal,
        lastActivity,
      });
    } catch (err) {
      console.error("Error loading metrics", err);
      setError("Failed to load metrics.");
    }
  }

  useEffect(() => {
    const init = async () => {
      if (!projectId) {
        setErrorMessage("Missing project id.");
        setLoading(false);
        return;
      }

      try {
        setErrorMessage(null);
        const { data, error: sessionError } = await supabase.auth.getSession();

        if (sessionError) {
          setErrorMessage(sessionError.message);
          setLoading(false);
          return;
        }

        const session = data.session;
        if (!session) {
          router.push("/auth/login");
          return;
        }

        const { id, email } = session.user;
        setUserId(id);
        setEmail(email ?? null);

        const { data: projectData, error: projectError } = await supabase
          .from("projects")
          .select("id, name, created_at, share_enabled, share_token, client_id")
          .eq("id", projectId)
          .eq("user_id", id)
          .maybeSingle();

        if (projectError) {
          setErrorMessage(projectError.message);
          setLoading(false);
          return;
        }

        if (!projectData) {
          setProject(null);
          setLoading(false);
          return;
        }

        setProject({
          id: projectData.id,
          name: projectData.name,
          created_at: projectData.created_at,
          share_enabled: Boolean(projectData.share_enabled),
          share_token: projectData.share_token ?? null,
          client_id: projectData.client_id ?? null,
        });
        if (projectData.client_id) {
          const { data: clientData, error: clientError } = await supabase
            .from("clients")
            .select("name")
            .eq("id", projectData.client_id)
            .maybeSingle();
          if (clientError) {
            console.error("Failed to load client", clientError);
          } else {
            setClientName(clientData?.name ?? null);
          }
        } else {
          setClientName(null);
        }
        const enabled = Boolean(projectData.share_enabled);
        setShareEnabled(enabled);
        if (enabled && projectData.share_token && typeof window !== "undefined") {
          setShareUrl(`${window.location.origin}/share/${projectData.share_token}`);
        }

        const { data: templateData, error: templateError } = await supabase
          .from("prompt_templates")
          .select("id, name, template_text, created_at")
          .eq("user_id", id)
          .order("created_at", { ascending: false });

        if (templateError) {
          console.error(templateError);
        } else {
          setTemplates(templateData ?? []);
        }

        const { data: insightsData, error: insightsError } = await supabase
          .from("insights")
          .select("id, content, created_at, status, tags")
          .eq("user_id", id)
          .eq("project_id", projectId)
          .order("created_at", { ascending: false });

        if (insightsError) {
          setErrorMessage(insightsError.message);
          setInsights(() => []);
        } else {
          setInsights(() => insightsData ?? []);
        }

        await loadMetrics(projectId, id);
        setLoading(false);
      } catch (err) {
        console.error("Error loading project page", err);
        setErrorMessage("Failed to load project.");
        setLoading(false);
      }
    };

    void init();
  }, [projectId, router]);

  const handleGenerateInsight = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setTemplateError(null);

    if (!userId || !projectId) {
      setErrorMessage("Project or user not found.");
      return;
    }
    if (!prompt.trim()) {
      setErrorMessage("Prompt is required.");
      return;
    }

    setSaving(true);
    try {
      const response = await fetch("/api/insights/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: prompt.trim() }),
      });

      const json = await response.json();
      const model = getModelName(json?.model ? json.model !== "DEV-MODE" : false);
      if (!response.ok) {
        const message = json?.error || "Failed to generate insight.";
        await logApiEvent(userId, projectId, {
          endpoint: "/api/insights/generate",
          model,
          status: "error",
          details: message,
        });
        setErrorMessage(message);
        return;
      }

      const content: string | undefined = json?.content;
      if (!content) {
        const message = "No content returned from generator.";
        await logApiEvent(userId, projectId, {
          endpoint: "/api/insights/generate",
          model,
          status: "error",
          details: message,
        });
        setErrorMessage(message);
        return;
      }

      const { data, error: insertError } = await supabase
        .from("insights")
        .insert({
          project_id: projectId,
          user_id: userId,
          content,
        })
        .select("id, content, created_at, status, tags")
        .single();

      if (insertError || !data) {
        console.error("Failed to insert insight", insertError);
        await logApiEvent(userId, projectId, {
          endpoint: "/api/insights/generate",
          model,
          status: "error",
          details: insertError?.message || "Failed to save insight.",
        });
        setErrorMessage("Failed to save insight.");
        return;
      }

      const { error: uploadError } = await supabase.from("uploads").insert({
        user_id: userId,
        project_id: projectId,
        raw_input: prompt.trim(),
      });
      if (uploadError) {
        console.error("Failed to insert upload", uploadError);
        await logApiEvent(userId, projectId, {
          endpoint: "/api/insights/generate",
          model,
          status: "error",
          details: uploadError.message,
        });
        setErrorMessage("Failed to record upload.");
        return;
      }

      await logApiEvent(userId, projectId, {
        endpoint: "/api/insights/generate",
        model,
        status: "success",
      });

      setInsights((prev) => [data as Insight, ...prev]);
      setPrompt("");
      await loadMetrics(projectId, userId);
    } catch (err) {
      console.error("Error generating insight", err);
      const message = "Failed to generate insight.";
      if (userId && projectId) {
        await logApiEvent(userId, projectId, {
          endpoint: "/api/insights/generate",
          model: getModelName(false),
          status: "error",
          details: err instanceof Error ? err.message : message,
        });
      }
      setErrorMessage(message);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveTemplate = async () => {
    if (!prompt.trim()) {
      setTemplateError("Prompt is required to save as template.");
      return;
    }
    setTemplateError(null);
    const name = window.prompt("Template name?");
    if (!name) return;

    try {
      const {
        data: { session },
        error: sessionError,
      } = await supabase.auth.getSession();
      if (sessionError) {
        console.error("Session error while saving template", sessionError);
        setTemplateError("Failed to save template.");
        return;
      }
      if (!session) return;

      const { data, error } = await supabase
        .from("prompt_templates")
        .insert({
          user_id: session.user.id,
          name,
          template_text: prompt,
        })
        .select("id, name, template_text, created_at")
        .single();

      if (error || !data) {
        console.error("Failed to save template", error);
        setTemplateError("Failed to save template.");
        return;
      }

      setTemplates((prev) => [data as Template, ...prev]);
    } catch (err) {
      console.error("Unexpected error saving template", err);
      setTemplateError("Failed to save template.");
    }
  };

  const handleToggleShare = async () => {
    if (!project || !userId) return;
    setShareError(null);
    setShareLoading(true);
    try {
      let newToken = project.share_token;
      if (!project.share_enabled && !newToken) {
        newToken = crypto.randomUUID();
      }

      const { data, error } = await supabase
        .from("projects")
        .update({
          share_enabled: !project.share_enabled,
          share_token: newToken,
        })
        .eq("id", project.id)
        .eq("user_id", userId)
        .select("share_enabled, share_token")
        .single();

      if (error || !data) {
        console.error("Supabase share update error", error);
        throw error || new Error("No data returned");
      }

      const updated: Project = {
        ...project,
        share_enabled: Boolean(data.share_enabled),
        share_token: data.share_token ?? null,
      };

      setProject(updated);
      setShareEnabled(updated.share_enabled);

      if (updated.share_enabled && updated.share_token) {
        const origin = window.location.origin;
        setShareUrl(`${origin}/share/${updated.share_token}`);
      } else {
        setShareUrl(null);
      }
    } catch (err) {
      console.error("Failed to toggle sharing", err);
      const message = err instanceof Error && err.message ? err.message : "Failed to update sharing.";
      setShareError(message);
    } finally {
      setShareLoading(false);
    }
  };

  const handleStatusChange = async (insightId: string, newStatus: Insight["status"]) => {
    if (!userId) return;
    try {
      const { error: updateError } = await supabase
        .from("insights")
        .update({ status: newStatus })
        .eq("id", insightId)
        .eq("user_id", userId);
      if (updateError) {
        throw new Error(updateError.message);
      }
      setInsights((prev) =>
        prev.map((ins) => (ins.id === insightId ? { ...ins, status: newStatus } : ins)),
      );
    } catch (err) {
      console.error("Error updating status", err);
      setErrorMessage("Failed to update status.");
    }
  };

  const handleAddTag = async (insightId: string) => {
    if (!userId) return;
    const raw = tagInputs[insightId] ?? "";
    const newTag = raw.trim();
    if (!newTag) return;

    const insight = insights.find((i) => i.id === insightId);
    if (!insight) return;
    const currentTags = insight.tags || [];
    if (currentTags.includes(newTag)) {
      setTagInputs((prev) => ({ ...prev, [insightId]: "" }));
      return;
    }
    const updatedTags = [...currentTags, newTag];

    try {
      const { error: updateError } = await supabase
        .from("insights")
        .update({ tags: updatedTags })
        .eq("id", insightId)
        .eq("user_id", userId);
      if (updateError) {
        throw new Error(updateError.message);
      }

      setInsights((prev) =>
        prev.map((ins) => (ins.id === insightId ? { ...ins, tags: updatedTags } : ins)),
      );
      setTagInputs((prev) => ({ ...prev, [insightId]: "" }));
    } catch (err) {
      console.error("Error adding tag", err);
      setErrorMessage("Failed to add tag.");
    }
  };

  const handleRemoveTag = async (insightId: string, tag: string) => {
    if (!userId) return;
    const insight = insights.find((i) => i.id === insightId);
    if (!insight) return;
    const updatedTags = (insight.tags || []).filter((t) => t !== tag);

    try {
      const { error: updateError } = await supabase
        .from("insights")
        .update({ tags: updatedTags })
        .eq("id", insightId)
        .eq("user_id", userId);
      if (updateError) {
        throw new Error(updateError.message);
      }

      setInsights((prev) =>
        prev.map((ins) => (ins.id === insightId ? { ...ins, tags: updatedTags } : ins)),
      );
    } catch (err) {
      console.error("Error removing tag", err);
      setErrorMessage("Failed to remove tag.");
    }
  };

  const handleLogout = async () => {
    try {
      await supabase.auth.signOut();
    } catch (err) {
      console.error("Error during logout", err);
      setErrorMessage("Failed to logout.");
    } finally {
      router.push("/auth/login");
    }
  };

  if (loading) {
    return <div className="app-shell">Loading...</div>;
  }

  if (!project) {
    return (
      <div className="app-shell">
        <h1 className="app-title">Project not found</h1>
        <p className="app-subtitle">
          <Link href="/dashboard">Back to dashboard</Link>
        </p>
        {error && <p className="text-danger">{error}</p>}
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="app-header">
        <div>
          <h1 className="app-title">{project.name}</h1>
          <p className="app-subtitle">Created: {new Date(project.created_at).toLocaleString()}</p>
          {clientName && <p className="app-subtitle">Client: {clientName}</p>}
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button className="btn btn-ghost" onClick={() => router.push("/dashboard")}>
            Back to dashboard
          </button>
          <button className="btn btn-ghost" onClick={handleLogout} disabled={saving}>
            Logout
          </button>
        </div>
      </header>

      <section className="card" style={{ marginBottom: "16px" }}>
        <h2 className="app-title" style={{ fontSize: "18px" }}>Generate insight</h2>
        <form onSubmit={handleGenerateInsight} style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          <label className="field-label" htmlFor="prompt">Prompt</label>
          <textarea
            id="prompt"
            className="textarea"
            rows={4}
            placeholder="Describe what you want to learn..."
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
          <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
            <button className="btn btn-primary" type="submit" disabled={saving}>
              {saving ? "Generating..." : "Generate insight"}
            </button>
            <button className="btn btn-ghost" type="button" onClick={handleSaveTemplate} disabled={saving}>
              Save as template
            </button>
          </div>
        </form>
        {templateError && <div className="text-danger" style={{ marginTop: "6px" }}>{templateError}</div>}
      </section>

      <section className="card card-muted" style={{ marginBottom: "16px" }}>
        <h3 className="app-title" style={{ fontSize: "16px" }}>Project metrics</h3>
        <p className="app-subtitle">
          Insights: {metrics.insights} | Uploads: {metrics.uploads} | API calls: {metrics.apiCalls} | Last activity:{" "}
          {metrics.lastActivity ? new Date(metrics.lastActivity).toLocaleString() : "None yet"}
        </p>
      </section>

      <section className="card" style={{ marginBottom: "16px" }}>
        <h3 className="app-title" style={{ fontSize: "16px" }}>Prompt templates</h3>
        {templates.length === 0 && <p className="app-subtitle">No templates yet. Create some on /templates.</p>}
        <ul style={{ listStyle: "none", padding: 0, marginTop: "8px" }}>
          {templates.map((t) => (
            <li key={t.id} style={{ marginBottom: "6px", display: "flex", alignItems: "center", gap: "8px" }}>
              <button className="btn btn-ghost" type="button" onClick={() => setPrompt(t.template_text)} style={{ padding: "4px 10px" }}>
                Insert
              </button>
              <strong>{t.name}</strong>
              <span className="app-subtitle">
                ({new Date(t.created_at).toLocaleString()})
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="card" style={{ marginBottom: "16px" }}>
        <h3 className="app-title" style={{ fontSize: "16px" }}>Share with client</h3>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <button className="btn btn-ghost" onClick={handleToggleShare} disabled={shareLoading || !project}>
            {shareEnabled ? "Disable sharing" : "Enable sharing"}
          </button>
          {shareLoading && <span className="app-subtitle">Saving...</span>}
        </div>

        {shareEnabled && shareUrl && (
          <div style={{ marginTop: "8px", display: "flex", flexDirection: "column", gap: "6px" }}>
            <code className="card-muted" style={{ padding: "8px", borderRadius: "8px", display: "block", border: "1px solid var(--border-subtle)" }}>
              {shareUrl}
            </code>
            <button className="btn btn-primary" type="button" onClick={() => navigator.clipboard.writeText(shareUrl)}>
              Copy link
            </button>
          </div>
        )}

        {shareError && <p className="text-danger" style={{ marginTop: "8px" }}>{shareError}</p>}
      </section>

      <section className="card">
        <h2 className="app-title" style={{ fontSize: "18px" }}>Insights</h2>
        <div style={{ display: "flex", gap: "12px", alignItems: "center", margin: "8px 0", flexWrap: "wrap" }}>
          <label className="field-label" style={{ marginBottom: 0 }}>
            Status:
            <select
              className="select"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as "All" | "Open" | "Pinned" | "Resolved")}
            >
              <option value="All">All</option>
              <option value="Open">Open</option>
              <option value="Pinned">Pinned</option>
              <option value="Resolved">Resolved</option>
            </select>
          </label>
          <label className="field-label" style={{ marginBottom: 0 }}>
            Tag filter:
            <input
              className="input"
              type="text"
              value={tagFilter}
              onChange={(e) => setTagFilter(e.target.value)}
              placeholder="Tag contains..."
            />
          </label>
        </div>
        <div className="app-subtitle" style={{ marginBottom: "8px" }}>
          Showing {filteredInsights.length} of {insights.length} insights
        </div>
        {insights.length === 0 && <p className="app-subtitle">No insights yet.</p>}
        <ul style={{ listStyle: "none", padding: 0 }}>
          {filteredInsights.map((insight) => {
            const badgeClass =
              insight.status === "resolved" ? "badge badge-resolved" : insight.status === "open" ? "badge badge-open" : "badge";
            return (
              <li
                key={insight.id}
                className="card-muted"
                style={{ padding: "10px", borderRadius: "10px", marginBottom: "10px", border: "1px solid var(--border-subtle)" }}
              >
                <div style={{ display: "flex", gap: "8px", alignItems: "center", fontSize: "0.9rem", flexWrap: "wrap" }}>
                  <span style={{ opacity: 0.7 }}>{new Date(insight.created_at).toLocaleString()}</span>
                  <span className={badgeClass}>{insight.status}</span>
                  <span>{insight.content}</span>
                </div>
                <div style={{ marginTop: "6px", display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
                  {insight.status === "open" && (
                    <>
                      <button className="btn btn-ghost" type="button" style={{ fontSize: "0.8rem" }} onClick={() => handleStatusChange(insight.id, "pinned")}>
                        Pin
                      </button>
                      <button className="btn btn-ghost" type="button" style={{ fontSize: "0.8rem" }} onClick={() => handleStatusChange(insight.id, "resolved")}>
                        Resolve
                      </button>
                    </>
                  )}
                  {insight.status === "pinned" && (
                    <>
                      <button className="btn btn-ghost" type="button" style={{ fontSize: "0.8rem" }} onClick={() => handleStatusChange(insight.id, "open")}>
                        Reopen
                      </button>
                      <button className="btn btn-ghost" type="button" style={{ fontSize: "0.8rem" }} onClick={() => handleStatusChange(insight.id, "resolved")}>
                        Resolve
                      </button>
                    </>
                  )}
                  {insight.status === "resolved" && (
                    <button className="btn btn-ghost" type="button" style={{ fontSize: "0.8rem" }} onClick={() => handleStatusChange(insight.id, "open")}>
                      Reopen
                    </button>
                  )}
                </div>
                <div style={{ fontSize: "0.85rem", opacity: 0.85, marginTop: "6px", display: "flex", gap: "6px", flexWrap: "wrap" }}>
                  {insight.tags && insight.tags.length > 0 ? (
                    insight.tags.map((tag) => (
                      <span
                        key={tag}
                        className="badge"
                        style={{ display: "inline-flex", alignItems: "center", gap: "4px", background: "var(--bg-elevated)" }}
                      >
                        {tag}
                        <button
                          type="button"
                          onClick={() => handleRemoveTag(insight.id, tag)}
                          className="btn btn-ghost"
                          style={{ padding: "2px 6px", fontSize: "0.75rem" }}
                        >
                          ×
                        </button>
                      </span>
                    ))
                  ) : (
                    <span style={{ opacity: 0.6 }}>No tags</span>
                  )}
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleAddTag(insight.id);
                  }}
                  style={{ marginTop: "6px", display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" }}
                >
                  <input
                    className="input"
                    type="text"
                    placeholder="Add tag"
                    value={tagInputs[insight.id] ?? ""}
                    onChange={(e) =>
                      setTagInputs((prev) => ({
                        ...prev,
                        [insight.id]: e.target.value,
                      }))
                    }
                    style={{ fontSize: "0.9rem" }}
                  />
                  <button className="btn btn-ghost" type="submit" style={{ fontSize: "0.85rem" }}>
                    Add tag
                  </button>
                </form>
              </li>
            );
          })}
        </ul>
      </section>

      {error && (
        <p className="text-danger" style={{ marginTop: "16px" }}>
          {error}
        </p>
      )}
    </div>
  );
}



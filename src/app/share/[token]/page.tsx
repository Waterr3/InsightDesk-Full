"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { supabase } from "@/lib/supabaseClient";

type Project = {
  id: string;
  name: string;
  created_at: string;
  client_id: string | null;
  clients?: { name: string }[] | null;
};

type Insight = {
  id: string;
  content: string;
  status: string | null;
  tags: string | string[] | null;
  created_at: string;
};

function normalizeTags(tags: Insight["tags"]): string {
  if (!tags) return "";
  if (Array.isArray(tags)) return tags.join(", ");
  return tags;
}

function getClientName(clients: Project["clients"]) {
  return clients?.[0]?.name;
}

export default function SharePage() {
  const params = useParams<{ token: string }>();
  const token = Array.isArray(params.token) ? params.token[0] : params.token;

  const [project, setProject] = useState<Project | null>(null);
  const [insights, setInsights] = useState<Insight[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<"all" | "open" | "resolved">("all");
  const [textFilter, setTextFilter] = useState("");

  useEffect(() => {
    if (!token) return; // nothing to load yet

    const load = async () => {
      setLoading(true);
      setError(null);

      try {
        const { data: projectData, error: projectError } = await supabase
          .from("projects")
          .select("id, name, created_at, client_id, clients(name)")
          .eq("share_token", token)
          .eq("share_enabled", true)
          .single();

        if (projectError || !projectData) {
          console.error(projectError);
          setError("This link is invalid or sharing has been disabled.");
          setProject(null);
          setInsights([]);
          return;
        }

        setProject(projectData as Project);

        const { data: insightsData, error: insightsError } = await supabase
          .from("insights")
          .select("id, content, status, tags, created_at")
          .eq("project_id", projectData.id)
          .order("created_at", { ascending: false });

        if (insightsError) {
          console.error(insightsError);
          setError("Failed to load insights.");
          setInsights([]);
          return;
        }

        setInsights((insightsData || []) as Insight[]);
      } catch (err) {
        console.error(err);
        setError("Unexpected error while loading project.");
        setProject(null);
        setInsights([]);
      } finally {
        setLoading(false);
      }
    };

    void load();
  }, [token]);

  const totalInsights = insights.length;
  const lastActivity = insights[0]?.created_at ?? null;

  const filteredInsights = insights.filter((insight) => {
    const status = (insight.status || "").toLowerCase();
    if (statusFilter !== "all" && status !== statusFilter) return false;

    const q = textFilter.toLowerCase().trim();
    if (!q) return true;

    const tagsText = normalizeTags(insight.tags).toLowerCase();
    const contentText = (insight.content || "").toLowerCase();

    return contentText.includes(q) || tagsText.includes(q);
  });

  return (
    <div className="app-shell">
      {loading && <p>Loading...</p>}

      {!loading && error && (
        <p className="text-danger" style={{ textAlign: "center" }}>
          {error}
        </p>
      )}

      {!loading && !error && project && (
        <>
          <header className="app-header">
            <div>
              <h1 className="app-title">{project.name}</h1>
              <p className="app-subtitle">
                Created: {new Date(project.created_at).toLocaleString()}
                {lastActivity && <> · Last activity: {new Date(lastActivity).toLocaleString()}</>}
              </p>
              {project.clients && project.clients[0]?.name && (
                <p className="app-subtitle">Client: {project.clients[0].name}</p>
              )}
            </div>
          </header>

          <section className="card card-muted" style={{ marginBottom: 16 }}>
            <h3 className="app-title" style={{ fontSize: "16px" }}>Project metrics</h3>
            <p className="app-subtitle">Insights: {totalInsights}</p>
          </section>

          <section className="card" style={{ marginTop: 16 }}>
            <h3 className="app-title" style={{ fontSize: "16px" }}>Filters</h3>
            <div style={{ display: "flex", gap: "12px", flexWrap: "wrap", marginTop: "8px" }}>
              <label className="field-label">
                Status
                <select
                  className="select"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as "all" | "open" | "resolved")}
                >
                  <option value="all">All</option>
                  <option value="open">Open</option>
                  <option value="resolved">Resolved</option>
                </select>
              </label>
              <label className="field-label" style={{ flex: 1 }}>
                Search
                <input
                  className="input"
                  type="text"
                  placeholder="Search in insights..."
                  value={textFilter}
                  onChange={(e) => setTextFilter(e.target.value)}
                />
              </label>
            </div>
          </section>

          <section style={{ marginTop: 16 }}>
            {filteredInsights.length === 0 && (
              <p className="app-subtitle">No insights match the current filters.</p>
            )}
            {filteredInsights.map((insight) => {
              const status = insight.status || "unknown";
              const badgeClass =
                status === "resolved" ? "badge badge-resolved" : status === "open" ? "badge badge-open" : "badge";
              const normalizedTags = normalizeTags(insight.tags);
              return (
                <article className="card" key={insight.id} style={{ marginBottom: 12 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6 }}>
                    <span className={badgeClass}>{status}</span>
                    <span style={{ fontSize: "0.8rem", opacity: 0.8 }}>
                      {new Date(insight.created_at).toLocaleString()}
                    </span>
                  </div>
                  {normalizedTags && (
                    <p style={{ fontSize: "0.85rem", opacity: 0.8 }}>Tags: {normalizedTags}</p>
                  )}
                  <p style={{ whiteSpace: "pre-wrap", marginTop: 6 }}>{insight.content}</p>
                </article>
              );
            })}
          </section>
        </>
      )}
    </div>
  );
}

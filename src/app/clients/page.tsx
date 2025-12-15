"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { PostgrestError } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabaseClient";

type Client = {
  id: string;
  name: string;
  created_at: string;
  company?: string | null;
  email?: string | null;
  notes?: string | null;
};

type ProjectLinkRow = {
  id: string;
  client_id: string | null;
};

type ReviewRow = {
  project_id: string | null;
  rating: number | null;
};

type ClientSummaryState = {
  status: "idle" | "loading" | "ready" | "error";
  summary?: string;
  model?: string;
  totalReviews?: number;
  error?: string;
};

type ReviewMetrics = {
  total: number;
  avg: number;
  distribution: { rating: 1 | 2 | 3 | 4 | 5; count: number }[];
};

const OPTIONAL_CLIENT_COLUMNS = ["company", "email", "notes"] as const;

function isMissingOptionalClientColumnError(message: string | undefined) {
  if (!message) return false;
  return OPTIONAL_CLIENT_COLUMNS.some((col) => message.includes(`Could not find the '${col}' column of 'clients'`));
}

function isMissingReviewsSchemaError(error: PostgrestError | null) {
  if (!error) return false;
  const message = error.message ?? "";
  const code = error.code ?? "";

  if (code === "42P01" || code === "PGRST205" || code === "42703") return true;
  if (message.includes("Could not find the 'reviews' table")) return true;
  if (message.includes("Could not find the 'rating' column of 'reviews'")) return true;
  if (message.includes("Could not find the 'project_id' column of 'reviews'")) return true;
  if (message.includes("Could not find the 'user_id' column of 'reviews'")) return true;
  return false;
}

function isMissingProjectsClientLinkSchemaError(error: PostgrestError | null) {
  if (!error) return false;
  const message = error.message ?? "";
  const code = error.code ?? "";

  if (code === "PGRST205" || code === "42703") return true;
  if (message.includes("Could not find the 'client_id' column of 'projects'")) return true;
  return false;
}

function computeReviewMetrics(ratings: Array<1 | 2 | 3 | 4 | 5>): ReviewMetrics {
  const total = ratings.length;
  const sum = ratings.reduce((acc, value) => acc + value, 0);
  const avg = total > 0 ? sum / total : 0;

  const distribution = ([1, 2, 3, 4, 5] as const).map((rating) => ({
    rating,
    count: ratings.filter((r) => r === rating).length,
  }));

  return { total, avg, distribution };
}

export default function ClientsPage() {
  const router = useRouter();

  const [userId, setUserId] = useState<string | null>(null);
  const [clients, setClients] = useState<Client[]>([]);
  const [name, setName] = useState("");
  const [company, setCompany] = useState("");
  const [email, setEmail] = useState("");
  const [notes, setNotes] = useState("");

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [supportsClientDetails, setSupportsClientDetails] = useState(true);
  const [schemaWarning, setSchemaWarning] = useState<string | null>(null);
  const [clientSummaries, setClientSummaries] = useState<Record<string, ClientSummaryState>>({});

  const [clientProjectCounts, setClientProjectCounts] = useState<Record<string, number>>({});
  const [clientReviewMetrics, setClientReviewMetrics] = useState<Record<string, ReviewMetrics>>({});
  const [reviewAnalyticsLoading, setReviewAnalyticsLoading] = useState(false);
  const [reviewAnalyticsWarning, setReviewAnalyticsWarning] = useState<string | null>(null);
  const [reviewAnalyticsError, setReviewAnalyticsError] = useState<string | null>(null);

  const loadClientReviewAnalytics = useCallback(async (uid: string, currentClients: Client[]) => {
    if (currentClients.length === 0) {
      setClientProjectCounts({});
      setClientReviewMetrics({});
      setReviewAnalyticsWarning(null);
      setReviewAnalyticsError(null);
      return;
    }

    setReviewAnalyticsLoading(true);
    setReviewAnalyticsWarning(null);
    setReviewAnalyticsError(null);

    try {
      const { data: projectsData, error: projectsError } = await supabase
        .from("projects")
        .select("id, client_id")
        .eq("user_id", uid);

      if (projectsError) {
        if (isMissingProjectsClientLinkSchemaError(projectsError)) {
          setReviewAnalyticsWarning(
            "Your Supabase `projects` table is missing the `client_id` column. Client review analytics are disabled until you add it.",
          );
          setClientProjectCounts({});
          setClientReviewMetrics({});
          return;
        }

        setReviewAnalyticsError(projectsError.message);
        setClientProjectCounts({});
        setClientReviewMetrics({});
        return;
      }

      const clientIds = currentClients.map((c) => c.id);
      const clientIdSet = new Set(clientIds);

      const projectToClient: Record<string, string> = {};
      const projectCounts: Record<string, number> = {};
      const ratingsByClient: Record<string, Array<1 | 2 | 3 | 4 | 5>> = {};

      for (const id of clientIds) {
        projectCounts[id] = 0;
        ratingsByClient[id] = [];
      }

      const projects = (projectsData ?? []) as ProjectLinkRow[];
      for (const project of projects) {
        const linkedClientId = project.client_id;
        if (!linkedClientId || !clientIdSet.has(linkedClientId)) continue;
        projectToClient[project.id] = linkedClientId;
        projectCounts[linkedClientId] = (projectCounts[linkedClientId] ?? 0) + 1;
      }

      setClientProjectCounts(projectCounts);

      const projectIds = Object.keys(projectToClient);
      if (projectIds.length === 0) {
        const metrics: Record<string, ReviewMetrics> = {};
        for (const id of clientIds) {
          metrics[id] = computeReviewMetrics([]);
        }
        setClientReviewMetrics(metrics);
        return;
      }

      const { data: reviewsData, error: reviewsError } = await supabase
        .from("reviews")
        .select("project_id, rating")
        .eq("user_id", uid)
        .in("project_id", projectIds);

      if (reviewsError) {
        if (isMissingReviewsSchemaError(reviewsError)) {
          setReviewAnalyticsWarning(
            "Your Supabase database is missing the `reviews` table (or required columns). Create it to enable analytics (open any project → Reviews page for setup SQL).",
          );
          setClientReviewMetrics({});
          return;
        }

        setReviewAnalyticsError(reviewsError.message);
        setClientReviewMetrics({});
        return;
      }

      const reviews = (reviewsData ?? []) as ReviewRow[];
      for (const row of reviews) {
        const projectId = row.project_id ?? "";
        const linkedClientId = projectToClient[projectId];
        if (!linkedClientId) continue;

        const rating = typeof row.rating === "number" ? row.rating : Number(row.rating);
        if (!Number.isFinite(rating) || rating < 1 || rating > 5) continue;
        ratingsByClient[linkedClientId]?.push(rating as 1 | 2 | 3 | 4 | 5);
      }

      const metrics: Record<string, ReviewMetrics> = {};
      for (const id of clientIds) {
        metrics[id] = computeReviewMetrics(ratingsByClient[id] ?? []);
      }
      setClientReviewMetrics(metrics);
    } catch (err) {
      console.error("Error loading client review analytics", err);
      setReviewAnalyticsError("Failed to load client review analytics.");
      setClientProjectCounts({});
      setClientReviewMetrics({});
    } finally {
      setReviewAnalyticsLoading(false);
    }
  }, []);

  useEffect(() => {
    const init = async () => {
      setLoading(true);
      setError(null);
      setSchemaWarning(null);

      try {
        const { data, error: sessionError } = await supabase.auth.getSession();
        if (sessionError) {
          setError(sessionError.message);
          return;
        }

        const session = data.session;
        if (!session) {
          router.push("/auth/login");
          return;
        }

        setUserId(session.user.id);

        const extendedSelect = "id, name, company, email, notes, created_at";
        const basicSelect = "id, name, created_at";

        const extendedRes = await supabase
          .from("clients")
          .select(extendedSelect)
          .eq("user_id", session.user.id)
          .order("created_at", { ascending: false });

        if (extendedRes.error && isMissingOptionalClientColumnError(extendedRes.error.message)) {
          setSupportsClientDetails(false);
          setSchemaWarning(
            "Your Supabase `clients` table is missing optional columns (company, email, notes). The app will run without them until you add the columns.",
          );

          const basicRes = await supabase
            .from("clients")
            .select(basicSelect)
            .eq("user_id", session.user.id)
            .order("created_at", { ascending: false });

          if (basicRes.error) {
            console.error("Failed to load clients (fallback)", basicRes.error);
            setError(basicRes.error.message);
            setClients([]);
            return;
          }

          setClients((basicRes.data ?? []) as Client[]);
          return;
        }

        if (extendedRes.error) {
          console.error("Failed to load clients", extendedRes.error);
          setError(extendedRes.error.message);
          setClients([]);
          return;
        }

        setSupportsClientDetails(true);
        setClients((extendedRes.data ?? []) as Client[]);
      } catch (err) {
        console.error("Error loading clients", err);
        setError("Failed to load clients.");
        setClients([]);
      } finally {
        setLoading(false);
      }
    };

    void init();
  }, [router]);

  useEffect(() => {
    if (!userId) return;
    void loadClientReviewAnalytics(userId, clients);
  }, [clients, loadClientReviewAnalytics, userId]);

  const handleGenerateReviewsSummary = async (clientId: string) => {
    setClientSummaries((prev) => ({
      ...prev,
      [clientId]: { status: "loading" },
    }));

    try {
      const res = await fetch(`/api/clients/${clientId}/reviews-summary`, { method: "POST" });
      const json = (await res.json().catch(() => ({}))) as {
        summary?: string;
        model?: string;
        totalReviews?: number;
        error?: string;
      };

      if (!res.ok) {
        setClientSummaries((prev) => ({
          ...prev,
          [clientId]: { status: "error", error: json.error || "Failed to generate summary." },
        }));
        return;
      }

      setClientSummaries((prev) => ({
        ...prev,
        [clientId]: {
          status: "ready",
          summary: json.summary || "",
          model: json.model,
          totalReviews: json.totalReviews,
        },
      }));
    } catch (err) {
      console.error("Failed to generate reviews summary", err);
      setClientSummaries((prev) => ({
        ...prev,
        [clientId]: { status: "error", error: "Failed to generate summary." },
      }));
    }
  };

  const handleCreateClient = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!name.trim()) {
      setError("Name is required.");
      return;
    }

    setSaving(true);
    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) {
        setError(sessionError.message);
        return;
      }

      const session = sessionData.session;
      if (!session) {
        router.push("/auth/login");
        return;
      }

      const baseInsert = { name: name.trim(), user_id: session.user.id };
      const extendedInsert = {
        ...baseInsert,
        company: company.trim() || null,
        email: email.trim() || null,
        notes: notes.trim() || null,
      };

      const extendedSelect = "id, name, company, email, notes, created_at";
      const basicSelect = "id, name, created_at";

      const primaryInsert = supportsClientDetails ? extendedInsert : baseInsert;
      const primarySelect = supportsClientDetails ? extendedSelect : basicSelect;

      const primaryRes = await supabase
        .from("clients")
        .insert(primaryInsert)
        .select(primarySelect)
        .single();

      let created: unknown = primaryRes.data;
      let createError = primaryRes.error;

      if (supportsClientDetails && primaryRes.error && isMissingOptionalClientColumnError(primaryRes.error.message)) {
        setSupportsClientDetails(false);
        setSchemaWarning(
          "Your Supabase `clients` table is missing optional columns (company, email, notes). The client was saved without those fields.",
        );

        const fallbackRes = await supabase
          .from("clients")
          .insert(baseInsert)
          .select(basicSelect)
          .single();

        created = fallbackRes.data;
        createError = fallbackRes.error;
      }

      if (createError || !created) {
        console.error("Failed to create client", createError);
        setError(createError?.message || "Failed to create client.");
        return;
      }

      setClients((prev) => [created as Client, ...prev]);
      setName("");
      setCompany("");
      setEmail("");
      setNotes("");
    } catch (err) {
      console.error("Unexpected error creating client", err);
      setError("Failed to create client.");
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteClient = async (id: string) => {
    setError(null);
    const { error: deleteError } = await supabase.from("clients").delete().eq("id", id);

    if (deleteError) {
      console.error("Failed to delete client", deleteError);
      setError(deleteError.message);
      return;
    }

    setClients((prev) => prev.filter((c) => c.id !== id));
  };

  const handleLogout = async () => {
    await supabase.auth.signOut();
    router.push("/auth/login");
  };

  if (loading) {
    return <div className="app-shell">Loading...</div>;
  }

  return (
    <div className="app-shell">
      <header className="app-header">
        <div>
          <h1 className="app-title">Clients</h1>
          <p className="app-subtitle">Manage your client list.</p>
        </div>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
          <Link className="btn btn-ghost" href="/dashboard">
            Back to dashboard
          </Link>
          <button className="btn btn-ghost" onClick={handleLogout} disabled={saving}>
            Logout
          </button>
        </div>
      </header>

      {!supportsClientDetails && schemaWarning && (
        <section className="card" style={{ marginBottom: 20 }}>
          <p className="app-subtitle">{schemaWarning}</p>
          <pre
            style={{
              marginTop: 10,
              padding: 10,
              borderRadius: 8,
              background: "rgba(255,255,255,0.03)",
              border: "1px solid var(--border-subtle)",
              overflowX: "auto",
              whiteSpace: "pre",
            }}
          >
            {`alter table public.clients
  add column if not exists company text,
  add column if not exists email text,
  add column if not exists notes text;`}
          </pre>
          <p className="app-subtitle" style={{ marginTop: 10 }}>
            After running this in Supabase SQL editor, reload the page (and reload the API schema cache if prompted).
          </p>
        </section>
      )}

      <section className="card">
        <h2 className="app-title" style={{ fontSize: 18 }}>
          Create client
        </h2>
        <form
          onSubmit={handleCreateClient}
          style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 12 }}
        >
          <div>
            <label className="field-label" htmlFor="client-name">
              Name
            </label>
            <input
              id="client-name"
              className="input"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Client name"
              required
            />
          </div>

          {supportsClientDetails && (
            <>
              <div>
                <label className="field-label" htmlFor="client-company">
                  Company
                </label>
                <input
                  id="client-company"
                  className="input"
                  type="text"
                  value={company}
                  onChange={(e) => setCompany(e.target.value)}
                  placeholder="Company"
                />
              </div>
              <div>
                <label className="field-label" htmlFor="client-email">
                  Email
                </label>
                <input
                  id="client-email"
                  className="input"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="Email"
                />
              </div>
              <div>
                <label className="field-label" htmlFor="client-notes">
                  Notes
                </label>
                <textarea
                  id="client-notes"
                  className="textarea"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Notes"
                />
              </div>
            </>
          )}

          <button className="btn btn-primary" type="submit" disabled={saving}>
            {saving ? "Saving..." : "Save"}
          </button>
        </form>
      </section>

      <section className="card" style={{ marginTop: 20 }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
          <h2 className="app-title" style={{ fontSize: 18, margin: 0 }}>
            Your clients
          </h2>
          <button
            className="btn btn-ghost"
            type="button"
            onClick={() => {
              if (!userId) return;
              void loadClientReviewAnalytics(userId, clients);
            }}
            disabled={reviewAnalyticsLoading || !userId || clients.length === 0}
          >
            {reviewAnalyticsLoading ? "Refreshing..." : "Refresh analytics"}
          </button>
        </div>

        {reviewAnalyticsWarning && (
          <p className="app-subtitle" style={{ marginTop: 10 }}>
            {reviewAnalyticsWarning}
          </p>
        )}

        {reviewAnalyticsError && (
          <p className="text-danger" style={{ marginTop: 10 }}>
            {reviewAnalyticsError}
          </p>
        )}

        {clients.length === 0 && <p className="app-subtitle">No clients yet.</p>}

        {clients.length > 0 && (
          <ul style={{ listStyle: "none", padding: 0, marginTop: 12 }}>
            {clients.map((c) => {
              const summaryState = clientSummaries[c.id] ?? { status: "idle" as const };
              const metrics = clientReviewMetrics[c.id];
              const projectsCount = clientProjectCounts[c.id] ?? 0;
              return (
                <li
                  key={c.id}
                  className="card-muted"
                  style={{
                    borderRadius: 12,
                    padding: 12,
                    marginBottom: 10,
                    border: "1px solid var(--border-subtle)",
                    display: "flex",
                    justifyContent: "space-between",
                    gap: 12,
                    flexWrap: "wrap",
                  }}
                >
                  <div style={{ flex: "1 1 320px" }}>
                    <div style={{ fontWeight: 600 }}>
                      <Link href={`/clients/${c.id}`} style={{ color: "inherit", textDecoration: "none" }}>
                        {c.name}
                      </Link>
                    </div>
                    {supportsClientDetails && (
                      <div className="app-subtitle">
                        {(c.company || "No company") + " | " + (c.email || "No email")}
                      </div>
                    )}
                    <div className="app-subtitle">
                      {new Date(c.created_at).toLocaleString()}
                    </div>

                    <div className="app-subtitle">
                      Projects: {projectsCount}{" | "}
                      Reviews: {reviewAnalyticsWarning || reviewAnalyticsError ? "N/A" : metrics ? metrics.total : reviewAnalyticsLoading ? "…" : 0}
                      {" | "}
                      Avg:{" "}
                      {reviewAnalyticsWarning || reviewAnalyticsError
                        ? "N/A"
                        : metrics
                          ? metrics.total > 0
                            ? metrics.avg.toFixed(2)
                            : "N/A"
                          : reviewAnalyticsLoading
                            ? "…"
                            : "N/A"}
                    </div>

                    {!reviewAnalyticsWarning && !reviewAnalyticsError && metrics && (
                      <div className="app-subtitle">
                        {metrics.distribution.map((d) => `${d.rating}★: ${d.count}`).join(" | ")}
                      </div>
                    )}
                    {supportsClientDetails && c.notes && (
                      <p style={{ marginTop: 8, whiteSpace: "pre-wrap" }}>{c.notes}</p>
                    )}

                    {summaryState.status === "ready" && (
                      <div style={{ marginTop: 10 }}>
                        <div className="app-subtitle" style={{ marginBottom: 6 }}>
                          Review summary
                          {typeof summaryState.totalReviews === "number"
                            ? ` (from ${summaryState.totalReviews} reviews)`
                            : ""}
                          {summaryState.model ? ` | ${summaryState.model}` : ""}
                        </div>
                        <pre style={{ margin: 0, whiteSpace: "pre-wrap", fontFamily: "inherit" }}>
                          {summaryState.summary}
                        </pre>
                      </div>
                    )}

                    {summaryState.status === "error" && (
                      <p className="text-danger" style={{ marginTop: 10 }}>
                        {summaryState.error}
                      </p>
                    )}
                  </div>

                  <div style={{ display: "flex", gap: 8, alignItems: "flex-start", flexWrap: "wrap" }}>
                    <Link className="btn btn-ghost" href={`/clients/${c.id}`}>
                      Open
                    </Link>
                    <button
                      className="btn btn-ghost"
                      type="button"
                      onClick={() => void handleGenerateReviewsSummary(c.id)}
                      disabled={summaryState.status === "loading"}
                    >
                      {summaryState.status === "loading" ? "Generating..." : "Pros/cons summary"}
                    </button>
                    <button className="btn btn-ghost" type="button" onClick={() => void handleDeleteClient(c.id)}>
                      Delete
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {error && (
        <p className="text-danger" style={{ marginTop: 16 }}>
          {error}
        </p>
      )}
    </div>
  );
}

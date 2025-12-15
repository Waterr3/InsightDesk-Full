"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import type { PostgrestError } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabaseClient";
import { computeMonthlyTrend, computeSentimentCounts } from "@/lib/reviewAnalytics";

type Client = {
  id: string;
  name: string;
  created_at: string;
  company?: string | null;
  email?: string | null;
  notes?: string | null;
};

type Project = {
  id: string;
  name: string;
  created_at: string;
};

type Review = {
  id: string;
  rating: number;
  content: string;
  created_at: string;
  project_id: string;
};

type SummaryState = {
  status: "idle" | "loading" | "ready" | "error";
  summary?: string;
  model?: string;
  totalReviews?: number;
  error?: string;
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
  if (message.includes("Could not find the 'content' column of 'reviews'")) return true;
  if (message.includes("Could not find the 'project_id' column of 'reviews'")) return true;
  if (message.includes("Could not find the 'user_id' column of 'reviews'")) return true;
  return false;
}

const REVIEWS_PAGE_SIZE = 25;

export default function ClientDetailsPage() {
  const router = useRouter();
  const params = useParams<{ clientId: string }>();
  const rawClientId = params?.clientId;
  const clientId = Array.isArray(rawClientId) ? rawClientId[0] : rawClientId;

  const [userId, setUserId] = useState<string | null>(null);
  const [client, setClient] = useState<Client | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [reviews, setReviews] = useState<Review[]>([]);

  const [supportsClientDetails, setSupportsClientDetails] = useState(true);
  const [schemaWarning, setSchemaWarning] = useState<string | null>(null);
  const [reviewsSchemaWarning, setReviewsSchemaWarning] = useState<string | null>(null);

  const [summaryState, setSummaryState] = useState<SummaryState>({ status: "idle" });

  const [loading, setLoading] = useState(true);
  const [updatingReviewId, setUpdatingReviewId] = useState<string | null>(null);
  const [deletingReviewId, setDeletingReviewId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [filterRating, setFilterRating] = useState<0 | 1 | 2 | 3 | 4 | 5>(0);
  const [filterText, setFilterText] = useState("");
  const [filterProjectId, setFilterProjectId] = useState("");
  const [filterFrom, setFilterFrom] = useState("");
  const [filterTo, setFilterTo] = useState("");
  const [sortBy, setSortBy] = useState<"newest" | "oldest" | "rating_desc" | "rating_asc">("newest");
  const [visibleCount, setVisibleCount] = useState(REVIEWS_PAGE_SIZE);

  const [editingReviewId, setEditingReviewId] = useState<string | null>(null);
  const [editRating, setEditRating] = useState<1 | 2 | 3 | 4 | 5>(5);
  const [editContent, setEditContent] = useState("");

  const projectNameById = useMemo(() => {
    return projects.reduce<Record<string, string>>((acc, p) => {
      acc[p.id] = p.name;
      return acc;
    }, {});
  }, [projects]);

  const stats = useMemo(() => {
    const total = reviews.length;
    const sum = reviews.reduce((acc, r) => acc + (Number.isFinite(r.rating) ? r.rating : 0), 0);
    const avg = total > 0 ? sum / total : 0;

    const distribution = ([1, 2, 3, 4, 5] as const).map((rating) => ({
      rating,
      count: reviews.filter((r) => r.rating === rating).length,
    }));

    return { total, avg, distribution };
  }, [reviews]);

  const sentiment = useMemo(() => computeSentimentCounts(reviews), [reviews]);
  const trend = useMemo(() => computeMonthlyTrend(reviews), [reviews]);
  const maxTrendCount = useMemo(() => Math.max(1, ...trend.map((p) => p.count)), [trend]);

  const perProjectBreakdown = useMemo(() => {
    const byProject = reviews.reduce<Record<string, Review[]>>((acc, r) => {
      (acc[r.project_id] ??= []).push(r);
      return acc;
    }, {});

    return projects
      .map((p) => {
        const list = byProject[p.id] ?? [];
        const total = list.length;
        const sum = list.reduce((acc, r) => acc + (Number.isFinite(r.rating) ? r.rating : 0), 0);
        const avg = total > 0 ? sum / total : 0;
        return {
          projectId: p.id,
          projectName: p.name,
          total,
          avg,
          sentiment: computeSentimentCounts(list),
        };
      })
      .filter((row) => row.total > 0)
      .sort((a, b) => b.total - a.total);
  }, [projects, reviews]);

  const filteredReviews = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    const fromTs = filterFrom ? new Date(`${filterFrom}T00:00:00`).getTime() : null;
    const toTs = filterTo ? new Date(`${filterTo}T23:59:59.999`).getTime() : null;

    return reviews.filter((r) => {
      const ratingMatches = filterRating === 0 || r.rating === filterRating;
      const projectMatches = filterProjectId.length === 0 || r.project_id === filterProjectId;
      const textMatches = q.length === 0 || r.content.toLowerCase().includes(q);

      let dateMatches = true;
      if (fromTs !== null || toTs !== null) {
        const ts = new Date(r.created_at).getTime();
        if (Number.isNaN(ts)) return false;
        if (fromTs !== null && ts < fromTs) dateMatches = false;
        if (toTs !== null && ts > toTs) dateMatches = false;
      }

      return ratingMatches && projectMatches && textMatches && dateMatches;
    });
  }, [filterFrom, filterProjectId, filterRating, filterText, filterTo, reviews]);

  const sortedFilteredReviews = useMemo(() => {
    const list = [...filteredReviews];

    const compareCreatedAt = (a: Review, b: Review) => {
      const at = new Date(a.created_at).getTime();
      const bt = new Date(b.created_at).getTime();
      if (Number.isNaN(at) || Number.isNaN(bt)) return 0;
      return at - bt;
    };

    switch (sortBy) {
      case "oldest":
        list.sort(compareCreatedAt);
        break;
      case "rating_desc":
        list.sort((a, b) => b.rating - a.rating || compareCreatedAt(b, a));
        break;
      case "rating_asc":
        list.sort((a, b) => a.rating - b.rating || compareCreatedAt(b, a));
        break;
      case "newest":
      default:
        list.sort((a, b) => compareCreatedAt(b, a));
        break;
    }

    return list;
  }, [filteredReviews, sortBy]);

  const visibleReviews = useMemo(
    () => sortedFilteredReviews.slice(0, visibleCount),
    [sortedFilteredReviews, visibleCount],
  );

  const canLoadMore = visibleReviews.length < sortedFilteredReviews.length;

  useEffect(() => {
    if (!editingReviewId) return;
    const stillVisible = visibleReviews.some((r) => r.id === editingReviewId);
    if (stillVisible) return;
    setEditingReviewId(null);
    setEditContent("");
    setEditRating(5);
  }, [editingReviewId, visibleReviews]);

  useEffect(() => {
    setVisibleCount(REVIEWS_PAGE_SIZE);
  }, [filterFrom, filterProjectId, filterRating, filterText, filterTo, sortBy]);

  useEffect(() => {
    const init = async () => {
      setLoading(true);
      setError(null);
      setSchemaWarning(null);
      setReviewsSchemaWarning(null);
      setUpdatingReviewId(null);
      setDeletingReviewId(null);
      setEditingReviewId(null);
      setEditContent("");
      setEditRating(5);

      if (!clientId) {
        setError("Client not found.");
        setLoading(false);
        return;
      }

      try {
        const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
        if (sessionError) {
          setError(sessionError.message);
          setLoading(false);
          return;
        }

        const session = sessionData.session;
        if (!session) {
          router.push("/auth/login");
          return;
        }

        const uid = session.user.id;
        setUserId(uid);

        const extendedSelect = "id, name, company, email, notes, created_at";
        const basicSelect = "id, name, created_at";

        const extendedRes = await supabase
          .from("clients")
          .select(extendedSelect)
          .eq("user_id", uid)
          .eq("id", clientId)
          .maybeSingle();

        if (extendedRes.error && isMissingOptionalClientColumnError(extendedRes.error.message)) {
          setSupportsClientDetails(false);
          setSchemaWarning(
            "Your Supabase `clients` table is missing optional columns (company, email, notes). The app will run without them until you add the columns.",
          );

          const basicRes = await supabase
            .from("clients")
            .select(basicSelect)
            .eq("user_id", uid)
            .eq("id", clientId)
            .maybeSingle();

          if (basicRes.error) {
            setError(basicRes.error.message);
            setClient(null);
            setLoading(false);
            return;
          }

          setClient((basicRes.data ?? null) as Client | null);
        } else if (extendedRes.error) {
          setError(extendedRes.error.message);
          setClient(null);
          setLoading(false);
          return;
        } else {
          setSupportsClientDetails(true);
          setClient((extendedRes.data ?? null) as Client | null);
        }

        const { data: projectsData, error: projectsError } = await supabase
          .from("projects")
          .select("id, name, created_at")
          .eq("user_id", uid)
          .eq("client_id", clientId)
          .order("created_at", { ascending: false });

        if (projectsError) {
          setError(projectsError.message);
          setProjects([]);
          setReviews([]);
          setLoading(false);
          return;
        }

        const projectRows = (projectsData ?? []) as Project[];
        setProjects(projectRows);

        const projectIds = projectRows.map((p) => p.id);
        if (projectIds.length === 0) {
          setReviews([]);
          setLoading(false);
          return;
        }

        const { data: reviewsData, error: reviewsError } = await supabase
          .from("reviews")
          .select("id, rating, content, created_at, project_id")
          .eq("user_id", uid)
          .in("project_id", projectIds)
          .order("created_at", { ascending: false });

        if (reviewsError) {
          if (isMissingReviewsSchemaError(reviewsError)) {
            setReviewsSchemaWarning(
              "Your Supabase database is missing the `reviews` table (or required columns). Create it (open any project -> Reviews page for setup SQL).",
            );
            setReviews([]);
          } else {
            setError(reviewsError.message);
            setReviews([]);
          }
        } else {
          setReviews((reviewsData ?? []) as Review[]);
        }

        setLoading(false);
      } catch (err) {
        console.error("Error loading client details", err);
        setError("Failed to load client.");
        setClient(null);
        setProjects([]);
        setReviews([]);
        setLoading(false);
      }
    };

    void init();
  }, [clientId, router]);

  const handleGenerateReviewsSummary = async () => {
    if (!clientId) return;

    setSummaryState({ status: "loading" });
    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) {
        setSummaryState({ status: "error", error: sessionError.message });
        return;
      }

      const token = sessionData.session?.access_token;
      if (!token) {
        setSummaryState({ status: "error", error: "Not authenticated." });
        return;
      }

      const res = await fetch(`/api/clients/${clientId}/reviews-summary`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = (await res.json().catch(() => ({}))) as {
        summary?: string;
        model?: string;
        totalReviews?: number;
        error?: string;
      };

      if (!res.ok) {
        setSummaryState({ status: "error", error: json.error || "Failed to generate summary." });
        return;
      }

      setSummaryState({
        status: "ready",
        summary: json.summary || "",
        model: json.model,
        totalReviews: json.totalReviews,
      });
    } catch (err) {
      console.error("Failed to generate reviews summary", err);
      setSummaryState({ status: "error", error: "Failed to generate summary." });
    }
  };

  const handleStartEditReview = (review: Review) => {
    setError(null);
    setEditingReviewId(review.id);
    setEditRating(review.rating as 1 | 2 | 3 | 4 | 5);
    setEditContent(review.content);
  };

  const handleCancelEditReview = () => {
    setEditingReviewId(null);
    setEditContent("");
    setEditRating(5);
  };

  const handleUpdateReview = async () => {
    if (!userId || !editingReviewId) return;
    if (deletingReviewId) return;
    setError(null);

    const trimmed = editContent.trim();
    if (!trimmed) {
      setError("Review text is required.");
      return;
    }

    setUpdatingReviewId(editingReviewId);
    try {
      const { data, error: updateError } = await supabase
        .from("reviews")
        .update({ rating: editRating, content: trimmed })
        .eq("id", editingReviewId)
        .eq("user_id", userId)
        .select("id, rating, content, created_at, project_id")
        .single();

      if (updateError || !data) {
        if (updateError && isMissingReviewsSchemaError(updateError)) {
          setReviewsSchemaWarning(
            "Your Supabase database is missing the `reviews` table (or required columns). Create it (open any project -> Reviews page for setup SQL).",
          );
          setError(null);
          return;
        }

        setError(updateError?.message || "Failed to update review.");
        return;
      }

      setReviews((prev) => prev.map((r) => (r.id === data.id ? (data as Review) : r)));
      handleCancelEditReview();
    } catch (err) {
      console.error("Unexpected error updating review", err);
      setError("Failed to update review.");
    } finally {
      setUpdatingReviewId(null);
    }
  };

  const handleDeleteReview = async (id: string) => {
    if (!userId) return;
    if (updatingReviewId || deletingReviewId) return;
    if (!window.confirm("Delete this review?")) return;
    setError(null);

    setDeletingReviewId(id);
    try {
      const { error: deleteError } = await supabase.from("reviews").delete().eq("id", id).eq("user_id", userId);

      if (deleteError) {
        if (isMissingReviewsSchemaError(deleteError)) {
          setReviewsSchemaWarning(
            "Your Supabase database is missing the `reviews` table (or required columns). Create it (open any project -> Reviews page for setup SQL).",
          );
          setError(null);
          return;
        }
        setError(deleteError.message);
        return;
      }

      if (editingReviewId === id) {
        handleCancelEditReview();
      }
      setReviews((prev) => prev.filter((r) => r.id !== id));
    } catch (err) {
      console.error("Unexpected error deleting review", err);
      setError("Failed to delete review.");
    } finally {
      setDeletingReviewId(null);
    }
  };

  if (loading) {
    return <div className="app-shell">Loading...</div>;
  }

  if (!client) {
    return (
      <div className="app-shell">
        <header className="app-header">
          <div>
            <h1 className="app-title">Client</h1>
            <p className="app-subtitle">Client not found.</p>
          </div>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
            <Link className="btn btn-ghost" href="/clients">
              Back to clients
            </Link>
            <Link className="btn btn-ghost" href="/dashboard">
              Dashboard
            </Link>
          </div>
        </header>
        {error && (
          <p className="text-danger" style={{ marginTop: 16 }}>
            {error}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="app-header">
        <div>
          <h1 className="app-title">{client.name}</h1>
          <p className="app-subtitle">Created: {new Date(client.created_at).toLocaleString()}</p>
          {supportsClientDetails && (
            <p className="app-subtitle">{(client.company || "No company") + " | " + (client.email || "No email")}</p>
          )}
        </div>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
          <Link className="btn btn-ghost" href="/clients">
            Back to clients
          </Link>
          <Link className="btn btn-ghost" href="/dashboard">
            Dashboard
          </Link>
        </div>
      </header>

      {!supportsClientDetails && schemaWarning && (
        <section className="card" style={{ marginBottom: 16 }}>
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
        </section>
      )}

      {supportsClientDetails && client.notes && (
        <section className="card" style={{ marginBottom: 16 }}>
          <h2 className="app-title" style={{ fontSize: 18 }}>
            Notes
          </h2>
          <p style={{ marginTop: 8, whiteSpace: "pre-wrap" }}>{client.notes}</p>
        </section>
      )}

      <section className="card card-muted" style={{ marginBottom: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
          <h2 className="app-title" style={{ fontSize: 18, margin: 0 }}>
            Review analytics
          </h2>
          <button className="btn btn-ghost" type="button" onClick={() => void handleGenerateReviewsSummary()} disabled={summaryState.status === "loading"}>
            {summaryState.status === "loading" ? "Generating..." : "Pros/cons summary"}
          </button>
        </div>

        {reviewsSchemaWarning ? (
          <p className="app-subtitle" style={{ marginTop: 8 }}>
            {reviewsSchemaWarning}
          </p>
        ) : (
          <>
            <p className="app-subtitle" style={{ marginTop: 8 }}>
              Total reviews: {stats.total} | Avg rating: {stats.total > 0 ? stats.avg.toFixed(2) : "N/A"}
            </p>
            <p className="app-subtitle">
              {stats.distribution.map((d) => `${d.rating}★: ${d.count}`).join(" | ")}
            </p>
            <p className="app-subtitle">
              Sentiment: Positive (4-5): {sentiment.positive} | Neutral (3): {sentiment.neutral} | Negative (1-2): {sentiment.negative}
            </p>

            {trend.length > 0 && (
              <details style={{ marginTop: 8 }}>
                <summary className="app-subtitle">Trend (by month)</summary>
                <div style={{ marginTop: 10, display: "grid", gap: 6 }}>
                  {trend.map((point) => {
                    const pct = Math.round((point.count / maxTrendCount) * 100);
                    return (
                      <div
                        key={point.key}
                        style={{ display: "grid", gridTemplateColumns: "120px 1fr 120px", gap: 10, alignItems: "center" }}
                      >
                        <span className="app-subtitle">{point.label}</span>
                        <div
                          style={{
                            height: 10,
                            borderRadius: 999,
                            border: "1px solid var(--border-subtle)",
                            background: "rgba(255,255,255,0.03)",
                            overflow: "hidden",
                          }}
                        >
                          <div
                            style={{
                              width: `${pct}%`,
                              height: "100%",
                              background: "var(--accent)",
                              opacity: 0.7,
                            }}
                          />
                        </div>
                        <span className="app-subtitle" style={{ textAlign: "right" }}>
                          {point.count} | {point.avgRating.toFixed(2)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </details>
            )}

            {perProjectBreakdown.length > 0 && (
              <details style={{ marginTop: 8 }}>
                <summary className="app-subtitle">Per-project breakdown</summary>
                <ul style={{ marginTop: 10, paddingLeft: 18 }}>
                  {perProjectBreakdown.map((row) => (
                    <li key={row.projectId} className="app-subtitle">
                      <Link href={`/projects/${row.projectId}`}>{row.projectName}</Link>: {row.total} reviews | avg {row.avg.toFixed(2)} | +
                      {row.sentiment.positive} / ={row.sentiment.neutral} / -{row.sentiment.negative}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}

        {summaryState.status === "ready" && (
          <div style={{ marginTop: 12 }}>
            <div className="app-subtitle" style={{ marginBottom: 6 }}>
              Review summary
              {typeof summaryState.totalReviews === "number" ? ` (from ${summaryState.totalReviews} reviews)` : ""}
              {summaryState.model ? ` | ${summaryState.model}` : ""}
            </div>
            <pre style={{ margin: 0, whiteSpace: "pre-wrap", fontFamily: "inherit" }}>{summaryState.summary}</pre>
          </div>
        )}

        {summaryState.status === "error" && (
          <p className="text-danger" style={{ marginTop: 12 }}>
            {summaryState.error}
          </p>
        )}
      </section>

      <section className="card" style={{ marginBottom: 16 }}>
        <h2 className="app-title" style={{ fontSize: 18 }}>
          Projects
        </h2>
        {projects.length === 0 ? (
          <p className="app-subtitle">No projects linked to this client yet (create one on the dashboard and select this client).</p>
        ) : (
          <ul style={{ listStyle: "none", padding: 0, marginTop: 12 }}>
            {projects.map((p) => (
              <li
                key={p.id}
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
                  <div style={{ fontWeight: 600 }}>{p.name}</div>
                  <div className="app-subtitle">{new Date(p.created_at).toLocaleString()}</div>
                </div>
                <div style={{ display: "flex", gap: 8, alignItems: "flex-start", flexWrap: "wrap" }}>
                  <Link className="btn btn-ghost" href={`/projects/${p.id}`}>
                    Open project
                  </Link>
                  <Link className="btn btn-ghost" href={`/projects/${p.id}/reviews`}>
                    Reviews
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card">
        <h2 className="app-title" style={{ fontSize: 18 }}>
          Reviews
        </h2>

        {reviews.length === 0 ? (
          <p className="app-subtitle" style={{ marginTop: 8 }}>
            {reviewsSchemaWarning ? "Reviews are not available until the database is set up." : "No reviews yet."}
          </p>
        ) : (
          <>
            <div style={{ marginTop: 12, display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
              <label className="field-label" style={{ marginBottom: 0 }}>
                Rating
                <select
                  className="select"
                  value={filterRating}
                  onChange={(e) => setFilterRating(Number(e.target.value) as 0 | 1 | 2 | 3 | 4 | 5)}
                >
                  <option value={0}>All</option>
                  <option value={5}>5★</option>
                  <option value={4}>4★</option>
                  <option value={3}>3★</option>
                  <option value={2}>2★</option>
                  <option value={1}>1★</option>
                </select>
              </label>
              <label className="field-label" style={{ marginBottom: 0, flex: "1 1 260px" }}>
                Search
                <input
                  className="input"
                  type="text"
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  placeholder="Search review text..."
                />
              </label>
              <label className="field-label" style={{ marginBottom: 0 }}>
                Project
                <select className="select" value={filterProjectId} onChange={(e) => setFilterProjectId(e.target.value)}>
                  <option value="">All</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field-label" style={{ marginBottom: 0 }}>
                From
                <input className="input" type="date" value={filterFrom} onChange={(e) => setFilterFrom(e.target.value)} />
              </label>
              <label className="field-label" style={{ marginBottom: 0 }}>
                To
                <input className="input" type="date" value={filterTo} onChange={(e) => setFilterTo(e.target.value)} />
              </label>
              <label className="field-label" style={{ marginBottom: 0 }}>
                Sort
                <select className="select" value={sortBy} onChange={(e) => setSortBy(e.target.value as typeof sortBy)}>
                  <option value="newest">Newest</option>
                  <option value="oldest">Oldest</option>
                  <option value="rating_desc">Rating: high to low</option>
                  <option value="rating_asc">Rating: low to high</option>
                </select>
              </label>
              <span className="app-subtitle">
                Showing {visibleReviews.length} of {sortedFilteredReviews.length}
                {sortedFilteredReviews.length !== reviews.length ? ` (filtered from ${reviews.length})` : ""}
              </span>
            </div>

            {sortedFilteredReviews.length === 0 ? (
              <p className="app-subtitle" style={{ marginTop: 12 }}>
                No reviews match the current filters.
              </p>
            ) : (
              <ul style={{ listStyle: "none", padding: 0, marginTop: 12 }}>
                {visibleReviews.map((r) => {
                  const isEditing = editingReviewId === r.id;
                  const isUpdating = updatingReviewId === r.id;
                  const isDeleting = deletingReviewId === r.id;

                  return (
                    <li
                      key={r.id}
                      className="card-muted"
                      style={{
                        borderRadius: 12,
                        padding: 12,
                        marginBottom: 10,
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                          <span className="badge">{r.rating}★</span>
                          <span className="app-subtitle">
                            {projectNameById[r.project_id] ? `${projectNameById[r.project_id]} | ` : ""}
                            {new Date(r.created_at).toLocaleString()}
                          </span>
                        </div>
                        <div style={{ display: "flex", gap: 8, alignItems: "flex-start", flexWrap: "wrap" }}>
                          <button
                            className="btn btn-ghost"
                            type="button"
                            onClick={() => handleStartEditReview(r)}
                            disabled={!userId || updatingReviewId !== null || deletingReviewId !== null || (editingReviewId !== null && !isEditing)}
                          >
                            Edit
                          </button>
                          <button
                            className="btn btn-ghost"
                            type="button"
                            onClick={() => void handleDeleteReview(r.id)}
                            disabled={!userId || updatingReviewId !== null || deletingReviewId !== null}
                          >
                            {isDeleting ? "Deleting..." : "Delete"}
                          </button>
                          <Link className="btn btn-ghost" href={`/projects/${r.project_id}/reviews`} style={{ padding: "4px 10px" }}>
                            Open
                          </Link>
                        </div>
                      </div>

                      {isEditing ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            void handleUpdateReview();
                          }}
                          style={{ marginTop: 12, display: "grid", gap: 10 }}
                        >
                          <div>
                            <label className="field-label" htmlFor={`edit-rating-${r.id}`}>
                              Rating
                            </label>
                            <select
                              id={`edit-rating-${r.id}`}
                              className="select"
                              value={editRating}
                              onChange={(e) => setEditRating(Number(e.target.value) as 1 | 2 | 3 | 4 | 5)}
                              disabled={isUpdating || deletingReviewId !== null}
                            >
                              <option value={5}>5 - Excellent</option>
                              <option value={4}>4 - Good</option>
                              <option value={3}>3 - OK</option>
                              <option value={2}>2 - Bad</option>
                              <option value={1}>1 - Terrible</option>
                            </select>
                          </div>
                          <div>
                            <label className="field-label" htmlFor={`edit-content-${r.id}`}>
                              Review text
                            </label>
                            <textarea
                              id={`edit-content-${r.id}`}
                              className="textarea"
                              value={editContent}
                              onChange={(e) => setEditContent(e.target.value)}
                              disabled={isUpdating || deletingReviewId !== null}
                            />
                          </div>
                          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                            <button className="btn btn-primary" type="submit" disabled={isUpdating || deletingReviewId !== null}>
                              {isUpdating ? "Saving..." : "Save changes"}
                            </button>
                            <button
                              className="btn btn-ghost"
                              type="button"
                              onClick={handleCancelEditReview}
                              disabled={isUpdating || deletingReviewId !== null}
                            >
                              Cancel
                            </button>
                          </div>
                        </form>
                      ) : (
                        <p style={{ marginTop: 8, whiteSpace: "pre-wrap" }}>{r.content}</p>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}

            {canLoadMore && (
              <div style={{ marginTop: 12, display: "flex", justifyContent: "center" }}>
                <button className="btn btn-ghost" type="button" onClick={() => setVisibleCount((prev) => prev + REVIEWS_PAGE_SIZE)}>
                  Load more
                </button>
              </div>
            )}
          </>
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

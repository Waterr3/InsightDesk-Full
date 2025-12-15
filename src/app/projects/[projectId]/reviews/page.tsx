"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import type { PostgrestError } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabaseClient";
import { computeMonthlyTrend, computeSentimentCounts } from "@/lib/reviewAnalytics";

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
};

type CsvReview = {
  rowNumber: number;
  rating: 1 | 2 | 3 | 4 | 5;
  content: string;
  created_at?: string;
};

type CsvParseIssue = {
  rowNumber: number;
  severity: "warning" | "error";
  message: string;
};

type CsvImportFailure = {
  rowNumber: number;
  message: string;
};

type CsvImportResult = {
  fileName: string;
  totalValidRows: number;
  importedRows: number;
  failedRows: number;
  failures: CsvImportFailure[];
};

const MAX_CSV_BYTES = 2_000_000;
const MAX_CSV_ROWS = 2_000;
const REVIEWS_PAGE_SIZE = 25;

function stripBom(input: string) {
  return input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
}

function detectDelimiter(text: string): "," | ";" | "\t" {
  const sample = stripBom(text).slice(0, 4096);
  const firstLine = sample.split(/\r?\n/)[0] ?? "";

  const comma = (firstLine.match(/,/g) ?? []).length;
  const semicolon = (firstLine.match(/;/g) ?? []).length;
  const tab = (firstLine.match(/\t/g) ?? []).length;

  if (semicolon > comma && semicolon >= tab) return ";";
  if (tab > comma && tab > semicolon) return "\t";
  return ",";
}

function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let i = 0;
  let inQuotes = false;

  const pushField = () => {
    row.push(field);
    field = "";
  };

  const pushRow = () => {
    rows.push(row);
    row = [];
  };

  const input = stripBom(text);

  while (i < input.length) {
    const ch = input[i];

    if (inQuotes) {
      if (ch === "\"") {
        if (input[i + 1] === "\"") {
          field += "\"";
          i += 2;
          continue;
        }

        inQuotes = false;
        i += 1;
        continue;
      }

      field += ch;
      i += 1;
      continue;
    }

    if (ch === "\"") {
      inQuotes = true;
      i += 1;
      continue;
    }

    if (ch === delimiter) {
      pushField();
      i += 1;
      continue;
    }

    if (ch === "\n") {
      pushField();
      pushRow();
      i += 1;
      continue;
    }

    if (ch === "\r") {
      if (input[i + 1] === "\n") i += 1;
      pushField();
      pushRow();
      i += 1;
      continue;
    }

    field += ch;
    i += 1;
  }

  if (inQuotes) {
    throw new Error("CSV parse error: unclosed quote.");
  }

  pushField();
  const isTrailingEmptyRow = row.length === 1 && row[0].trim() === "" && rows.length > 0;
  if (!isTrailingEmptyRow) {
    pushRow();
  }

  return rows;
}

function normalizeHeader(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "_")
    .replace(/[^a-z0-9_]/g, "");
}

function parseRatingCell(raw: string): 1 | 2 | 3 | 4 | 5 | null {
  const value = (raw ?? "").trim();
  if (!value) return null;

  const stars = (value.match(/★/g) ?? []).length;
  if (stars >= 1 && stars <= 5) return stars as 1 | 2 | 3 | 4 | 5;

  const numeric = value.match(/-?\d+(\.\d+)?/);
  if (numeric) {
    const num = Math.round(Number(numeric[0]));
    if (num >= 1 && num <= 5) return num as 1 | 2 | 3 | 4 | 5;
  }

  return null;
}

function parseReviewsCsv(text: string): { rows: CsvReview[]; issues: CsvParseIssue[] } {
  const delimiter = detectDelimiter(text);
  const parsed = parseDelimited(text, delimiter);

  const nonEmpty = parsed.filter((row) => row.some((cell) => (cell ?? "").trim().length > 0));
  if (nonEmpty.length === 0) {
    throw new Error("CSV is empty.");
  }

  if (nonEmpty.length > MAX_CSV_ROWS + 1) {
    throw new Error(`CSV too large. Please import up to ${MAX_CSV_ROWS} rows at a time.`);
  }

  const headerRow = nonEmpty[0];
  const headers = headerRow.map((h) => normalizeHeader(h ?? ""));

  let ratingIndex = headers.findIndex((h) => ["rating", "stars", "star", "score"].includes(h));
  let contentIndex = headers.findIndex((h) => ["content", "review", "text", "comment", "message", "body"].includes(h));
  const createdAtIndex = headers.findIndex((h) => ["created_at", "created", "date", "timestamp", "time"].includes(h));

  let startRow = 1;
  if (ratingIndex === -1 || contentIndex === -1) {
    const maybeRating = parseRatingCell(headerRow[0] ?? "");
    const maybeText = (headerRow[1] ?? "").trim();
    if (maybeRating && maybeText) {
      ratingIndex = 0;
      contentIndex = 1;
      startRow = 0;
    } else {
      throw new Error("CSV must include columns: rating, content (optional: created_at).");
    }
  }

  const rows: CsvReview[] = [];
  const issues: CsvParseIssue[] = [];

  for (let idx = startRow; idx < nonEmpty.length; idx += 1) {
    const row = nonEmpty[idx];
    const rowNumber = idx + 1;

    const rating = parseRatingCell(row[ratingIndex] ?? "");
    const content = (row[contentIndex] ?? "").trim();

    if (!rating) {
      issues.push({ rowNumber, severity: "error", message: "Invalid rating (expected 1-5)." });
      continue;
    }

    if (!content) {
      issues.push({ rowNumber, severity: "error", message: "Missing review text." });
      continue;
    }

    let created_at: string | undefined;
    if (createdAtIndex !== -1) {
      const rawDate = (row[createdAtIndex] ?? "").trim();
      if (rawDate) {
        const ts = Date.parse(rawDate);
        if (!Number.isNaN(ts)) {
          created_at = new Date(ts).toISOString();
        } else {
          issues.push({ rowNumber, severity: "warning", message: "Invalid created_at date (ignored)." });
        }
      }
    }

    rows.push({ rowNumber, rating, content, created_at });
  }

  return { rows, issues };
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

const REVIEWS_TABLE_SQL = `create extension if not exists pgcrypto;

create table if not exists public.reviews (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  rating smallint not null check (rating between 1 and 5),
  content text not null,
  created_at timestamptz not null default now()
);

create index if not exists reviews_user_id_idx on public.reviews(user_id);
create index if not exists reviews_project_id_idx on public.reviews(project_id);

alter table public.reviews enable row level security;

create policy "reviews_select_own"
  on public.reviews for select
  using (auth.uid() = user_id);

create policy "reviews_insert_own"
  on public.reviews for insert
  with check (auth.uid() = user_id);

create policy "reviews_update_own"
  on public.reviews for update
  using (auth.uid() = user_id);

create policy "reviews_delete_own"
  on public.reviews for delete
  using (auth.uid() = user_id);`;

export default function ProjectReviewsPage() {
  const params = useParams();
  const router = useRouter();
  const projectId = params?.projectId as string | undefined;

  const [userId, setUserId] = useState<string | null>(null);
  const [project, setProject] = useState<Project | null>(null);

  const [reviews, setReviews] = useState<Review[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [updatingReviewId, setUpdatingReviewId] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [schemaWarning, setSchemaWarning] = useState<string | null>(null);

  const [rating, setRating] = useState<1 | 2 | 3 | 4 | 5>(5);
  const [content, setContent] = useState("");

  const [csvInputKey, setCsvInputKey] = useState(0);
  const [csvFileName, setCsvFileName] = useState<string | null>(null);
  const [csvRows, setCsvRows] = useState<CsvReview[]>([]);
  const [csvIssues, setCsvIssues] = useState<CsvParseIssue[]>([]);
  const [csvParseError, setCsvParseError] = useState<string | null>(null);
  const [csvImporting, setCsvImporting] = useState(false);
  const [csvImportResult, setCsvImportResult] = useState<CsvImportResult | null>(null);

  const [filterRating, setFilterRating] = useState<0 | 1 | 2 | 3 | 4 | 5>(0);
  const [filterText, setFilterText] = useState("");
  const [sortBy, setSortBy] = useState<"newest" | "oldest" | "rating_desc" | "rating_asc">("newest");
  const [visibleCount, setVisibleCount] = useState(REVIEWS_PAGE_SIZE);

  const [editingReviewId, setEditingReviewId] = useState<string | null>(null);
  const [editRating, setEditRating] = useState<1 | 2 | 3 | 4 | 5>(5);
  const [editContent, setEditContent] = useState("");

  const stats = useMemo(() => {
    const total = reviews.length;
    const sum = reviews.reduce((acc, r) => acc + (Number.isFinite(r.rating) ? r.rating : 0), 0);
    const avg = total > 0 ? sum / total : 0;

    const distribution = ([1, 2, 3, 4, 5] as const).map((value) => ({
      rating: value,
      count: reviews.filter((r) => r.rating === value).length,
    }));

    return { total, avg, distribution };
  }, [reviews]);

  const sentiment = useMemo(() => computeSentimentCounts(reviews), [reviews]);
  const trend = useMemo(() => computeMonthlyTrend(reviews), [reviews]);
  const maxTrendCount = useMemo(() => Math.max(1, ...trend.map((p) => p.count)), [trend]);

  const filteredReviews = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    return reviews.filter((r) => {
      const ratingMatches = filterRating === 0 || r.rating === filterRating;
      const textMatches = q.length === 0 || r.content.toLowerCase().includes(q);
      return ratingMatches && textMatches;
    });
  }, [filterRating, filterText, reviews]);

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
    setVisibleCount(REVIEWS_PAGE_SIZE);
  }, [filterRating, filterText, sortBy]);

  useEffect(() => {
    if (!editingReviewId) return;
    const stillVisible = visibleReviews.some((r) => r.id === editingReviewId);
    if (stillVisible) return;

    setEditingReviewId(null);
    setEditContent("");
    setEditRating(5);
  }, [editingReviewId, visibleReviews]);

  useEffect(() => {
    const init = async () => {
      setLoading(true);
      setError(null);
      setSchemaWarning(null);

      if (!projectId) {
        setError("Project not found.");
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

        setUserId(session.user.id);

        const { data: projectData, error: projectError } = await supabase
          .from("projects")
          .select("id, name, created_at")
          .eq("id", projectId)
          .eq("user_id", session.user.id)
          .maybeSingle();

        if (projectError) {
          setError(projectError.message);
          setLoading(false);
          return;
        }

        if (!projectData) {
          setProject(null);
          setLoading(false);
          return;
        }

        setProject(projectData as Project);

        const { data: reviewData, error: reviewsError } = await supabase
          .from("reviews")
          .select("id, rating, content, created_at")
          .eq("user_id", session.user.id)
          .eq("project_id", projectId)
          .order("created_at", { ascending: false });

        if (reviewsError) {
          if (isMissingReviewsSchemaError(reviewsError)) {
            setSchemaWarning(
              "Your Supabase database is missing the `reviews` table (or required columns). Create it with the SQL below.",
            );
            setReviews([]);
          } else {
            setError(reviewsError.message);
            setReviews([]);
          }
        } else {
          setReviews((reviewData ?? []) as Review[]);
        }

        setLoading(false);
      } catch (err) {
        console.error("Error loading reviews", err);
        setError("Failed to load reviews.");
        setLoading(false);
      }
    };

    void init();
  }, [projectId, router]);

  const handleCreateReview = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!userId || !projectId) {
      setError("User or project not found.");
      return;
    }

    const trimmed = content.trim();
    if (!trimmed) {
      setError("Review text is required.");
      return;
    }

    setSaving(true);
    try {
      const { data, error: insertError } = await supabase
        .from("reviews")
        .insert({
          user_id: userId,
          project_id: projectId,
          rating,
          content: trimmed,
        })
        .select("id, rating, content, created_at")
        .single();

      if (insertError || !data) {
        if (insertError && isMissingReviewsSchemaError(insertError)) {
          setSchemaWarning(
            "Your Supabase database is missing the `reviews` table (or required columns). Create it with the SQL below.",
          );
          setError(null);
          return;
        }

        setError(insertError?.message || "Failed to save review.");
        return;
      }

      setReviews((prev) => [data as Review, ...prev]);
      setContent("");
      setRating(5);
    } catch (err) {
      console.error("Unexpected error creating review", err);
      setError("Failed to save review.");
    } finally {
      setSaving(false);
    }
  };

  const clearCsvSelection = () => {
    setCsvInputKey((prev) => prev + 1);
    setCsvFileName(null);
    setCsvRows([]);
    setCsvIssues([]);
    setCsvParseError(null);
  };

  const resetCsvSelection = () => {
    setCsvImportResult(null);
    clearCsvSelection();
  };

  const handleSelectCsvFile = async (file: File | null) => {
    setCsvImportResult(null);
    setCsvParseError(null);
    setCsvIssues([]);
    setCsvRows([]);

    if (!file) {
      setCsvFileName(null);
      return;
    }

    if (file.size > MAX_CSV_BYTES) {
      setCsvFileName(file.name);
      setCsvParseError(`CSV file is too large (max ${Math.floor(MAX_CSV_BYTES / 1_000_000)}MB).`);
      return;
    }

    setCsvFileName(file.name);

    try {
      const text = await file.text();
      const parsed = parseReviewsCsv(text);
      setCsvRows(parsed.rows);
      setCsvIssues(parsed.issues);
      setCsvParseError(null);
    } catch (err) {
      console.error("Failed to parse CSV", err);
      setCsvParseError(err instanceof Error ? err.message : "Failed to parse CSV.");
    }
  };

  const handleImportCsv = async () => {
    setError(null);
    setSchemaWarning(null);

    if (!userId || !projectId) {
      setError("User or project not found.");
      return;
    }

    if (csvRows.length === 0) {
      setCsvParseError("No valid CSV rows to import.");
      return;
    }

    setCsvImporting(true);
    setCsvImportResult(null);

    try {
      const chunkSize = 200;
      let imported = 0;
      const failures: CsvImportFailure[] = [];

      for (let i = 0; i < csvRows.length; i += chunkSize) {
        const chunk = csvRows.slice(i, i + chunkSize);
        const payload = chunk.map((row) => {
          const item: {
            user_id: string;
            project_id: string;
            rating: number;
            content: string;
            created_at?: string;
          } = {
            user_id: userId,
            project_id: projectId,
            rating: row.rating,
            content: row.content,
          };

          if (row.created_at) item.created_at = row.created_at;
          return item;
        });

        const { error: insertError } = await supabase.from("reviews").insert(payload);
        if (!insertError) {
          imported += chunk.length;
          continue;
        }

        if (isMissingReviewsSchemaError(insertError)) {
          setSchemaWarning("Your Supabase database is missing the `reviews` table (or required columns). Create it with the SQL below.");
          return;
        }

        for (const row of chunk) {
          const item: {
            user_id: string;
            project_id: string;
            rating: number;
            content: string;
            created_at?: string;
          } = {
            user_id: userId,
            project_id: projectId,
            rating: row.rating,
            content: row.content,
          };

          if (row.created_at) item.created_at = row.created_at;

          const { error: rowInsertError } = await supabase.from("reviews").insert(item);
          if (!rowInsertError) {
            imported += 1;
            continue;
          }

          if (isMissingReviewsSchemaError(rowInsertError)) {
            setSchemaWarning("Your Supabase database is missing the `reviews` table (or required columns). Create it with the SQL below.");
            return;
          }

          failures.push({ rowNumber: row.rowNumber, message: rowInsertError.message });
        }
      }

      setCsvImportResult({
        fileName: csvFileName ?? "CSV",
        totalValidRows: csvRows.length,
        importedRows: imported,
        failedRows: failures.length,
        failures,
      });

      const { data: reviewData, error: reviewsError } = await supabase
        .from("reviews")
        .select("id, rating, content, created_at")
        .eq("user_id", userId)
        .eq("project_id", projectId)
        .order("created_at", { ascending: false });

      if (reviewsError) {
        if (isMissingReviewsSchemaError(reviewsError)) {
          setSchemaWarning(
            "Your Supabase database is missing the `reviews` table (or required columns). Create it with the SQL below.",
          );
          setReviews([]);
        } else {
          setError(reviewsError.message);
          setReviews([]);
        }
      } else {
        setReviews((reviewData ?? []) as Review[]);
      }

      clearCsvSelection();
    } catch (err) {
      console.error("Unexpected error importing CSV", err);
      setError("Failed to import CSV.");
    } finally {
      setCsvImporting(false);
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
    if (!userId || !projectId || !editingReviewId) return;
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
        .eq("project_id", projectId)
        .select("id, rating, content, created_at")
        .single();

      if (updateError || !data) {
        if (updateError && isMissingReviewsSchemaError(updateError)) {
          setSchemaWarning(
            "Your Supabase database is missing the `reviews` table (or required columns). Create it with the SQL below.",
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
    if (!window.confirm("Delete this review?")) return;
    setError(null);

    const { error: deleteError } = await supabase.from("reviews").delete().eq("id", id).eq("user_id", userId);

    if (deleteError) {
      setError(deleteError.message);
      return;
    }

    if (editingReviewId === id) {
      handleCancelEditReview();
    }
    setReviews((prev) => prev.filter((r) => r.id !== id));
  };

  const averageText = stats.total > 0 ? stats.avg.toFixed(2) : "N/A";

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
          <h1 className="app-title">Reviews: {project.name}</h1>
          <p className="app-subtitle">Created: {new Date(project.created_at).toLocaleString()}</p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Link className="btn btn-ghost" href={`/projects/${project.id}`}>
            Back to project
          </Link>
          <Link className="btn btn-ghost" href="/dashboard">
            Dashboard
          </Link>
        </div>
      </header>

      {schemaWarning && (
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
            {REVIEWS_TABLE_SQL}
          </pre>
        </section>
      )}

      <section className="card card-muted" style={{ marginBottom: 16 }}>
        <h2 className="app-title" style={{ fontSize: 18 }}>
          Analytics
        </h2>
        <p className="app-subtitle">
          Total reviews: {stats.total} | Average rating: {averageText}
        </p>
        <div style={{ marginTop: 10, display: "grid", gap: 6 }}>
          {stats.distribution.map((row) => {
            const pct = stats.total > 0 ? Math.round((row.count / stats.total) * 100) : 0;
            return (
              <div
                key={row.rating}
                style={{ display: "grid", gridTemplateColumns: "50px 1fr 50px", gap: 10, alignItems: "center" }}
              >
                <span className="app-subtitle">{row.rating}★</span>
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
                      opacity: 0.9,
                    }}
                  />
                </div>
                <span className="app-subtitle" style={{ textAlign: "right" }}>
                  {row.count}
                </span>
              </div>
            );
          })}
        </div>
        <div style={{ marginTop: 12, display: "flex", gap: 10, flexWrap: "wrap" }}>
          <span className="app-subtitle">Positive (4-5): {sentiment.positive}</span>
          <span className="app-subtitle">Neutral (3): {sentiment.neutral}</span>
          <span className="app-subtitle">Negative (1-2): {sentiment.negative}</span>
        </div>

        {trend.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <div className="app-subtitle" style={{ marginBottom: 6 }}>
              Trend (by month)
            </div>
            <div style={{ display: "grid", gap: 6 }}>
              {trend.map((point) => {
                const pct = Math.round((point.count / maxTrendCount) * 100);
                return (
                  <div key={point.key} style={{ display: "grid", gridTemplateColumns: "120px 1fr 120px", gap: 10, alignItems: "center" }}>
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
          </div>
        )}
      </section>

      <section className="card" style={{ marginBottom: 16 }}>
        <h2 className="app-title" style={{ fontSize: 18 }}>
          Add review
        </h2>
        <form onSubmit={handleCreateReview} style={{ marginTop: 12, display: "grid", gap: 12 }}>
          <div>
            <label className="field-label" htmlFor="rating">
              Rating
            </label>
            <select
              id="rating"
              className="select"
              value={rating}
              onChange={(e) => setRating(Number(e.target.value) as 1 | 2 | 3 | 4 | 5)}
              disabled={saving}
            >
              <option value={5}>5 - Excellent</option>
              <option value={4}>4 - Good</option>
              <option value={3}>3 - OK</option>
              <option value={2}>2 - Bad</option>
              <option value={1}>1 - Terrible</option>
            </select>
          </div>
          <div>
            <label className="field-label" htmlFor="content">
              Review text
            </label>
            <textarea
              id="content"
              className="textarea"
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="Paste or type the review text..."
              disabled={saving}
            />
          </div>
          <button className="btn btn-primary" type="submit" disabled={saving}>
            {saving ? "Saving..." : "Save review"}
          </button>
        </form>
      </section>

      <section className="card" style={{ marginBottom: 16 }}>
        <h2 className="app-title" style={{ fontSize: 18 }}>
          Import CSV
        </h2>
        <p className="app-subtitle" style={{ marginTop: 8 }}>
          CSV needs columns <code>rating</code> and <code>content</code> (optional: <code>created_at</code>). A header row is recommended.
        </p>
        <div style={{ marginTop: 10, display: "flex", gap: 8, flexWrap: "wrap" }}>
          <a className="btn btn-ghost" href="/template.csv" download>
            Download template.csv
          </a>
          <a className="btn btn-ghost" href="/sample-reviews.csv" download>
            Download sample-reviews.csv
          </a>
        </div>

        <div style={{ marginTop: 12, display: "grid", gap: 10 }}>
          <input
            key={csvInputKey}
            className="input"
            type="file"
            accept=".csv,text/csv"
            onChange={(e) => void handleSelectCsvFile(e.target.files?.[0] ?? null)}
            disabled={csvImporting}
          />

          {csvFileName && (
            <div className="app-subtitle">
              Selected: <code>{csvFileName}</code>
            </div>
          )}

          {csvParseError && <div className="text-danger">{csvParseError}</div>}

          {!csvParseError && csvFileName && (
            <div className="app-subtitle">
              Rows in file: {csvRows.length + csvIssues.filter((issue) => issue.severity === "error").length} | Valid: {csvRows.length} | Errors:{" "}
              {csvIssues.filter((issue) => issue.severity === "error").length} | Warnings:{" "}
              {csvIssues.filter((issue) => issue.severity === "warning").length}
            </div>
          )}

          {csvIssues.length > 0 && (
            <details>
              <summary className="app-subtitle">Show parse issues</summary>
              <ul style={{ marginTop: 8, paddingLeft: 18 }}>
                {csvIssues.slice(0, 20).map((issue) => (
                  <li key={`${issue.rowNumber}-${issue.message}`} className={issue.severity === "error" ? "text-danger" : "app-subtitle"}>
                    Row {issue.rowNumber}: {issue.message}
                  </li>
                ))}
              </ul>
              {csvIssues.length > 20 && (
                <p className="app-subtitle" style={{ marginTop: 8 }}>
                  Showing first 20 issues.
                </p>
              )}
            </details>
          )}

          {csvRows.length > 0 && (
            <details>
              <summary className="app-subtitle">Preview first 5 rows</summary>
              <ul style={{ marginTop: 8, paddingLeft: 18 }}>
                {csvRows.slice(0, 5).map((row) => (
                  <li key={row.rowNumber} className="app-subtitle">
                    ({row.rating}/5) {row.content.slice(0, 120)}
                    {row.content.length > 120 ? "…" : ""}
                  </li>
                ))}
              </ul>
            </details>
          )}

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <button
              className="btn btn-primary"
              type="button"
              onClick={() => void handleImportCsv()}
              disabled={csvImporting || csvRows.length === 0}
            >
              {csvImporting ? "Importing..." : `Import ${csvRows.length} reviews`}
            </button>
            <button className="btn btn-ghost" type="button" onClick={resetCsvSelection} disabled={csvImporting}>
              Clear
            </button>
          </div>

          {csvImportResult && (
            <div className="app-subtitle">
              {csvImportResult.fileName}: imported {csvImportResult.importedRows} of {csvImportResult.totalValidRows} valid rows
              {csvImportResult.failedRows > 0 ? ` (failed: ${csvImportResult.failedRows}).` : "."}
            </div>
          )}

          {csvImportResult && csvImportResult.failedRows > 0 && (
            <details>
              <summary className="app-subtitle">Show failed rows</summary>
              <ul style={{ marginTop: 8, paddingLeft: 18 }}>
                {csvImportResult.failures.slice(0, 20).map((failure) => (
                  <li key={`${failure.rowNumber}-${failure.message}`} className="text-danger">
                    Row {failure.rowNumber}: {failure.message}
                  </li>
                ))}
              </ul>
              {csvImportResult.failedRows > 20 && (
                <p className="app-subtitle" style={{ marginTop: 8 }}>
                  Showing first 20 failed rows.
                </p>
              )}
            </details>
          )}
        </div>
      </section>

      <section className="card">
        <h2 className="app-title" style={{ fontSize: 18 }}>
          Reviews
        </h2>

        {reviews.length === 0 && <p className="app-subtitle">No reviews yet.</p>}

        {reviews.length > 0 && (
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
        )}

        {reviews.length > 0 && sortedFilteredReviews.length === 0 && (
          <p className="app-subtitle" style={{ marginTop: 12 }}>
            No reviews match the current filters.
          </p>
        )}

        {visibleReviews.length > 0 && (
          <ul style={{ listStyle: "none", padding: 0, marginTop: 12 }}>
            {visibleReviews.map((r) => {
              const isEditing = editingReviewId === r.id;
              const isUpdating = updatingReviewId === r.id;
              return (
                <li
                  key={r.id}
                  className="card-muted"
                  style={{
                    borderRadius: 12,
                    padding: 12,
                    border: "1px solid var(--border-subtle)",
                    marginBottom: 10,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                    <div>
                      <span className="badge badge-open">{r.rating}★</span>{" "}
                      <span className="app-subtitle">{new Date(r.created_at).toLocaleString()}</span>
                    </div>
                    <div style={{ display: "flex", gap: 8, alignItems: "flex-start", flexWrap: "wrap" }}>
                      <button
                        className="btn btn-ghost"
                        type="button"
                        onClick={() => handleStartEditReview(r)}
                        disabled={saving || isUpdating || (editingReviewId !== null && !isEditing)}
                      >
                        Edit
                      </button>
                      <button
                        className="btn btn-ghost"
                        type="button"
                        onClick={() => void handleDeleteReview(r.id)}
                        disabled={saving || isUpdating}
                      >
                        Delete
                      </button>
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
                          disabled={isUpdating}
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
                          disabled={isUpdating}
                        />
                      </div>
                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        <button className="btn btn-primary" type="submit" disabled={isUpdating}>
                          {isUpdating ? "Saving..." : "Save changes"}
                        </button>
                        <button
                          className="btn btn-ghost"
                          type="button"
                          onClick={handleCancelEditReview}
                          disabled={isUpdating}
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  ) : (
                    <p style={{ marginTop: 10, whiteSpace: "pre-wrap" }}>{r.content}</p>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {canLoadMore && (
          <div style={{ marginTop: 12, display: "flex", justifyContent: "center" }}>
            <button
              className="btn btn-ghost"
              type="button"
              onClick={() => setVisibleCount((prev) => prev + REVIEWS_PAGE_SIZE)}
            >
              Load more
            </button>
          </div>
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

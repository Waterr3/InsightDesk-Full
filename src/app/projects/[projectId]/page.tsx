"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import type { PostgrestError } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabaseClient";
import { getModelName } from "@/lib/modelName";
import { computeMonthlyTrend, computeSentimentCounts } from "@/lib/reviewAnalytics";
import type { MonthlyTrendPoint, SentimentCounts } from "@/lib/reviewAnalytics";

type Project = {
  id: string;
  name: string;
  created_at: string;
  share_enabled: boolean;
  share_token: string | null;
  share_expires_at: string | null;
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

type ClientOption = {
  id: string;
  name: string;
};

type ReviewMetrics = {
  total: number;
  avg: number;
  distribution: { rating: 1 | 2 | 3 | 4 | 5; count: number }[];
  sentiment: SentimentCounts;
  trend: MonthlyTrendPoint[];
};

function isMissingTelemetrySchemaError(error: PostgrestError | null, table: "uploads" | "api_logs") {
  if (!error) return false;
  const code = error.code ?? "";
  const message = error.message ?? "";

  if (code === "42P01" || code === "42703" || code === "PGRST205") return true;
  if (message.includes(`Could not find the '${table}' table`)) return true;
  if (message.includes(`relation \"${table}\" does not exist`)) return true;
  if (message.includes(`relation '${table}' does not exist`)) return true;

  if (table === "uploads") {
    if (message.includes("Could not find the 'raw_input' column of 'uploads'")) return true;
    if (message.includes("Could not find the 'project_id' column of 'uploads'")) return true;
    if (message.includes("Could not find the 'user_id' column of 'uploads'")) return true;
    if (message.includes("Could not find the 'created_at' column of 'uploads'")) return true;
  }

  if (table === "api_logs") {
    if (message.includes("Could not find the 'endpoint' column of 'api_logs'")) return true;
    if (message.includes("Could not find the 'model' column of 'api_logs'")) return true;
    if (message.includes("Could not find the 'status' column of 'api_logs'")) return true;
    if (message.includes("Could not find the 'details' column of 'api_logs'")) return true;
    if (message.includes("Could not find the 'project_id' column of 'api_logs'")) return true;
    if (message.includes("Could not find the 'user_id' column of 'api_logs'")) return true;
    if (message.includes("Could not find the 'created_at' column of 'api_logs'")) return true;
  }

  return false;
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
  if (message.includes(`relation \"reviews\" does not exist`)) return true;
  if (message.includes(`relation 'reviews' does not exist`)) return true;
  return false;
}

function toDatetimeLocalValue(iso: string | null) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";

  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function datetimeLocalToIso(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function extractShareToken(url: string): string | null {
  try {
    const parsed = new URL(url);
    const parts = parsed.pathname.split("/").filter(Boolean);
    const idx = parts.lastIndexOf("share");
    if (idx !== -1 && parts[idx + 1]) return parts[idx + 1];
    return parts[parts.length - 1] ?? null;
  } catch {
    const parts = url.split("/").filter(Boolean);
    const idx = parts.lastIndexOf("share");
    if (idx !== -1 && parts[idx + 1]) return parts[idx + 1];
    return parts[parts.length - 1] ?? null;
  }
}

const TELEMETRY_TABLES_SQL = `create extension if not exists pgcrypto;

create table if not exists public.uploads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  raw_input text not null,
  created_at timestamptz not null default now()
);

create index if not exists uploads_user_id_idx on public.uploads(user_id);
create index if not exists uploads_project_id_idx on public.uploads(project_id);

alter table public.uploads enable row level security;

create policy "uploads_select_own"
  on public.uploads for select
  using (auth.uid() = user_id);

create policy "uploads_insert_own"
  on public.uploads for insert
  with check (auth.uid() = user_id);

create policy "uploads_delete_own"
  on public.uploads for delete
  using (auth.uid() = user_id);

create table if not exists public.api_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  endpoint text not null,
  model text not null,
  status text not null check (status in ('success', 'error')),
  details text,
  created_at timestamptz not null default now()
);

create index if not exists api_logs_user_id_idx on public.api_logs(user_id);
create index if not exists api_logs_project_id_idx on public.api_logs(project_id);

alter table public.api_logs enable row level security;

create policy "api_logs_select_own"
  on public.api_logs for select
  using (auth.uid() = user_id);

create policy "api_logs_insert_own"
  on public.api_logs for insert
  with check (auth.uid() = user_id);

create policy "api_logs_delete_own"
  on public.api_logs for delete
  using (auth.uid() = user_id);`;

export default function ProjectPage() {
  const params = useParams();
  const router = useRouter();
  const projectId = params?.projectId as string | undefined;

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
  const [reviewMetrics, setReviewMetrics] = useState<ReviewMetrics | null>(null);
  const [reviewsSchemaMissing, setReviewsSchemaMissing] = useState(false);
  const [reviewsError, setReviewsError] = useState<string | null>(null);
  const [tagInputs, setTagInputs] = useState<Record<string, string>>({});
  const [statusFilter, setStatusFilter] = useState<"All" | "Open" | "Pinned" | "Resolved">("All");
  const [tagFilter, setTagFilter] = useState("");
  const [shareEnabled, setShareEnabled] = useState(false);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [shareLoading, setShareLoading] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [shareExpiresAtLocal, setShareExpiresAtLocal] = useState("");
  const [clientName, setClientName] = useState<string | null>(null);
  const [availableClients, setAvailableClients] = useState<ClientOption[]>([]);
  const [selectedClientId, setSelectedClientId] = useState("");
  const [clientUpdateLoading, setClientUpdateLoading] = useState(false);
  const [clientUpdateError, setClientUpdateError] = useState<string | null>(null);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [templateError, setTemplateError] = useState<string | null>(null);
  const [schemaWarnings, setSchemaWarnings] = useState<string[]>([]);

  const setErrorMessage = (message: string | null) => setError(message);
  const addSchemaWarning = useCallback(
    (message: string) =>
      setSchemaWarnings((prev) => (prev.includes(message) ? prev : [...prev, message])),
    [],
  );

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

  const logApiEvent = useCallback(async (
    uid: string,
    pid: string,
    {
      endpoint,
      model,
      status,
      details,
    }: { endpoint: string; model: string; status: "success" | "error"; details?: string },
  ) => {
    const { error: logError } = await supabase.from("api_logs").insert({
      user_id: uid,
      project_id: pid,
      endpoint,
      model,
      status,
      details,
    });

    if (logError && isMissingTelemetrySchemaError(logError, "api_logs")) {
      addSchemaWarning("Missing `api_logs` table: API call metrics are disabled until you create it.");
    }
  }, [addSchemaWarning]);

  const loadMetrics = useCallback(async (pid: string, uid: string) => {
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

      const insightsTotal = insightsRes.count ?? 0;
      const uploadsTotal =
        uploadsRes.error && isMissingTelemetrySchemaError(uploadsRes.error, "uploads")
          ? 0
          : uploadsRes.count ?? 0;
      const apiCallsTotal =
        apiLogsRes.error && isMissingTelemetrySchemaError(apiLogsRes.error, "api_logs")
          ? 0
          : apiLogsRes.count ?? 0;

      if (insightsRes.error) {
        setError(insightsRes.error.message);
        return;
      }
      if (uploadsRes.error && !isMissingTelemetrySchemaError(uploadsRes.error, "uploads")) {
        setError(uploadsRes.error.message);
        return;
      }
      if (apiLogsRes.error && !isMissingTelemetrySchemaError(apiLogsRes.error, "api_logs")) {
        setError(apiLogsRes.error.message);
        return;
      }

      if (uploadsRes.error && isMissingTelemetrySchemaError(uploadsRes.error, "uploads")) {
        addSchemaWarning("Missing `uploads` table: prompt tracking is disabled until you create it.");
      }
      if (apiLogsRes.error && isMissingTelemetrySchemaError(apiLogsRes.error, "api_logs")) {
        addSchemaWarning("Missing `api_logs` table: API call metrics are disabled until you create it.");
      }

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

      if (latestInsightRes.error) {
        setError(latestInsightRes.error.message);
        return;
      }
      if (latestUploadRes.error && !isMissingTelemetrySchemaError(latestUploadRes.error, "uploads")) {
        setError(latestUploadRes.error.message);
        return;
      }
      if (latestApiLogRes.error && !isMissingTelemetrySchemaError(latestApiLogRes.error, "api_logs")) {
        setError(latestApiLogRes.error.message);
        return;
      }
      if (latestUploadRes.error && isMissingTelemetrySchemaError(latestUploadRes.error, "uploads")) {
        addSchemaWarning("Missing `uploads` table: prompt tracking is disabled until you create it.");
      }
      if (latestApiLogRes.error && isMissingTelemetrySchemaError(latestApiLogRes.error, "api_logs")) {
        addSchemaWarning("Missing `api_logs` table: API call metrics are disabled until you create it.");
      }

      const timestamps = [
        latestInsightRes.data?.created_at,
        latestUploadRes.error ? null : latestUploadRes.data?.created_at,
        latestApiLogRes.error ? null : latestApiLogRes.data?.created_at,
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
  }, [addSchemaWarning]);

  const loadReviewMetrics = useCallback(async (pid: string, uid: string) => {
    setReviewsError(null);
    setReviewsSchemaMissing(false);

    try {
      const { data, error: reviewsError } = await supabase
        .from("reviews")
        .select("rating, created_at")
        .eq("user_id", uid)
        .eq("project_id", pid);

      if (reviewsError) {
        if (isMissingReviewsSchemaError(reviewsError)) {
          setReviewsSchemaMissing(true);
          setReviewMetrics(null);
          return;
        }

        setReviewsError(reviewsError.message);
        setReviewMetrics(null);
        return;
      }

      const rows = (data ?? []) as Array<{ rating: unknown; created_at: unknown }>;
      const valid = rows
        .map((row) => ({
          rating: typeof row.rating === "number" ? row.rating : Number(row.rating),
          created_at: typeof row.created_at === "string" ? row.created_at : "",
        }))
        .filter((row) => Number.isFinite(row.rating) && row.rating >= 1 && row.rating <= 5);

      const ratings = valid.map((row) => row.rating) as Array<1 | 2 | 3 | 4 | 5>;

      const total = ratings.length;
      const sum = ratings.reduce((acc, value) => acc + value, 0);
      const avg = total > 0 ? sum / total : 0;

      const distribution = ([1, 2, 3, 4, 5] as const).map((rating) => ({
        rating,
        count: ratings.filter((r) => r === rating).length,
      }));

      setReviewMetrics({
        total,
        avg,
        distribution,
        sentiment: computeSentimentCounts(valid),
        trend: computeMonthlyTrend(valid),
      });
    } catch (err) {
      console.error("Error loading review metrics", err);
      setReviewsError("Failed to load review metrics.");
      setReviewMetrics(null);
    }
  }, []);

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

        const { id } = session.user;
        setUserId(id);

        const { data: clientsData, error: clientsError } = await supabase
          .from("clients")
          .select("id, name")
          .eq("user_id", id)
          .order("name", { ascending: true });

        if (clientsError) {
          console.error("Failed to load clients list", clientsError);
          setAvailableClients([]);
        } else {
          setAvailableClients((clientsData ?? []) as ClientOption[]);
        }

        const { data: projectData, error: projectError } = await supabase
          .from("projects")
          .select("id, name, created_at, share_enabled, share_token, share_expires_at, client_id")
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
          share_expires_at: projectData.share_expires_at ?? null,
          client_id: projectData.client_id ?? null,
        });
        setSelectedClientId(projectData.client_id ?? "");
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
        setShareExpiresAtLocal(toDatetimeLocalValue(projectData.share_expires_at ?? null));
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

        await Promise.all([loadMetrics(projectId, id), loadReviewMetrics(projectId, id)]);
        setLoading(false);
      } catch (err) {
        console.error("Error loading project page", err);
        setErrorMessage("Failed to load project.");
        setLoading(false);
      }
    };

    void init();
  }, [loadMetrics, loadReviewMetrics, projectId, router]);

  const handleGenerateInsight = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setTemplateError(null);
    setSchemaWarnings([]);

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
        console.warn("Failed to insert insight", insertError);
        await logApiEvent(userId, projectId, {
          endpoint: "/api/insights/generate",
          model,
          status: "error",
          details: insertError?.message || "Failed to save insight.",
        });
        setErrorMessage("Failed to save insight.");
        return;
      }

      setInsights((prev) => [data as Insight, ...prev]);
      setPrompt("");

      const { error: uploadError } = await supabase.from("uploads").insert({
        user_id: userId,
        project_id: projectId,
        raw_input: prompt.trim(),
      });
      if (uploadError) {
        if (isMissingTelemetrySchemaError(uploadError, "uploads")) {
          addSchemaWarning("Missing `uploads` table: prompt tracking is disabled until you create it.");
        } else {
          console.warn("Failed to insert upload", uploadError);
        }
      }

      await logApiEvent(userId, projectId, {
        endpoint: "/api/insights/generate",
        model,
        status: "success",
      });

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

  const getAccessToken = async () => {
    const { data, error: sessionError } = await supabase.auth.getSession();
    if (sessionError) {
      throw new Error(sessionError.message);
    }

    const token = data.session?.access_token;
    if (!token) {
      throw new Error("Not authenticated");
    }

    return token;
  };

  const handleToggleShare = async () => {
    if (!project) return;

    setShareError(null);
    setShareLoading(true);
    try {
      const enable = !project.share_enabled;
      let expiresAt: string | null | undefined = undefined;
      if (enable) {
        const iso = datetimeLocalToIso(shareExpiresAtLocal);
        if (shareExpiresAtLocal.trim().length > 0 && !iso) {
          throw new Error("Invalid expiry date.");
        }
        expiresAt = iso;
      }

      const accessToken = await getAccessToken();
      const res = await fetch(`/api/projects/${project.id}/share`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ enable, expiresAt }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        url?: string;
        expiresAt?: string | null;
        disabled?: boolean;
        error?: string;
      };

      if (!res.ok) {
        throw new Error(json.error || "Failed to update sharing.");
      }

      if (!enable) {
        setProject((prev) => (prev ? { ...prev, share_enabled: false } : prev));
        setShareEnabled(false);
        setShareUrl(null);
        return;
      }

      const url = json.url ?? null;
      const token = url ? extractShareToken(url) : null;
      const nextExpiresAt = json.expiresAt ?? null;

      setProject((prev) =>
        prev
          ? {
              ...prev,
              share_enabled: true,
              share_token: token,
              share_expires_at: nextExpiresAt,
            }
          : prev,
      );
      setShareEnabled(true);
      setShareUrl(url);
      setShareExpiresAtLocal(toDatetimeLocalValue(nextExpiresAt));
    } catch (err) {
      console.error("Failed to toggle sharing", err);
      setShareError(err instanceof Error ? err.message : "Failed to update sharing.");
    } finally {
      setShareLoading(false);
    }
  };

  const handleRegenerateShare = async () => {
    if (!project?.share_enabled) return;

    setShareError(null);
    setShareLoading(true);
    try {
      const accessToken = await getAccessToken();
      const res = await fetch(`/api/projects/${project.id}/share`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ enable: true, regenerate: true }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        url?: string;
        expiresAt?: string | null;
        error?: string;
      };

      if (!res.ok) {
        throw new Error(json.error || "Failed to regenerate link.");
      }

      const url = json.url ?? null;
      const token = url ? extractShareToken(url) : null;
      const nextExpiresAt = json.expiresAt ?? null;

      setProject((prev) =>
        prev
          ? {
              ...prev,
              share_enabled: true,
              share_token: token,
              share_expires_at: nextExpiresAt,
            }
          : prev,
      );
      setShareEnabled(true);
      setShareUrl(url);
      setShareExpiresAtLocal(toDatetimeLocalValue(nextExpiresAt));
    } catch (err) {
      console.error("Failed to regenerate share link", err);
      setShareError(err instanceof Error ? err.message : "Failed to regenerate link.");
    } finally {
      setShareLoading(false);
    }
  };

  const handleSaveShareExpiry = async (expiresAt: string | null) => {
    if (!project?.share_enabled) return;

    setShareError(null);
    setShareLoading(true);
    try {
      const accessToken = await getAccessToken();
      const res = await fetch(`/api/projects/${project.id}/share`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ enable: true, expiresAt }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        url?: string;
        expiresAt?: string | null;
        error?: string;
      };

      if (!res.ok) {
        throw new Error(json.error || "Failed to update expiry.");
      }

      const url = json.url ?? null;
      const token = url ? extractShareToken(url) : null;
      const nextExpiresAt = json.expiresAt ?? null;

      setProject((prev) =>
        prev
          ? {
              ...prev,
              share_enabled: true,
              share_token: token,
              share_expires_at: nextExpiresAt,
            }
          : prev,
      );
      setShareUrl(url);
      setShareExpiresAtLocal(toDatetimeLocalValue(nextExpiresAt));
    } catch (err) {
      console.error("Failed to update share expiry", err);
      setShareError(err instanceof Error ? err.message : "Failed to update expiry.");
    } finally {
      setShareLoading(false);
    }
  };

  const handleUpdateProjectClient = async () => {
    if (!project || !userId) return;

    setClientUpdateError(null);
    setClientUpdateLoading(true);

    try {
      const nextClientId = selectedClientId.trim() ? selectedClientId.trim() : null;

      const { data, error: updateError } = await supabase
        .from("projects")
        .update({ client_id: nextClientId })
        .eq("id", project.id)
        .eq("user_id", userId)
        .select("client_id")
        .single();

      if (updateError || !data) {
        console.error("Failed to update project client", updateError);
        setClientUpdateError(updateError?.message || "Failed to update project client.");
        return;
      }

      setProject((prev) => (prev ? { ...prev, client_id: data.client_id ?? null } : prev));

      const nextClientName = nextClientId
        ? availableClients.find((c) => c.id === nextClientId)?.name ?? null
        : null;
      setClientName(nextClientName);
    } catch (err) {
      console.error("Unexpected error updating project client", err);
      setClientUpdateError("Failed to update project client.");
    } finally {
      setClientUpdateLoading(false);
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
          <Link className="btn btn-ghost" href={`/projects/${project.id}/reviews`}>
            Reviews
          </Link>
          <button className="btn btn-ghost" onClick={handleLogout} disabled={saving}>
            Logout
          </button>
        </div>
      </header>

      {schemaWarnings.length > 0 && (
        <section className="card" style={{ marginBottom: "16px" }}>
          <h3 className="app-title" style={{ fontSize: "16px" }}>Database setup</h3>
          <ul style={{ marginTop: 8, paddingLeft: 18 }}>
            {schemaWarnings.map((w) => (
              <li key={w} className="app-subtitle">{w}</li>
            ))}
          </ul>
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
            {TELEMETRY_TABLES_SQL}
          </pre>
        </section>
      )}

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

      <section className="card card-muted" style={{ marginBottom: "16px" }}>
        <h3 className="app-title" style={{ fontSize: "16px" }}>Client</h3>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 8 }}>
          <select
            className="select"
            value={selectedClientId}
            onChange={(e) => setSelectedClientId(e.target.value)}
            disabled={clientUpdateLoading}
          >
            <option value="">No client</option>
            {availableClients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <button
            className="btn btn-ghost"
            type="button"
            onClick={() => void handleUpdateProjectClient()}
            disabled={
              clientUpdateLoading ||
              (selectedClientId || null) === (project.client_id ?? null)
            }
          >
            {clientUpdateLoading ? "Saving..." : "Save"}
          </button>
          <Link className="btn btn-ghost" href="/clients" style={{ padding: "4px 10px" }}>
            Manage clients
          </Link>
          {availableClients.length === 0 && (
            <span className="app-subtitle">No clients yet. Create one first.</span>
          )}
        </div>
        {clientUpdateError && (
          <p className="text-danger" style={{ marginTop: 8 }}>
            {clientUpdateError}
          </p>
        )}
      </section>

      <section className="card card-muted" style={{ marginBottom: "16px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <h3 className="app-title" style={{ fontSize: "16px" }}>Review analytics</h3>
          <Link className="btn btn-ghost" href={`/projects/${project.id}/reviews`} style={{ padding: "4px 10px" }}>
            Manage reviews
          </Link>
        </div>

        {reviewsSchemaMissing ? (
          <p className="app-subtitle" style={{ marginTop: 6 }}>
            Missing <code>reviews</code> table (or required columns). Run <code>supabase/schema.sql</code> or open the Reviews page for setup SQL.
          </p>
        ) : reviewsError ? (
          <p className="text-danger" style={{ marginTop: 6 }}>{reviewsError}</p>
        ) : reviewMetrics ? (
          <>
            <p className="app-subtitle" style={{ marginTop: 6 }}>
              Total reviews: {reviewMetrics.total} | Avg rating: {reviewMetrics.total > 0 ? reviewMetrics.avg.toFixed(2) : "N/A"}
            </p>
            <p className="app-subtitle">
              {reviewMetrics.distribution.map((d) => `${d.rating}★: ${d.count}`).join(" | ")}
            </p>
            <p className="app-subtitle">
              Sentiment: Positive (4-5): {reviewMetrics.sentiment.positive} | Neutral (3): {reviewMetrics.sentiment.neutral} | Negative (1-2):{" "}
              {reviewMetrics.sentiment.negative}
            </p>

            {reviewMetrics.trend.length > 0 && (
              <details style={{ marginTop: 8 }}>
                <summary className="app-subtitle">Trend (by month)</summary>
                {(() => {
                  const maxTrendCount = Math.max(1, ...reviewMetrics.trend.map((p) => p.count));
                  return (
                    <div style={{ marginTop: 10, display: "grid", gap: 6 }}>
                      {reviewMetrics.trend.map((point) => {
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
                  );
                })()}
              </details>
            )}
          </>
        ) : (
          <p className="app-subtitle" style={{ marginTop: 6 }}>Loading review analytics...</p>
        )}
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
          {shareEnabled && (
            <button className="btn btn-ghost" type="button" onClick={() => void handleRegenerateShare()} disabled={shareLoading}>
              Regenerate link
            </button>
          )}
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

        <div style={{ marginTop: 12, display: "grid", gap: 8 }}>
          <label className="field-label" style={{ marginBottom: 0 }}>
            Expires at (optional)
            <input
              className="input"
              type="datetime-local"
              value={shareExpiresAtLocal}
              onChange={(e) => setShareExpiresAtLocal(e.target.value)}
              disabled={!shareEnabled || shareLoading}
            />
          </label>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              className="btn btn-ghost"
              type="button"
              onClick={() => {
                const iso = datetimeLocalToIso(shareExpiresAtLocal);
                if (shareExpiresAtLocal.trim().length > 0 && !iso) {
                  setShareError("Invalid expiry date.");
                  return;
                }
                void handleSaveShareExpiry(iso);
              }}
              disabled={
                !shareEnabled ||
                shareLoading ||
                shareExpiresAtLocal === toDatetimeLocalValue(project.share_expires_at)
              }
            >
              Save expiry
            </button>
            <button
              className="btn btn-ghost"
              type="button"
              onClick={() => void handleSaveShareExpiry(null)}
              disabled={!shareEnabled || shareLoading || !project.share_expires_at}
            >
              Clear expiry
            </button>
            {project.share_expires_at && (
              <span className="app-subtitle" style={{ alignSelf: "center" }}>
                Current: {new Date(project.share_expires_at).toLocaleString()}
              </span>
            )}
          </div>
        </div>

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

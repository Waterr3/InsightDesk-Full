"use client";

import { FormEvent, useEffect, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { useRouter } from "next/navigation";
import Link from "next/link";

type Project = {
  id: string;
  name: string;
  created_at: string;
  client_id: string | null;
};

type Client = {
  id: string;
  name: string;
};

export default function DashboardPage() {
  const router = useRouter();

  const [email, setEmail] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [selectedClientId, setSelectedClientId] = useState<string | null>(null);
  const [filterClientId, setFilterClientId] = useState<string | "">("");

  const [newProjectName, setNewProjectName] = useState("");

  const [loading, setLoading] = useState(true);
  const [projectSaving, setProjectSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function loadProjects(uid: string): Promise<Project[]> {
    const { data, error: projectsError } = await supabase
      .from("projects")
      .select("id, name, created_at, client_id")
      .eq("user_id", uid)
      .order("created_at", { ascending: false });

    if (projectsError) {
      setError(projectsError.message);
      setProjects([]);
      return [];
    }

    const list = data ?? [];
    setProjects(list);
    return list;
  }

  async function loadClients(uid: string): Promise<Client[]> {
    const { data, error: clientsError } = await supabase
      .from("clients")
      .select("id, name")
      .eq("user_id", uid)
      .order("name", { ascending: true });

    if (clientsError) {
      setError(clientsError.message);
      setClients([]);
      return [];
    }

    const list = data ?? [];
    setClients(list);
    if (list.length === 0) {
      setSelectedClientId(null);
    }
    return list;
  }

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

        const { id, email } = session.user;
        setUserId(id);
        setEmail(email ?? null);

        await Promise.all([loadProjects(id), loadClients(id)]);
        setLoading(false);
      } catch (err) {
        console.error("Error initializing dashboard", err);
        setError("Failed to initialize dashboard.");
        setLoading(false);
      }
    };

    init();
  }, [router]);

  const handleCreateProject = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!userId) {
      setError("User not found.");
      return;
    }
    if (!newProjectName.trim()) {
      setError("Project name is required.");
      return;
    }

    setProjectSaving(true);
    const clientValue = selectedClientId ? selectedClientId : null;

    const { data, error: insertError } = await supabase
      .from("projects")
      .insert({
        name: newProjectName.trim(),
        user_id: userId,
        client_id: clientValue,
      })
      .select("id, name, created_at, client_id")
      .single();
    setProjectSaving(false);

    if (insertError || !data) {
      setError(insertError?.message || "Failed to create project.");
      return;
    }

    setProjects((prev) => [data as Project, ...prev]);
    setNewProjectName("");
  };

  const filteredProjects =
    filterClientId === ""
      ? projects
      : projects.filter((p) => (filterClientId ? p.client_id === filterClientId : true));

  const handleDeleteProject = async (id: string) => {
    if (!userId) return;
    if (!window.confirm("Delete this project?")) return;
    const { error: deleteError } = await supabase
      .from("projects")
      .delete()
      .eq("id", id)
      .eq("user_id", userId);

    if (deleteError) {
      setError(deleteError.message);
      return;
    }

    setProjects((prev) => prev.filter((p) => p.id !== id));
  };

  const handleLogout = async () => {
    await supabase.auth.signOut();
    router.push("/auth/login");
  };

  if (loading) {
    return <div className="app-shell">Loading...</div>;
  }

  const clientNameMap = clients.reduce<Record<string, string>>((acc, c) => {
    acc[c.id] = c.name;
    return acc;
  }, {});

  return (
    <div className="app-shell">
      <header className="app-header">
        <div>
          <h1 className="app-title">Dashboard</h1>
          <p className="app-subtitle">Welcome: {email}</p>
        </div>
        <button className="btn btn-ghost" onClick={handleLogout} disabled={projectSaving}>
          Logout
        </button>
      </header>

      <section className="card">
        <h2 className="app-title" style={{ fontSize: "18px" }}>Create new project</h2>
        <form onSubmit={handleCreateProject} style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
          <div>
            <label className="field-label" htmlFor="project-name">Project name</label>
            <input
              id="project-name"
              className="input"
              type="text"
              placeholder="Project name"
              value={newProjectName}
              onChange={(e) => setNewProjectName(e.target.value)}
            />
          </div>
          <div>
            <label className="field-label" htmlFor="project-client">Client</label>
            <select
              id="project-client"
              className="select"
              value={selectedClientId ?? ""}
              onChange={(e) => setSelectedClientId(e.target.value || null)}
              disabled={clients.length === 0}
            >
              <option value="">No client</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          {clients.length === 0 && (
            <p className="app-subtitle">
              No clients - create one first on <Link href="/clients">/clients</Link>
            </p>
          )}
          <button className="btn btn-primary" type="submit" disabled={projectSaving}>
            {projectSaving ? "Creating..." : "Create"}
          </button>
        </form>
      </section>

      <section className="card" style={{ marginTop: "20px" }}>
        <h2 className="app-title" style={{ fontSize: "18px" }}>Your projects</h2>
        <div style={{ margin: "8px 0", display: "flex", gap: "12px", alignItems: "center", flexWrap: "wrap" }}>
          <label className="field-label" style={{ marginBottom: 0 }}>
            Filter by client:
          </label>
          <select className="select" value={filterClientId} onChange={(e) => setFilterClientId(e.target.value)}>
            <option value="">All clients</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        {filteredProjects.length === 0 && <p className="app-subtitle">No projects yet.</p>}
        <ul style={{ listStyle: "none", padding: 0, marginTop: "12px" }}>
          {filteredProjects.map((p) => {
            const clientName = p.client_id ? clientNameMap[p.client_id] ?? "Unknown client" : "No client";
            return (
              <li
                key={p.id}
                className="card-muted"
                style={{
                  borderRadius: "12px",
                  padding: "10px 12px",
                  marginBottom: "10px",
                  display: "flex",
                  alignItems: "center",
                  gap: "10px",
                  flexWrap: "wrap",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <Link href={`/projects/${p.id}`} style={{ fontWeight: "bold", color: "var(--text-main)" }}>
                  {p.name}
                </Link>
                <span style={{ opacity: 0.8 }}>- ({clientName})</span>
                <span style={{ opacity: 0.6, fontSize: "0.85rem" }}>
                  ({new Date(p.created_at).toLocaleString()})
                </span>
                <Link className="btn btn-ghost" href={`/projects/${p.id}/reviews`}>
                  Reviews
                </Link>
                <button className="btn btn-ghost" type="button" onClick={() => void handleDeleteProject(p.id)}>
                  Delete
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      {error && (
        <p style={{ color: "var(--danger)", marginTop: "16px" }}>
          {error}
        </p>
      )}
    </div>
  );
}

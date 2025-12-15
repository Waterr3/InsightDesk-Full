"use client";

import { FormEvent, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabaseClient";

type Client = {
  id: string;
  name: string;
  created_at: string;
  company?: string | null;
  email?: string | null;
  notes?: string | null;
};

const OPTIONAL_CLIENT_COLUMNS = ["company", "email", "notes"] as const;

function isMissingOptionalClientColumnError(message: string | undefined) {
  if (!message) return false;
  return OPTIONAL_CLIENT_COLUMNS.some((col) => {
    if (message.includes(`Could not find the '${col}' column of 'clients'`)) return true;
    if (message.includes(`column clients.${col} does not exist`)) return true;
    return false;
  });
}

export default function ClientsPage() {
  const router = useRouter();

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

      {schemaWarning && (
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
        <h2 className="app-title" style={{ fontSize: 18 }}>
          Your clients
        </h2>

        {clients.length === 0 && <p className="app-subtitle">No clients yet.</p>}

        {clients.length > 0 && (
          <ul style={{ listStyle: "none", padding: 0, marginTop: 12 }}>
            {clients.map((c) => (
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
                <div>
                  <div style={{ fontWeight: 600 }}>{c.name}</div>
                  {supportsClientDetails && (
                    <div className="app-subtitle">
                      {(c.company || "No company") + " • " + (c.email || "No email")}
                    </div>
                  )}
                  <div className="app-subtitle">
                    {new Date(c.created_at).toLocaleString()}
                  </div>
                  {supportsClientDetails && c.notes && (
                    <p style={{ marginTop: 8, whiteSpace: "pre-wrap" }}>{c.notes}</p>
                  )}
                </div>
                <button className="btn btn-ghost" type="button" onClick={() => void handleDeleteClient(c.id)}>
                  Delete
                </button>
              </li>
            ))}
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

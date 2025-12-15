"use client";

import { FormEvent, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { useRouter } from "next/navigation";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    setLoading(true);
    try {
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email,
        password,
      });

      if (signInError) {
        setError(signInError.message);
        return;
      }

      router.push("/dashboard");
    } catch (err) {
      console.error(err);
      setError("Something went wrong. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="app-shell"
      style={{ display: "flex", alignItems: "center", justifyContent: "center", minHeight: "100vh" }}
    >
      <div className="card" style={{ width: "100%", maxWidth: 380 }}>
        <h1 className="app-title" style={{ fontSize: 22, marginBottom: 4 }}>
          Login
        </h1>
        <p className="app-subtitle" style={{ marginBottom: 16 }}>
          Sign in to your workspace.
        </p>

        <form onSubmit={handleLogin}>
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div>
              <label className="field-label">Email</label>
              <input
                className="input"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
            <div>
              <label className="field-label">Password</label>
              <input
                className="input"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>
            {error && <p className="text-danger">{error}</p>}
            <button type="submit" className="btn btn-primary" disabled={loading}>
              {loading ? "Logging in..." : "Login"}
            </button>
          </div>
        </form>

        <p style={{ marginTop: 16, fontSize: "0.9rem", color: "var(--text-dim)" }}>
          Don&apos;t have an account?{" "}
          <button
            type="button"
            className="btn btn-ghost"
            style={{ paddingInline: 8, fontSize: "0.85rem" }}
            onClick={() => router.push("/auth/signup")}
          >
            Create an account
          </button>
        </p>
      </div>
    </div>
  );
}

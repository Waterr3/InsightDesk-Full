"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { supabase } from "@/lib/supabaseClient";

export default function HomePage() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const routeFromSession = async () => {
      try {
        const { data, error: sessionError } = await supabase.auth.getSession();
        if (sessionError) {
          setError(sessionError.message);
          return;
        }

        router.replace(data.session ? "/dashboard" : "/auth/login");
      } catch (err) {
        console.error("Failed to load session", err);
        setError("Failed to load session.");
      }
    };

    void routeFromSession();
  }, [router]);

  if (error) {
    return (
      <div className="app-shell">
        <header className="app-header">
          <div>
            <h1 className="app-title">InsightDesk</h1>
            <p className="app-subtitle">Unable to check your session.</p>
          </div>
        </header>

        <section className="card">
          <p className="text-danger">{error}</p>
          <p className="app-subtitle" style={{ marginTop: 12 }}>
            Try going to <Link href="/auth/login">Login</Link>.
          </p>
        </section>
      </div>
    );
  }

  return <div className="app-shell">Loading...</div>;
}

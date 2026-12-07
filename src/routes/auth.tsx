import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";
import { Home, LoaderCircle, Mail, Lock } from "lucide-react";
import { useHerder } from "@/hooks/useHerder";
import { supabase } from "@/integrations/supabase/client";
import { formatSupabaseError } from "@/lib/records";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export const Route = createFileRoute("/auth")({
  head: () => ({
    meta: [
      { title: "Нэвтрэх — HerdVision" },
      { name: "description", content: "Бүртгэлээрээ нэвтэрч, бэлчээрийн тэмдэглэлээ хадгална уу." },
      { property: "og:title", content: "Нэвтрэх — HerdVision" },
      { property: "og:description", content: "Бүртгэлээрээ нэвтрэх." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: AuthPage,
});

/** Google brand "G" */
function GoogleMark() {
  return (
    <svg aria-hidden="true" width={18} height={18} viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
      <path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z" />
      <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z" />
      <path fill="#FBBC05" d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z" />
      <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z" />
    </svg>
  );
}

function AuthPage() {
  const { user, loading } = useHerder();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [isSignUp, setIsSignUp] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  useEffect(() => {
    if (!loading && user) navigate({ to: "/account" });
  }, [user, loading, navigate]);

  const signInGoogle = async () => {
    setBusy(true);
    setError(null);
    try {
      const { error: err } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: `${window.location.origin}/account`,
        },
      });
      if (err) throw err;
    } catch (e) {
      setError(formatSupabaseError(e));
    } finally {
      setBusy(false);
    }
  };

  const signInAnon = async () => {
    setBusy(true);
    setError(null);
    try {
      const { error: err } = await supabase.auth.signInAnonymously();
      if (err) throw err;
      navigate({ to: "/account" });
    } catch (e) {
      setError(formatSupabaseError(e));
    } finally {
      setBusy(false);
    }
  };

  const handleEmailAuth = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);

    try {
      if (isSignUp) {
        const { error: err, data } = await supabase.auth.signUp({
          email: email.trim(),
          password,
        });
        if (err) throw err;
        if (data.session) {
          navigate({ to: "/account" });
        } else {
          setMessage("Бүртгэл амжилттай үүслээ. Имэйлээ шалгаж баталгаажуулна уу.");
        }
      } else {
        const { error: err } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });
        if (err) throw err;
        navigate({ to: "/account" });
      }
    } catch (err) {
      setError(formatSupabaseError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto flex min-h-[80vh] max-w-md flex-col justify-center px-4 py-10">
      <div className="mb-4">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <Home className="h-3.5 w-3.5" /> Хянах самбар руу буцах
        </Link>
      </div>
      <p className="text-sm font-semibold uppercase tracking-widest text-accent">HerdVision</p>
      <h1 className="mt-1 text-3xl font-semibold">{isSignUp ? "Бүртгүүлэх" : "Нэвтрэх"}</h1>
      <p className="mt-2 text-sm text-muted-foreground">Бэлчээрийн тоо толгойн тэмдэглэлээ хадгалж, хянах.</p>

      {error && <p role="alert" className="mt-4 rounded-lg bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
      {message && <p role="status" className="mt-4 rounded-lg bg-success/15 p-3 text-sm text-success">{message}</p>}

      <form onSubmit={handleEmailAuth} className="mt-6 space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="email">Имэйл хаяг</Label>
          <div className="relative">
            <Mail className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
            <Input
              id="email"
              type="email"
              required
              placeholder="example@mail.com"
              className="pl-9"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="password">Нууц үг</Label>
          <div className="relative">
            <Lock className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
            <Input
              id="password"
              type="password"
              required
              minLength={6}
              placeholder="••••••••"
              className="pl-9"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
        </div>

        <Button type="submit" className="w-full" disabled={busy}>
          {busy ? <LoaderCircle className="h-4 w-4 motion-safe:animate-spin" /> : isSignUp ? "Бүртгүүлэх" : "Нэвтрэх"}
        </Button>
      </form>

      <div className="relative my-6 text-center text-xs text-muted-foreground">
        <span className="bg-background px-2">эсвэл</span>
        <div className="absolute inset-0 -z-10 flex items-center">
          <div className="w-full border-t border-border" />
        </div>
      </div>

      <div className="space-y-2.5">
        <button
          type="button"
          onClick={signInGoogle}
          disabled={busy}
          className="flex h-11 w-full items-center justify-center gap-2.5 rounded-lg border border-[#747775] bg-white px-3 text-sm font-medium text-[#1F1F1F] transition-colors hover:bg-[#f7f7f7] disabled:opacity-60"
        >
          <GoogleMark />
          Google-ээр нэвтрэх
        </button>

        <Button
          type="button"
          variant="outline"
          onClick={signInAnon}
          disabled={busy}
          className="w-full"
        >
          Зочноор үргэлжлүүлэх
        </Button>
      </div>

      <div className="mt-6 text-center text-sm">
        <button
          type="button"
          onClick={() => {
            setIsSignUp(!isSignUp);
            setError(null);
            setMessage(null);
          }}
          className="text-primary hover:underline"
        >
          {isSignUp ? "Бүртгэлтэй бол нэвтрэх" : "Шинэ хэрэглэгч үү? Бүртгүүлэх"}
        </button>
      </div>
    </main>
  );
}

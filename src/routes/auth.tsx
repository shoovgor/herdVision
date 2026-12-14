import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";
import { CheckCircle2, Eye, EyeOff, Home, LoaderCircle, Lock, Mail, ShieldCheck } from "lucide-react";
import { useHerder } from "@/hooks/useHerder";
import { supabase } from "@/integrations/supabase/client";
import { defaultAvatarForUser, formatSupabaseError } from "@/lib/records";
import { validateEmail, validatePassword } from "@/lib/validation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export const Route = createFileRoute("/auth")({
  head: () => ({
    meta: [
      { title: "Системд нэвтрэх — HerdVision" },
      { name: "description", content: "Системд нэвтэрч мал сүргийн тооллого, хувийн бүртгэлээ хадгална уу." },
      { property: "og:title", content: "Системд нэвтрэх — HerdVision" },
      { property: "og:description", content: "Хэрэглэгчийн эрхээр нэвтрэх хэсэг." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: AuthPage,
});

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

const STRENGTH_META: Record<"weak" | "fair" | "strong", { label: string; width: string; color: string }> = {
  weak: { label: "Сул", width: "w-1/3", color: "bg-destructive" },
  fair: { label: "Дунд зэрэг", width: "w-2/3", color: "bg-amber-500" },
  strong: { label: "Найдвартай", width: "w-full", color: "bg-emerald-500" },
};

function AuthPage() {
  const { user, loading } = useHerder();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [isSignUp, setIsSignUp] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [touched, setTouched] = useState<{ email?: boolean; password?: boolean; confirm?: boolean }>({});

  useEffect(() => {
    if (!loading && user) navigate({ to: "/account" });
  }, [user, loading, navigate]);

  const emailErr = validateEmail(email);
  const pwCheck = validatePassword(password, isSignUp);
  const confirmErr =
    isSignUp && confirmPassword !== password
      ? "Баталгаажуулах нууц үг таарахгүй байна."
      : null;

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
    setTouched({ email: true, password: true, confirm: true });
    setError(null);
    setMessage(null);

    if (emailErr) {
      setError(emailErr);
      return;
    }
    if (pwCheck.error) {
      setError(pwCheck.error);
      return;
    }
    if (isSignUp && confirmErr) {
      setError(confirmErr);
      return;
    }

    setBusy(true);
    try {
      const cleanEmail = email.trim().toLowerCase();
      if (isSignUp) {
        const assignedAvatar = defaultAvatarForUser(cleanEmail);
        const { error: err, data } = await supabase.auth.signUp({
          email: cleanEmail,
          password,
          options: {
            data: { herdvision_avatar: assignedAvatar },
          },
        });
        if (err) throw err;
        if (data.session) {
          navigate({ to: "/account" });
        } else {
          setMessage("Бүртгэл амжилттай үүслээ. Цахим шуудангаа шалгаж бүртгэлээ баталгаажуулна уу.");
        }
      } else {
        const { error: err } = await supabase.auth.signInWithPassword({
          email: cleanEmail,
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

  const strengthMeta = STRENGTH_META[pwCheck.strength];

  return (
    <main className="mx-auto flex min-h-[80vh] max-w-md flex-col justify-center px-4 py-10">
      <div className="mb-4">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <Home className="h-3.5 w-3.5" /> Үндсэн цэс рүү буцах
        </Link>
      </div>
      <p className="text-sm font-semibold uppercase tracking-widest text-accent">HerdVision</p>
      <h1 className="mt-1 text-3xl font-semibold">
        {isSignUp ? "Шинэ хэрэглэгчийн бүртгэл" : "Системд нэвтрэх"}
      </h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Мал сүргийн тоо толгой, зүсний хувийн бүртгэлийг найдвартай хадгалж хянах хэсэг.
      </p>

      {error && (
        <p role="alert" className="mt-4 rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="mt-4 rounded-lg bg-success/15 p-3 text-sm text-success">
          {message}
        </p>
      )}

      <form onSubmit={handleEmailAuth} noValidate className="mt-6 space-y-4">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <Label htmlFor="email">Цахим шуудангийн хаяг</Label>
            {email.trim().length > 0 && !emailErr && (
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600">
                <CheckCircle2 className="h-3 w-3" /> Баталгаажсан бүтэц
              </span>
            )}
          </div>
          <div className="relative">
            <Mail className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
            <Input
              id="email"
              type="email"
              required
              autoComplete="email"
              placeholder="ner@domain.mn"
              className="pl-9"
              value={email}
              onBlur={() => setTouched((t) => ({ ...t, email: true }))}
              onChange={(e) => setEmail(e.target.value)}
              aria-invalid={!!(touched.email && emailErr)}
            />
          </div>
          {touched.email && emailErr && <p className="text-xs text-destructive">{emailErr}</p>}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="password">Нууц үг</Label>
          <div className="relative">
            <Lock className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
            <Input
              id="password"
              type={showPassword ? "text" : "password"}
              required
              autoComplete={isSignUp ? "new-password" : "current-password"}
              placeholder="••••••••"
              className="pl-9 pr-10"
              value={password}
              onBlur={() => setTouched((t) => ({ ...t, password: true }))}
              onChange={(e) => setPassword(e.target.value)}
              aria-invalid={!!(touched.password && pwCheck.error)}
            />
            <button
              type="button"
              aria-label={showPassword ? "Нууц үг нуух" : "Нууц үг харах"}
              onClick={() => setShowPassword((s) => !s)}
              className="absolute right-3 top-2.5 text-muted-foreground hover:text-foreground"
            >
              {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
          {isSignUp && password.length > 0 && (
            <div className="space-y-1 pt-0.5">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
                <div className={`h-full transition-all ${strengthMeta.width} ${strengthMeta.color}`} />
              </div>
              <p className="text-[11px] text-muted-foreground">
                Нууцлалын түвшин: <span className="font-semibold text-foreground">{strengthMeta.label}</span> (8+ тэмдэгт, үсэг ба тоо)
              </p>
            </div>
          )}
          {touched.password && pwCheck.error && <p className="text-xs text-destructive">{pwCheck.error}</p>}
        </div>

        {isSignUp && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="confirm-password">Нууц үг баталгаажуулах</Label>
              {confirmPassword.length > 0 && !confirmErr && (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600">
                  <ShieldCheck className="h-3 w-3" /> Таарлаа
                </span>
              )}
            </div>
            <div className="relative">
              <Lock className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
              <Input
                id="confirm-password"
                type={showPassword ? "text" : "password"}
                required
                autoComplete="new-password"
                placeholder="Нууц үгээ давтан оруулна уу"
                className="pl-9"
                value={confirmPassword}
                onBlur={() => setTouched((t) => ({ ...t, confirm: true }))}
                onChange={(e) => setConfirmPassword(e.target.value)}
                aria-invalid={!!(touched.confirm && confirmErr)}
              />
            </div>
            {touched.confirm && confirmErr && <p className="text-xs text-destructive">{confirmErr}</p>}
          </div>
        )}

        <Button type="submit" className="w-full" disabled={busy}>
          {busy ? (
            <LoaderCircle className="h-4 w-4 motion-safe:animate-spin" />
          ) : isSignUp ? (
            "Бүртгэл үүсгэх"
          ) : (
            "Нэвтрэх"
          )}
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
          Google бүртгэлээр нэвтрэх
        </button>

        <Button
          type="button"
          variant="outline"
          onClick={signInAnon}
          disabled={busy}
          className="w-full"
        >
          Туршилтын зочин эрхээр нэвтрэх
        </Button>
      </div>

      <div className="mt-6 text-center text-sm">
        <button
          type="button"
          onClick={() => {
            setIsSignUp(!isSignUp);
            setError(null);
            setMessage(null);
            setTouched({});
          }}
          className="text-primary hover:underline"
        >
          {isSignUp ? "Бүртгэлтэй хэрэглэгч бол энд дарж нэвтэрнэ үү" : "Шинээр бүртгэл үүсгэх"}
        </button>
      </div>
    </main>
  );
}

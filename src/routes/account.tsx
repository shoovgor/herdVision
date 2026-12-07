import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";
import { Home, ImagePlus, LoaderCircle, LogOut, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useHerder } from "@/hooks/useHerder";
import { deleteRecord, formatSupabaseError, listRecords, saveProfile, type PastureRecord } from "@/lib/records";

export const Route = createFileRoute("/account")({
  head: () => ({
    meta: [
      { title: "Миний бүртгэл — HerdVision" },
      { name: "description", content: "Малчны профайл болон хадгалсан бэлчээрийн тэмдэглэлүүд." },
      { property: "og:title", content: "Миний бүртгэл — HerdVision" },
      { property: "og:description", content: "Хадгалсан бэлчээрийн зураг, тоо толгойн тэмдэглэл." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: AccountPage,
});

function AccountPage() {
  const { user, profile, loading, refreshProfile, signOut } = useHerder();
  const navigate = useNavigate();
  const [form, setForm] = useState({ name: "", region: "", phone: "" });
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [records, setRecords] = useState<PastureRecord[] | null>(null);
  const [recordsError, setRecordsError] = useState<string | null>(null);

  useEffect(() => {
    if (!loading && !user) navigate({ to: "/auth" });
  }, [loading, user, navigate]);

  useEffect(() => {
    if (user) {
      setForm({
        name: profile?.name || user.user_metadata?.full_name || user.user_metadata?.name || "",
        region: profile?.region ?? "",
        phone: profile?.phone ?? "",
      });
    }
  }, [user, profile]);

  useEffect(() => {
    if (!user) return;
    listRecords(user.id)
      .then(setRecords)
      .catch((e) => {
        setRecords([]);
        setRecordsError(formatSupabaseError(e));
      });
  }, [user]);

  if (loading || !user) {
    return (
      <main className="flex min-h-[60vh] items-center justify-center">
        <LoaderCircle className="h-6 w-6 text-primary motion-safe:animate-spin" />
      </main>
    );
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMsg(null);
    try {
      await saveProfile(user.id, {
        name: form.name.trim(),
        region: form.region.trim(),
        phone: form.phone.trim(),
      });
      await refreshProfile();
      setMsg({ ok: true, text: "Хадгаллаа." });
    } catch (err) {
      setMsg({ ok: false, text: formatSupabaseError(err) });
    } finally {
      setSaving(false);
    }
  };

  const remove = async (r: PastureRecord) => {
    if (!confirm("Энэ тэмдэглэлийг устгах уу?")) return;
    try {
      await deleteRecord(r.id);
      setRecords((rs) => rs?.filter((x) => x.id !== r.id) ?? null);
    } catch (err) {
      setRecordsError(formatSupabaseError(err));
    }
  };

  return (
    <main className="mx-auto max-w-5xl px-4 py-6 md:px-8 md:py-10">
      <header className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-semibold uppercase tracking-widest text-accent">HerdVision</p>
          <h1 className="mt-1 text-3xl font-semibold md:text-4xl">Миний бүртгэл</h1>
          <p className="mt-1 text-sm text-muted-foreground">{user.email || "Зочин (Нэргүй бүртгэл)"}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" asChild>
            <Link to="/">
              <Home className="h-4 w-4" /> Хянах самбар
            </Link>
          </Button>
          <Button variant="outline" onClick={() => signOut()}>
            <LogOut /> Гарах
          </Button>
        </div>
      </header>
      <div className="grid gap-10 lg:grid-cols-[320px_1fr]">
        <form onSubmit={submit} className="grid content-start gap-4">
          <h2 className="text-lg font-semibold">Малчны мэдээлэл</h2>
          <div className="grid gap-2">
            <Label htmlFor="pname">Нэр</Label>
            <Input
              id="pname"
              required
              maxLength={80}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="region">Аймаг / сум</Label>
            <Input
              id="region"
              maxLength={120}
              value={form.region}
              onChange={(e) => setForm({ ...form, region: e.target.value })}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="phone">Утас</Label>
            <Input
              id="phone"
              type="tel"
              maxLength={30}
              value={form.phone}
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
            />
          </div>
          {msg && <p role="status" className={`text-sm ${msg.ok ? "text-success" : "text-destructive"}`}>{msg.text}</p>}
          <Button type="submit" disabled={saving}>
            {saving && <LoaderCircle className="motion-safe:animate-spin" />}Хадгалах
          </Button>
        </form>
        <section className="min-w-0">
          <div className="mb-4 flex items-center justify-between gap-3">
            <h2 className="text-lg font-semibold">Бэлчээрийн тэмдэглэл</h2>
            <Button size="sm" asChild>
              <Link to="/photo">
                <ImagePlus /> Шинэ зураг
              </Link>
            </Button>
          </div>
          {recordsError && <p role="alert" className="mb-4 rounded-lg bg-destructive/10 p-3 text-sm text-destructive">{recordsError}</p>}
          {records === null ? (
            <LoaderCircle className="h-5 w-5 text-primary motion-safe:animate-spin" />
          ) : records.length === 0 ? (
            <p className="text-sm text-muted-foreground">Хадгалсан тэмдэглэл алга. Зургаар тоолоод «Хадгалах» дарна уу.</p>
          ) : (
            <ul className="grid gap-4 sm:grid-cols-2">
              {records.map((r) => (
                <li key={r.id} className="overflow-hidden rounded-lg border bg-card">
                  {r.photoUrl ? (
                    <a href={r.photoUrl} target="_blank" rel="noopener noreferrer" title="Зургийг томоор харах" className="block overflow-hidden group">
                      <img
                        src={r.photoUrl}
                        alt="Бэлчээрийн зураг"
                        className="aspect-video w-full object-cover transition-transform duration-200 group-hover:scale-105"
                        loading="lazy"
                      />
                    </a>
                  ) : (
                    <div className="flex aspect-video w-full items-center justify-center bg-muted text-sm text-muted-foreground">Зураг хадгалагдаагүй</div>
                  )}
                  <div className="p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-display text-2xl font-semibold tabular-nums">≈ {r.total}</p>
                        <p className="text-xs text-muted-foreground">
                          {new Date(r.createdAt).toLocaleString("mn-MN")} · ойролцоо дүн
                        </p>
                      </div>
                      <Button variant="ghost" size="icon" aria-label="Устгах" onClick={() => remove(r)}>
                        <Trash2 />
                      </Button>
                    </div>
                    <p className="mt-2 text-sm">
                      {r.animals.map((a) => `${a.species} ${a.count}`).join(" · ") || "Мал харагдаагүй"}
                    </p>
                    {r.notes && <p className="mt-1 text-xs text-muted-foreground">{r.notes}</p>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </main>
  );
}

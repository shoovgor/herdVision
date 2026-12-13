import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Fingerprint,
  Home,
  ImagePlus,
  LoaderCircle,
  LogOut,
  Pencil,
  Sparkles,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useHerder } from "@/hooks/useHerder";
import {
  computeCountDropAlert,
  deleteRegisteredAnimal,
  listRegisteredAnimals,
  renameRegisteredAnimal,
  type RegisteredAnimal,
} from "@/lib/herdAnimals";
import {
  deleteRecord,
  formatSupabaseError,
  listRecords,
  saveProfile,
  type PastureRecord,
} from "@/lib/records";
import { SPECIES_LABEL, SPECIES_LIST } from "@/lib/vision/constants";
import type { Species } from "@/lib/vision/types";

export const Route = createFileRoute("/account")({
  head: () => ({
    meta: [
      { title: "Миний бүртгэл — HerdVision" },
      { name: "description", content: "Малчны профайл, мал тус бүрийн зүсний бүртгэл болон бэлчээрийн тэмдэглэлүүд." },
      { property: "og:title", content: "Миний бүртгэл — HerdVision" },
      { property: "og:description", content: "Мал тус бүрийн бүртгэл, дутуу малын сэрэмжлүүлэг ба тоо толгойн тэмдэглэл." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: AccountPage,
});

type AnimalFilter = "all" | "missing" | Species;

function AccountPage() {
  const { user, profile, loading, refreshProfile, signOut } = useHerder();
  const navigate = useNavigate();
  const [form, setForm] = useState({ name: "", region: "", phone: "" });
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [records, setRecords] = useState<PastureRecord[] | null>(null);
  const [recordsError, setRecordsError] = useState<string | null>(null);

  const [animals, setAnimals] = useState<RegisteredAnimal[] | null>(null);
  const [animalFilter, setAnimalFilter] = useState<AnimalFilter>("all");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");

  useEffect(() => {
    if (!loading && !user) navigate({ to: "/auth" });
  }, [loading, user, navigate]);

  useEffect(() => {
    if (user) {
      const meta = user.user_metadata as Record<string, unknown> | undefined;
      const metaName =
        (typeof meta?.["full_name"] === "string" ? meta["full_name"] : "") ||
        (typeof meta?.["name"] === "string" ? meta["name"] : "");
      setForm({
        name: profile?.name || metaName,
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
    listRegisteredAnimals(user.id)
      .then(setAnimals)
      .catch(() => setAnimals([]));
  }, [user]);

  const latestRecord = records?.[0] ?? null;
  const previousRecord = records?.[1] ?? null;

  const latestCountDrop = useMemo(() => {
    if (!latestRecord || !previousRecord) return null;
    return computeCountDropAlert(latestRecord.animals, previousRecord);
  }, [latestRecord, previousRecord]);

  // Registered animals whose `lastSeenAt` is older than the herder's most recent saved count session
  const unseenSinceLatestIds = useMemo(() => {
    const s = new Set<string>();
    if (!animals || !latestRecord) return s;
    const cutoff = latestRecord.createdAt - 5 * 60 * 1000;
    for (const a of animals) {
      if (a.createdAt < cutoff && a.lastSeenAt < cutoff) {
        s.add(a.id);
      }
    }
    return s;
  }, [animals, latestRecord]);

  const filteredAnimals = useMemo(() => {
    if (!animals) return [];
    if (animalFilter === "all") return animals;
    if (animalFilter === "missing") return animals.filter((a) => unseenSinceLatestIds.has(a.id));
    return animals.filter((a) => a.species === animalFilter);
  }, [animals, animalFilter, unseenSinceLatestIds]);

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

  const saveRename = async (animal: RegisteredAnimal) => {
    const clean = editingName.trim();
    setEditingId(null);
    if (!clean || clean === animal.name) return;
    try {
      await renameRegisteredAnimal(user.id, animal.id, clean);
      setAnimals((prev) => prev?.map((a) => (a.id === animal.id ? { ...a, name: clean } : a)) ?? null);
    } catch (err) {
      setRecordsError(formatSupabaseError(err));
    }
  };

  const removeAnimal = async (animal: RegisteredAnimal) => {
    if (!confirm(`«${animal.name}» малыг хувийн бүртгэлээс хасах уу?`)) return;
    try {
      await deleteRegisteredAnimal(user.id, animal.id);
      setAnimals((prev) => prev?.filter((a) => a.id !== animal.id) ?? null);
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

      {/* Missing Livestock Summary Banner */}
      {(latestCountDrop || unseenSinceLatestIds.size > 0) && (
        <div className="mb-8 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-bold text-amber-950 dark:text-amber-100">
              <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" />
              Сүргийн сэрэмжлүүлэг
            </h2>
            <Button size="sm" variant="outline" asChild className="h-8 text-xs">
              <Link to="/photo">Шинэ зургаар тулгах →</Link>
            </Button>
          </div>
          {latestCountDrop && (
            <p className="text-xs font-medium text-amber-900 dark:text-amber-200">
              • Сүүлийн тооллогоор өмнөхөөсөө ({latestCountDrop.previousTotal} → {latestCountDrop.currentTotal}){" "}
              {latestCountDrop.drops.map((d) => `${d.label} −${d.missing}`).join(", ")} дутуу бүртгэгдсэн байна.
            </p>
          )}
          {unseenSinceLatestIds.size > 0 && (
            <p className="text-xs font-medium text-amber-900 dark:text-amber-200">
              • Хувийн бүртгэлтэй <strong>{unseenSinceLatestIds.size}</strong> мал сүүлийн тооллогод харагдаагүй байна.{" "}
              <button
                type="button"
                onClick={() => setAnimalFilter("missing")}
                className="font-semibold underline"
              >
                Харагдаагүй малыг шүүх
              </button>
            </p>
          )}
        </div>
      )}

      <div className="grid gap-10 lg:grid-cols-[300px_1fr]">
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
          {msg && (
            <p role="status" className={`text-sm ${msg.ok ? "text-success" : "text-destructive"}`}>
              {msg.text}
            </p>
          )}
          <Button type="submit" disabled={saving}>
            {saving && <LoaderCircle className="motion-safe:animate-spin" />}Хадгалах
          </Button>
        </form>

        <div className="min-w-0 space-y-10">
          {/* Individual Registered Livestock Section */}
          <section>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Fingerprint className="h-5 w-5 text-primary" />
                <h2 className="text-lg font-semibold">
                  Миний малын хувийн бүртгэл {animals ? `(${animals.length})` : ""}
                </h2>
              </div>
              <Button size="sm" variant="outline" asChild>
                <Link to="/photo">
                  <ImagePlus /> Зургаас мал нэмэх
                </Link>
              </Button>
            </div>

            {animals === null ? (
              <LoaderCircle className="h-5 w-5 text-primary motion-safe:animate-spin" />
            ) : animals.length === 0 ? (
              <div className="rounded-xl border border-dashed bg-card/60 p-5 text-sm text-muted-foreground">
                Одоогоор хувийн бүртгэлд мал хадгалаагүй байна. «Зургаар тоолох» эсвэл «Шууд тоолох» хэсгээс илэрсэн мал тус бүрийг нэг бүрчлэн профайлдаа хадгалснаар дараагийн тооллогод харагдаагүй малыг систем автоматаар мэдэгдэнэ.
              </div>
            ) : (
              <>
                <div className="mb-4 flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setAnimalFilter("all")}
                    className={`rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
                      animalFilter === "all"
                        ? "bg-primary text-primary-foreground"
                        : "bg-secondary text-secondary-foreground"
                    }`}
                  >
                    Бүгд ({animals.length})
                  </button>
                  {unseenSinceLatestIds.size > 0 && (
                    <button
                      type="button"
                      onClick={() => setAnimalFilter("missing")}
                      className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
                        animalFilter === "missing"
                          ? "bg-amber-500 text-slate-950"
                          : "bg-amber-500/15 text-amber-800 dark:text-amber-300"
                      }`}
                    >
                      <AlertTriangle className="h-3 w-3" /> Сүүлд харагдаагүй ({unseenSinceLatestIds.size})
                    </button>
                  )}
                  {SPECIES_LIST.map((sp) => {
                    const cnt = animals.filter((a) => a.species === sp).length;
                    if (cnt === 0) return null;
                    return (
                      <button
                        key={sp}
                        type="button"
                        onClick={() => setAnimalFilter(sp)}
                        className={`rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
                          animalFilter === sp
                            ? "bg-primary text-primary-foreground"
                            : "bg-secondary text-secondary-foreground"
                        }`}
                      >
                        {SPECIES_LABEL[sp]} ({cnt})
                      </button>
                    );
                  })}
                </div>

                <ul className="grid gap-3 sm:grid-cols-2">
                  {filteredAnimals.map((a) => {
                    const isMissing = unseenSinceLatestIds.has(a.id);
                    const isEditing = editingId === a.id;
                    return (
                      <li
                        key={a.id}
                        className={`flex items-center gap-3 rounded-xl border bg-card p-3 shadow-2xs ${
                          isMissing ? "border-amber-500/50 bg-amber-500/5" : ""
                        }`}
                      >
                        {a.cropUrl ? (
                          <img
                            src={a.cropUrl}
                            alt={a.name}
                            className="h-16 w-16 shrink-0 rounded-lg border object-cover"
                            loading="lazy"
                          />
                        ) : (
                          <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg bg-muted text-xs text-muted-foreground">
                            Зураггүй
                          </div>
                        )}

                        <div className="min-w-0 flex-1 space-y-1">
                          {isEditing ? (
                            <div className="flex items-center gap-1">
                              <Input
                                value={editingName}
                                onChange={(e) => setEditingName(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") void saveRename(a);
                                  if (e.key === "Escape") setEditingId(null);
                                }}
                                className="h-7 px-2 text-xs"
                                autoFocus
                              />
                              <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => void saveRename(a)}>
                                <Check className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          ) : (
                            <div className="flex items-center justify-between gap-1">
                              <p className="truncate text-sm font-semibold">{a.name}</p>
                              <div className="flex shrink-0 items-center">
                                <button
                                  type="button"
                                  aria-label="Нэр засах"
                                  onClick={() => {
                                    setEditingId(a.id);
                                    setEditingName(a.name);
                                  }}
                                  className="rounded p-1 text-muted-foreground hover:bg-secondary hover:text-foreground"
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  aria-label="Устгах"
                                  onClick={() => void removeAnimal(a)}
                                  className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </div>
                          )}

                          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                            <span>{SPECIES_LABEL[a.species]}</span>
                            {a.coatLabel && <span>· {a.coatLabel}</span>}
                            {a.embedding && (
                              <span className="inline-flex items-center gap-0.5 rounded bg-primary/10 px-1.5 py-0 text-[10px] font-semibold text-primary">
                                <Sparkles className="h-2.5 w-2.5" /> Gemma Re-ID
                              </span>
                            )}
                          </div>

                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <span
                              className={
                                isMissing
                                  ? "inline-flex items-center gap-1 font-semibold text-amber-700 dark:text-amber-300"
                                  : "inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300"
                              }
                            >
                              {isMissing ? (
                                <>
                                  <AlertTriangle className="h-3 w-3" /> Сүүлд харагдаагүй
                                </>
                              ) : (
                                <>
                                  <CheckCircle2 className="h-3 w-3" /> Бүртгэлтэй ({a.seenCount} удаа)
                                </>
                              )}
                            </span>
                            <span className="text-muted-foreground">
                              {new Date(a.lastSeenAt).toLocaleDateString("mn-MN")}
                            </span>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </section>

          {/* Saved Pasture Count Sessions */}
          <section>
            <div className="mb-4 flex items-center justify-between gap-3">
              <h2 className="text-lg font-semibold">Бэлчээрийн тэмдэглэл</h2>
              <Button size="sm" asChild>
                <Link to="/photo">
                  <ImagePlus /> Шинэ зураг
                </Link>
              </Button>
            </div>
            {recordsError && (
              <p role="alert" className="mb-4 rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
                {recordsError}
              </p>
            )}
            {records === null ? (
              <LoaderCircle className="h-5 w-5 text-primary motion-safe:animate-spin" />
            ) : records.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Хадгалсан тэмдэглэл алга. Зургаар тоолоод «Хадгалах» дарна уу.
              </p>
            ) : (
              <ul className="grid gap-4 sm:grid-cols-2">
                {records.map((r) => (
                  <li key={r.id} className="overflow-hidden rounded-lg border bg-card">
                    {r.photoUrl ? (
                      <a
                        href={r.photoUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Зургийг томоор харах"
                        className="group block overflow-hidden"
                      >
                        <img
                          src={r.photoUrl}
                          alt="Бэлчээрийн зураг"
                          className="aspect-video w-full object-cover transition-transform duration-200 group-hover:scale-105"
                          loading="lazy"
                        />
                      </a>
                    ) : (
                      <div className="flex aspect-video w-full items-center justify-center bg-muted text-sm text-muted-foreground">
                        Зураг хадгалагдаагүй
                      </div>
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
      </div>
    </main>
  );
}

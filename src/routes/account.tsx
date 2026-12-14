import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import {
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  Fingerprint,
  Home,
  ImagePlus,
  LoaderCircle,
  LogOut,
  Pencil,
  ShieldCheck,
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
  compressToDataUrl,
  deleteRecord,
  formatSupabaseError,
  listRecords,
  PRESET_AVATARS,
  resolveUserAvatar,
  saveProfile,
  uploadPasturePhoto,
  type PastureRecord,
} from "@/lib/records";
import {
  LIMITS,
  validateAnimalTag,
  validateHerderName,
  validateMongolianPhone,
  validateRegion,
} from "@/lib/validation";
import { SPECIES_LABEL, SPECIES_LIST } from "@/lib/vision/constants";
import type { Species } from "@/lib/vision/types";

export const Route = createFileRoute("/account")({
  head: () => ({
    meta: [
      { title: "Хэрэглэгчийн бүртгэл — HerdVision" },
      { name: "description", content: "Малчны хувийн мэдээлэл, мал тус бүрийн зүсний бүртгэл болон тооллогын түүх." },
      { property: "og:title", content: "Хэрэглэгчийн бүртгэл — HerdVision" },
      { property: "og:description", content: "Мал тус бүрийн бүртгэл, дутуу малын сэрэмжлүүлэг ба тооллогын түүх." },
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
  const avatarInputRef = useRef<HTMLInputElement>(null);

  const [form, setForm] = useState({ name: "", region: "", phone: "", avatarUrl: "" });
  const [touched, setTouched] = useState<{ name?: boolean; region?: boolean; phone?: boolean }>({});
  const [saving, setSaving] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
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
        avatarUrl: resolveUserAvatar(user.id, profile?.avatarUrl, meta),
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

  const nameErr = validateHerderName(form.name);
  const regionErr = validateRegion(form.region);
  const phoneCheck = validateMongolianPhone(form.phone);

  const handleAvatarUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setMsg({ ok: false, text: "Зөвхөн зургийн файл (JPG, PNG, WebP) сонгоно уу." });
      return;
    }
    if (file.size > LIMITS.MAX_AVATAR_BYTES) {
      setMsg({ ok: false, text: "Профайл зургийн хэмжээ 5 МБ-аас хэтрэхгүй байх шаардлагатай." });
      return;
    }
    setUploadingAvatar(true);
    setMsg(null);
    try {
      const compressedBlobUrl = await compressToDataUrl(file, 256, 0.82);
      const res = await fetch(compressedBlobUrl);
      const blob = await res.blob();
      const uploadedUrl = await uploadPasturePhoto(user.id, blob);
      const nextUrl = uploadedUrl || compressedBlobUrl;
      setForm((f) => ({ ...f, avatarUrl: nextUrl }));
    } catch (err) {
      setMsg({ ok: false, text: formatSupabaseError(err) });
    } finally {
      setUploadingAvatar(false);
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched({ name: true, region: true, phone: true });
    setMsg(null);

    if (nameErr || regionErr || phoneCheck.error) {
      setMsg({
        ok: false,
        text: nameErr ?? regionErr ?? phoneCheck.error ?? "Оруулсан мэдээллээ шалгана уу.",
      });
      return;
    }

    setSaving(true);
    try {
      await saveProfile(user.id, {
        name: form.name.trim(),
        region: form.region.trim(),
        phone: phoneCheck.normalized,
        avatarUrl: form.avatarUrl,
      });
      setForm((f) => ({ ...f, phone: phoneCheck.normalized }));
      await refreshProfile();
      setMsg({ ok: true, text: "Хэрэглэгчийн мэдээлэл амжилттай хадгалагдлаа." });
    } catch (err) {
      setMsg({ ok: false, text: formatSupabaseError(err) });
    } finally {
      setSaving(false);
    }
  };

  const remove = async (r: PastureRecord) => {
    if (!confirm("Энэхүү тооллогын бүртгэлийг устгахдаа итгэлтэй байна уу?")) return;
    try {
      await deleteRecord(r.id);
      setRecords((rs) => rs?.filter((x) => x.id !== r.id) ?? null);
    } catch (err) {
      setRecordsError(formatSupabaseError(err));
    }
  };

  const saveRename = async (animal: RegisteredAnimal) => {
    const tagErr = validateAnimalTag(editingName);
    if (tagErr) {
      setRecordsError(tagErr);
      return;
    }
    const clean = editingName.trim();
    setEditingId(null);
    if (clean === animal.name) return;
    try {
      await renameRegisteredAnimal(user.id, animal.id, clean);
      setAnimals((prev) => prev?.map((a) => (a.id === animal.id ? { ...a, name: clean } : a)) ?? null);
    } catch (err) {
      setRecordsError(formatSupabaseError(err));
    }
  };

  const removeAnimal = async (animal: RegisteredAnimal) => {
    if (!confirm(`«${animal.name}» бүртгэлийг жагсаалтаас хасахдаа итгэлтэй байна уу?`)) return;
    try {
      await deleteRegisteredAnimal(user.id, animal.id);
      setAnimals((prev) => prev?.filter((a) => a.id !== animal.id) ?? null);
    } catch (err) {
      setRecordsError(formatSupabaseError(err));
    }
  };

  return (
    <main className="mx-auto max-w-5xl px-4 py-6 md:px-8 md:py-10">
      <header className="mb-8 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <img
            src={form.avatarUrl || resolveUserAvatar(user.id, profile?.avatarUrl)}
            alt="Хэрэглэгчийн зураг"
            className="h-16 w-16 rounded-full border-2 border-primary/30 object-cover shadow-soft"
          />
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-accent">HerdVision</p>
            <h1 className="mt-0.5 text-2xl font-semibold md:text-3xl">
              {form.name.trim() || "Хэрэглэгчийн бүртгэл"}
            </h1>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {user.email || "Туршилтын зочин бүртгэл"}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" asChild>
            <Link to="/">
              <Home className="h-4 w-4" /> Үндсэн цэс
            </Link>
          </Button>
          <Button variant="outline" onClick={() => signOut()}>
            <LogOut className="h-4 w-4" /> Системээс гарах
          </Button>
        </div>
      </header>

      {/* Missing Livestock Summary Banner */}
      {(latestCountDrop || unseenSinceLatestIds.size > 0) && (
        <div className="mb-8 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-bold text-amber-950 dark:text-amber-100">
              <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" />
              Сүргийн тоо толгой, ирцийн сэрэмжлүүлэг
            </h2>
            <Button size="sm" variant="outline" asChild className="h-8 text-xs">
              <Link to="/photo">Гэрэл зургаар тулгах →</Link>
            </Button>
          </div>
          {latestCountDrop && (
            <p className="text-xs font-medium text-amber-900 dark:text-amber-200">
              • Сүүлийн бүртгэлээр өмнөх тооллогоос ({latestCountDrop.previousTotal} → {latestCountDrop.currentTotal}){" "}
              {latestCountDrop.drops.map((d) => `${d.label} −${d.missing}`).join(", ")} дутуу бүртгэгдсэн байна.
            </p>
          )}
          {unseenSinceLatestIds.size > 0 && (
            <p className="text-xs font-medium text-amber-900 dark:text-amber-200">
              • Хувийн бүртгэлтэй <strong>{unseenSinceLatestIds.size}</strong> толгой мал сүүлийн тооллогод бүртгэгдээгүй байна.{" "}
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

      <div className="grid gap-10 lg:grid-cols-[320px_1fr]">
        <form onSubmit={submit} noValidate className="grid content-start gap-4 rounded-2xl border bg-card p-5 shadow-soft">
          <h2 className="text-base font-semibold">Хувийн мэдээлэл ба зураг</h2>

          {/* Avatar Picker */}
          <div className="space-y-2.5">
            <Label>Профайл зураг сонгох</Label>
            <div className="flex items-center gap-2.5">
              {PRESET_AVATARS.map((av) => {
                const selected = form.avatarUrl === av.url;
                return (
                  <button
                    key={av.id}
                    type="button"
                    title={av.label}
                    onClick={() => setForm((f) => ({ ...f, avatarUrl: av.url }))}
                    className={`relative h-12 w-12 overflow-hidden rounded-full border-2 transition-transform ${
                      selected
                        ? "scale-105 border-primary ring-2 ring-primary/30"
                        : "border-border opacity-80 hover:opacity-100"
                    }`}
                  >
                    <img src={av.url} alt={av.label} className="h-full w-full object-cover" />
                  </button>
                );
              })}

              <button
                type="button"
                disabled={uploadingAvatar}
                onClick={() => avatarInputRef.current?.click()}
                title="Өөрийн зураг оруулах"
                className="flex h-12 w-12 items-center justify-center rounded-full border-2 border-dashed border-border bg-secondary/50 text-muted-foreground transition-colors hover:border-primary hover:text-primary"
              >
                {uploadingAvatar ? (
                  <LoaderCircle className="h-4 w-4 animate-spin" />
                ) : (
                  <Camera className="h-4 w-4" />
                )}
              </button>
              <input
                ref={avatarInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                onChange={handleAvatarUpload}
              />
            </div>
          </div>

          <div className="grid gap-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="pname">Овог, нэр *</Label>
              {form.name.trim().length > 0 && !nameErr && (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600">
                  <ShieldCheck className="h-3 w-3" /> Баталгаажсан
                </span>
              )}
            </div>
            <Input
              id="pname"
              required
              maxLength={80}
              placeholder="Жишээ нь: Б. Дорж"
              value={form.name}
              onBlur={() => setTouched((t) => ({ ...t, name: true }))}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              aria-invalid={!!(touched.name && nameErr)}
            />
            {touched.name && nameErr && <p className="text-xs text-destructive">{nameErr}</p>}
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="region">Аймаг, сум, баг</Label>
            <Input
              id="region"
              maxLength={120}
              placeholder="Жишээ нь: Архангай аймаг, Эрдэнэбулган сум"
              value={form.region}
              onBlur={() => setTouched((t) => ({ ...t, region: true }))}
              onChange={(e) => setForm({ ...form, region: e.target.value })}
              aria-invalid={!!(touched.region && regionErr)}
            />
            {touched.region && regionErr && <p className="text-xs text-destructive">{regionErr}</p>}
          </div>

          <div className="grid gap-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="phone">Утасны дугаар</Label>
              {form.phone.trim().length > 0 && !phoneCheck.error && (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600">
                  <CheckCircle2 className="h-3 w-3" /> {phoneCheck.normalized}
                </span>
              )}
            </div>
            <Input
              id="phone"
              type="tel"
              maxLength={20}
              placeholder="9911-2233"
              value={form.phone}
              onBlur={() => setTouched((t) => ({ ...t, phone: true }))}
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
              aria-invalid={!!(touched.phone && phoneCheck.error)}
            />
            {touched.phone && phoneCheck.error && (
              <p className="text-xs text-destructive">{phoneCheck.error}</p>
            )}
          </div>

          {msg && (
            <p role="status" className={`text-xs font-medium ${msg.ok ? "text-success" : "text-destructive"}`}>
              {msg.text}
            </p>
          )}
          <Button type="submit" disabled={saving || uploadingAvatar}>
            {saving && <LoaderCircle className="motion-safe:animate-spin" />}
            Мэдээлэл хадгалах
          </Button>
        </form>

        <div className="min-w-0 space-y-10">
          {/* Individual Registered Livestock Section */}
          <section>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Fingerprint className="h-5 w-5 text-primary" />
                <h2 className="text-lg font-semibold">
                  Малын хувийн зүсний бүртгэл {animals ? `(${animals.length})` : ""}
                </h2>
              </div>
              <Button size="sm" variant="outline" asChild>
                <Link to="/photo">
                  <ImagePlus /> Гэрэл зургаас мал бүртгэх
                </Link>
              </Button>
            </div>

            {animals === null ? (
              <LoaderCircle className="h-5 w-5 text-primary motion-safe:animate-spin" />
            ) : animals.length === 0 ? (
              <div className="rounded-xl border border-dashed bg-card/60 p-5 text-sm text-muted-foreground">
                Одоогоор малын хувийн бүртгэл үүсээгүй байна. «Гэрэл зургаар тоолох» эсвэл «Шууд / Бичлэгээр тоолох» хэсгээс илэрсэн мал тус бүрийг нэг бүрчлэн бүртгэснээр дараагийн тооллогод дутсан малыг систем автоматаар мэдэгдэнэ.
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
                      <AlertTriangle className="h-3 w-3" /> Сүүлд бүртгэгдээгүй ({unseenSinceLatestIds.size})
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
                                maxLength={60}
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
                                  <AlertTriangle className="h-3 w-3" /> Сүүлд бүртгэгдээгүй
                                </>
                              ) : (
                                <>
                                  <CheckCircle2 className="h-3 w-3" /> Ирц баталгаажсан ({a.seenCount})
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
              <h2 className="text-lg font-semibold">Тооллогын нэгдсэн түүх</h2>
              <Button size="sm" asChild>
                <Link to="/photo">
                  <ImagePlus /> Шинэ тооллого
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
                Хадгалсан тооллогын түүх одоогоор алга байна.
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
                          <p className="font-display text-2xl font-semibold tabular-nums">{r.total} толгой</p>
                          <p className="text-xs text-muted-foreground">
                            {new Date(r.createdAt).toLocaleString("mn-MN")}
                          </p>
                        </div>
                        <Button variant="ghost" size="icon" aria-label="Устгах" onClick={() => remove(r)}>
                          <Trash2 />
                        </Button>
                      </div>
                      <p className="mt-2 text-sm">
                        {r.animals.map((a) => `${a.species}: ${a.count}`).join(" · ") || "Мал бүртгэгдээгүй"}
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

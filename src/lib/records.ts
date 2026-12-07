import type { PastureResult } from "@/lib/pasture/schema";
import { supabase } from "@/integrations/supabase/client";

export type HerderProfile = {
  name: string;
  region: string;
  phone: string;
};

export type PastureRecord = {
  id: string;
  createdAt: number;
  photoUrl: string;
  animals: PastureResult["animals"];
  total: number;
  notes: string;
};

export async function loadProfile(uid: string): Promise<HerderProfile | null> {
  const { data, error } = await supabase
    .from("profiles")
    .select("name, region, phone")
    .eq("id", uid)
    .maybeSingle();

  if (error || !data) return null;
  return {
    name: data.name ?? "",
    region: data.region ?? "",
    phone: data.phone ?? "",
  };
}

export async function saveProfile(uid: string, profile: HerderProfile): Promise<void> {
  const { error } = await supabase.from("profiles").upsert({
    id: uid,
    name: profile.name,
    region: profile.region,
    phone: profile.phone,
    updated_at: new Date().toISOString(),
  });
  if (error) throw error;
}

/**
 * Compress an image file to a lightweight data URL for web storage/thumbnail.
 * Standardizes to JPEG, max 1000px, quality 0.72 (~40-80KB).
 */
export function compressToDataUrl(file: File | Blob, maxWidth = 1000, quality = 0.72): Promise<string> {
  return new Promise((resolve) => {
    if (typeof window === "undefined") {
      resolve("");
      return;
    }
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        let w = img.width;
        let h = img.height;
        if (w > maxWidth) {
          h = Math.round((h * maxWidth) / w);
          w = maxWidth;
        }
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(String(e.target?.result ?? ""));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.onerror = () => resolve(String(e.target?.result ?? ""));
      img.src = String(e.target?.result ?? "");
    };
    reader.onerror = () => resolve("");
    reader.readAsDataURL(file);
  });
}

/**
 * Upload pasture photo to Supabase Storage bucket `pasture_photos`.
 * If bucket is not yet provisioned, seamlessly falls back to compressed data URL.
 */
export async function uploadPasturePhoto(uid: string, file: File | Blob): Promise<string> {
  const fileExt = (file instanceof File && file.name.split(".").pop()) || "jpg";
  const filePath = `${uid}/${Date.now()}_record.${fileExt}`;

  try {
    const { error: uploadError } = await supabase.storage
      .from("pasture_photos")
      .upload(filePath, file, { cacheControl: "3600", upsert: true });

    if (!uploadError) {
      const { data } = supabase.storage.from("pasture_photos").getPublicUrl(filePath);
      if (data?.publicUrl) return data.publicUrl;
    }
  } catch (err) {
    console.warn("Storage upload failed, falling back to data URL:", err);
  }

  // Fallback: Store compressed web image directly so the photo is NEVER lost
  return compressToDataUrl(file);
}

export async function saveRecord(
  uid: string,
  result: PastureResult,
  photoFile?: File | Blob | null,
): Promise<string> {
  const animals = result.animals.filter((a) => a.count > 0);
  const total = animals.reduce((n, a) => n + a.count, 0);

  let photoUrl = "";
  if (photoFile) {
    try {
      photoUrl = await uploadPasturePhoto(uid, photoFile);
    } catch (e) {
      console.warn("Photo upload warning:", e);
    }
  }

  const { data, error } = await supabase
    .from("pasture_records")
    .insert({
      user_id: uid,
      total,
      animals: animals as any,
      notes: result.notes || "",
      photo_url: photoUrl,
    })
    .select("id")
    .single();

  if (error) throw error;
  return data.id;
}

export async function listRecords(uid: string): Promise<PastureRecord[]> {
  const { data, error } = await supabase
    .from("pasture_records")
    .select("*")
    .eq("user_id", uid)
    .order("created_at", { ascending: false })
    .limit(50);

  if (error) throw error;

  return (data || []).map((row) => ({
    id: row.id,
    createdAt: new Date(row.created_at).getTime(),
    photoUrl: row.photo_url || "",
    animals: (row.animals as any) || [],
    total: row.total,
    notes: row.notes || "",
  }));
}

export async function deleteRecord(recordId: string): Promise<void> {
  const { error } = await supabase
    .from("pasture_records")
    .delete()
    .eq("id", recordId);

  if (error) throw error;
}

/** Mongolian user-facing error message formatter */
export function formatSupabaseError(e: unknown): string {
  if (!e) return "Тодорхойгүй алдаа гарлаа.";
  if (typeof e === "string") return e;
  const msg = (e as any)?.message || "";
  if (/invalid login credentials|invalid_grant/i.test(msg)) {
    return "Имэйл эсвэл нууц үг буруу байна.";
  }
  if (/user already registered/i.test(msg)) {
    return "Энэ имэйл хаягаар бүртгэл үүссэн байна.";
  }
  if (/unsupported provider|provider is not enabled/i.test(msg)) {
    return "Сонгосон нэвтрэх хэлбэр Supabase тохиргоон дээр идэвхжээгүй байна.";
  }
  if (/network|fetch/i.test(msg)) {
    return "Сүлжээний алдаа. Интернэт холболтоо шалгана уу.";
  }
  if (/JWT|session|expired/i.test(msg)) {
    return "Таны холболт дууссан байна. Дахин нэвтэрнэ үү.";
  }
  return msg || "Алдаа гарлаа. Дахин оролдоно уу.";
}

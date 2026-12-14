/**
 * Centralized input validation, verification, and sanitization helpers
 * with formal Mongolian user-facing messages.
 */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/;
const LETTER_RE = /[A-Za-zА-Яа-яЁёӨөҮү]/;
const TWO_LETTERS_RE = /(?:.*[A-Za-zА-Яа-яЁёӨөҮү]){2,}/;
const DIGIT_RE = /\d/;
const MN_PHONE_RE = /^(?:\+?976)?([5-9]\d{7})$/;
const VIDEO_EXT_RE = /\.(mp4|mov|webm|m4v|ogv|avi|mkv)$/i;
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export const LIMITS = {
  MAX_NOTES_LEN: 500,
  MAX_ANIMAL_COUNT: 10000,
  MAX_VIDEO_BYTES: 250 * 1024 * 1024,
  MAX_AVATAR_BYTES: 5 * 1024 * 1024,
  MIN_IMAGE_DIMENSION: 80,
} as const;

export function stripControlChars(raw: string): string {
  return raw.replace(CONTROL_CHARS_RE, "");
}

export function validateEmail(raw: string): string | null {
  const clean = raw.trim();
  if (!clean) return "Цахим шуудангийн хаягаа оруулна уу.";
  if (clean.length > 120 || !EMAIL_RE.test(clean)) {
    return "Цахим шуудангийн хаягийн бүтэц буруу байна (жишээ нь: ner@domain.mn).";
  }
  return null;
}

export function validatePassword(
  password: string,
  isSignUp: boolean,
): { error: string | null; strength: "weak" | "fair" | "strong" } {
  const hasLetter = LETTER_RE.test(password);
  const hasDigit = DIGIT_RE.test(password);
  const hasSymbolOrUpper = /[^A-Za-z0-9]/.test(password) || /[A-ZА-ЯЁӨҮ]/.test(password);

  let strength: "weak" | "fair" | "strong" = "weak";
  if (password.length >= 10 && hasLetter && hasDigit && hasSymbolOrUpper) {
    strength = "strong";
  } else if (password.length >= 8 && hasLetter && hasDigit) {
    strength = "fair";
  }

  if (!password) {
    return { error: "Нууц үгээ оруулна уу.", strength };
  }
  if (!isSignUp) {
    if (password.length < 6) {
      return { error: "Нууц үг хамгийн багадаа 6 тэмдэгтээс бүрдэнэ.", strength };
    }
    return { error: null, strength };
  }

  if (password.length < 8 || !hasLetter || !hasDigit) {
    return {
      error: "Шинэ нууц үг хамгийн багадаа 8 тэмдэгт байх бөгөөд үсэг болон тоо агуулсан байх шаардлагатай.",
      strength,
    };
  }
  return { error: null, strength };
}

export function validateHerderName(raw: string): string | null {
  const clean = stripControlChars(raw).trim();
  if (!clean) return "Овог, нэрээ оруулна уу.";
  if (clean.length < 2 || clean.length > 80) {
    return "Овог, нэр 2–80 тэмдэгтийн урттай байх шаардлагатай.";
  }
  if (!TWO_LETTERS_RE.test(clean)) {
    return "Овог, нэр доод тал нь 2 үсэг агуулсан байх шаардлагатай.";
  }
  return null;
}

export function validateRegion(raw: string): string | null {
  const clean = stripControlChars(raw).trim();
  if (!clean) return null;
  if (clean.length < 2 || clean.length > 120) {
    return "Аймаг, сумын мэдээллийг 2–120 тэмдэгтэд багтаан оруулна уу.";
  }
  if (!TWO_LETTERS_RE.test(clean)) {
    return "Аймаг, сумын нэрийг үсгээр зөв бичиж оруулна уу.";
  }
  return null;
}

export function validateMongolianPhone(raw: string): {
  error: string | null;
  normalized: string;
} {
  const trimmed = stripControlChars(raw).trim();
  if (!trimmed) return { error: null, normalized: "" };
  const compact = trimmed.replace(/[\s\-().]/g, "");
  const match = MN_PHONE_RE.exec(compact);
  if (!match || !match[1]) {
    return {
      error: "Утасны дугаарыг Монгол Улсын 8 оронтой дугаараар (жишээ нь: 9911-2233) оруулна уу.",
      normalized: trimmed,
    };
  }
  const eight = match[1];
  return {
    error: null,
    normalized: `${eight.slice(0, 4)}-${eight.slice(4)}`,
  };
}

export function validateServiceUrl(raw: string): string | null {
  const clean = raw.trim();
  if (!clean) return null;
  if (/\s/.test(clean)) {
    return "Серверийн хаяг дотор хоосон зай орох ёсгүй.";
  }
  const withProto = /^https?:\/\//i.test(clean)
    ? clean
    : /^(localhost|127\.0\.0\.1)(:|\/|$)/i.test(clean)
      ? `http://${clean}`
      : `https://${clean}`;

  let parsed: URL;
  try {
    parsed = new URL(withProto);
  } catch {
    return "Серверийн URL хаягийн бүтэц буруу байна (жишээ нь: https://xxxx.ngrok-free.dev).";
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "Зөвхөн http:// эсвэл https:// протоколтой хаяг оруулна уу.";
  }
  if (!parsed.hostname || (!parsed.hostname.includes(".") && parsed.hostname !== "localhost")) {
    return "Серверийн домэйн нэр буруу байна.";
  }
  if (
    typeof window !== "undefined" &&
    window.location.protocol === "https:" &&
    parsed.protocol === "http:" &&
    parsed.hostname !== "localhost" &&
    parsed.hostname !== "127.0.0.1"
  ) {
    return "HTTPS хамгаалалттай орчинд зөвхөн https:// эхлэлтэй серверийн хаяг ашиглана уу.";
  }
  return null;
}

export function validateVideoFile(file: { name: string; size: number; type: string }): string | null {
  if (!file.size || file.size <= 0) {
    return "Сонгосон бичлэгийн файл хоосон байна.";
  }
  if (file.size > LIMITS.MAX_VIDEO_BYTES) {
    return "Бичлэгийн файлын хэмжээ 250 МБ-аас хэтрэхгүй байх шаардлагатай.";
  }
  const okType = file.type.startsWith("video/") || VIDEO_EXT_RE.test(file.name);
  if (!okType) {
    return "Зөвхөн бичлэгийн файл (MP4, MOV, WebM) сонгоно уу.";
  }
  return null;
}

export function validateManualCount(raw: string): {
  error: string | null;
  value: number | null;
} {
  const clean = raw.trim();
  if (!clean) return { error: null, value: null };
  if (!/^\d+$/.test(clean)) {
    return {
      error: "Малын тоог зөвхөн эерэг бүхэл тоогоор оруулна уу.",
      value: null,
    };
  }
  const num = Number(clean);
  if (!Number.isSafeInteger(num) || num < 0 || num > LIMITS.MAX_ANIMAL_COUNT) {
    return {
      error: `Малын тоо 0–${LIMITS.MAX_ANIMAL_COUNT.toLocaleString()} хооронд байх шаардлагатай.`,
      value: null,
    };
  }
  return { error: null, value: num };
}

export function validateAnimalTag(raw: string): string | null {
  const clean = stripControlChars(raw).trim();
  if (!clean) return "Малын нэр эсвэл зүсийг оруулна уу.";
  if (clean.length > 60) return "Малын нэр 60 тэмдэгтээс хэтрэхгүй байх шаардлагатай.";
  return null;
}

export function sanitizeNotes(raw: string, maxLen: number = LIMITS.MAX_NOTES_LEN): string {
  return stripControlChars(raw).slice(0, maxLen);
}

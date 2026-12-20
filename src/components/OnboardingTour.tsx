import { useRouterState } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, Check, HelpCircle, Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

export const TOUR_KEY_PREFIX = "herdvision.tour.v2.";
export const TOUR_OPEN_EVENT = "herdvision:open-tour";

export type TourScope = "dashboard" | "stream" | "photo" | "account" | "auth";

export interface TourStep {
  selector: string;
  title: string;
  description: string;
  padding?: number;
}

export interface SpotlightRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface CalloutPlacement {
  left: number;
  top?: number;
  bottom?: number;
  width: number;
  arrowSide: "top" | "bottom" | "none";
  arrowLeft: number;
}

export function tourStorageKey(scope: TourScope): string {
  return `${TOUR_KEY_PREFIX}${scope}`;
}

/** Dispatches a global event to open the interactive spotlight guide for the active screen. */
export function openOnboardingTour(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(TOUR_OPEN_EVENT));
}

export function resolveTourScope(pathname: string, searchStr: string): TourScope {
  if (pathname.startsWith("/auth")) return "auth";
  if (pathname.startsWith("/photo")) return "photo";
  if (pathname.startsWith("/account")) return "account";
  if (pathname === "/" && /(?:^|[?&])view=stream(?:&|$)/.test(searchStr)) return "stream";
  return "dashboard";
}

export function computeCalloutPlacement(
  spot: SpotlightRect | null,
  viewportW: number,
  viewportH: number,
  cardHeightEst = 220,
): CalloutPlacement {
  const width = Math.max(260, Math.min(372, viewportW - 24));
  if (!spot) {
    return {
      left: Math.round((viewportW - width) * 0.5),
      top: Math.max(20, Math.round((viewportH - cardHeightEst) * 0.5)),
      width,
      arrowSide: "none",
      arrowLeft: Math.round(width * 0.5),
    };
  }

  const spotBottom = spot.top + spot.height;
  const spotCenterX = spot.left + spot.width * 0.5;
  const left = Math.round(Math.max(12, Math.min(viewportW - width - 12, spotCenterX - width * 0.5)));
  const arrowLeft = Math.round(Math.max(26, Math.min(width - 26, spotCenterX - left)));

  const spaceBelow = viewportH - spotBottom;
  const spaceAbove = spot.top;

  if (spaceBelow >= cardHeightEst + 20) {
    return { left, top: Math.round(spotBottom + 14), width, arrowSide: "top", arrowLeft };
  }
  if (spaceAbove >= cardHeightEst + 20) {
    return {
      left,
      bottom: Math.round(viewportH - spot.top + 14),
      width,
      arrowSide: "bottom",
      arrowLeft,
    };
  }
  return { left, bottom: 14, width, arrowSide: "none", arrowLeft };
}

const TOUR_STEPS: Record<TourScope, TourStep[]> = {
  dashboard: [
    {
      selector: '[data-tour="home-stream-card"]',
      title: "Камер ба бичлэгээр тоолох",
      description:
        "Утасны камераар шууд бичих эсвэл бэлэн бичлэг оруулж малаа автоматаар тоолно.",
      padding: 8,
    },
    {
      selector: '[data-tour="home-stream-open"]',
      title: "Тооллого эхлүүлэх",
      description:
        "Энд дарж камер асаах болон бичлэг оруулах цонх руу шилжинэ.",
      padding: 6,
    },
    {
      selector: '[data-tour="home-stream-example"]',
      title: "Жишээгээр турших",
      description:
        "Бэлэн жишээн дээр систем хэрхэн тоолдгийг туршиж үзнэ.",
      padding: 6,
    },
    {
      selector: '[data-tour="home-photo-card"]',
      title: "Зургаар тоолох",
      description:
        "Мал сүргийнхээ зургийг оруулж бог, бодоор нь ялган тоолж, зүсээр нь бүртгэнэ.",
      padding: 8,
    },
    {
      selector: '[data-tour="nav-menu"]',
      title: "Үндсэн цэс",
      description:
        "Хянах самбар, камер болон зургаар тоолох хэсэг рүү эндээс шилжинэ.",
      padding: 6,
    },
    {
      selector: '[data-tour="nav-user"]',
      title: "Миний бүртгэл",
      description:
        "Нэвтэрч орсноор тооллогын түүх болон зүсээр бүртгэсэн малаа эндээс харна.",
      padding: 6,
    },
    {
      selector: '[data-tour="nav-help"]',
      title: "Заавар харах",
      description:
        "Аль ч хуудсан дээр энэ товчийг дарж тайлбар зааврыг дахин нээж харна уу.",
      padding: 6,
    },
  ],
  stream: [
    {
      selector: '[data-tour="stream-sources"]',
      title: "Тоолох хэлбэр сонгох",
      description:
        "Камер асаах, утсан дээрх бичлэгээ оруулах эсвэл жишээ үзэх горимоо эндээс сонгоно.",
      padding: 6,
    },
    {
      selector: '[data-tour="stream-engine"]',
      title: "Тооцоолох горим",
      description:
        "«Төхөөрөмж дээр» горим нь нэмэлт сервер шаардахгүйгээр утас, компьютер дээр шууд ажиллана.",
      padding: 6,
    },
    {
      selector: '[data-tour="stream-stage"]',
      title: "Тоолох шар шугам",
      description:
        "Шар шугамын хоёр үзүүрийг зөөж тааруулна. Шугам давсан мал бүр давхардахгүй нэг удаа тоологдоно.",
      padding: 6,
    },
    {
      selector: '[data-tour="stream-toolbar"]',
      title: "Тоолох тохиргоо",
      description:
        "Хөдөлгөөнтэй цувааг «Шугамаар», тогтуун сүргийг «Талбайгаар» тоолно. Мөн эндээс чиглэл солих болон бог малыг нэгтгэж харж болно.",
      padding: 6,
    },
    {
      selector: '[data-tour="stream-controls"]',
      title: "Нийт дүн ба хадгалах",
      description:
        "Тоологдсон малын тоо энд шууд гарна. Дууссаны дараа «Дуусгах» дарж бүртгэлдээ хадгална уу.",
      padding: 8,
    },
    {
      selector: '[data-tour="stream-advanced"]',
      title: "Нэмэлт тохиргоо",
      description:
        "Гаднын сервер холбох эсвэл хоёр камер зэрэг ашиглах бол эндээс тохируулна.",
      padding: 6,
    },
  ],
  photo: [
    {
      selector: '[data-tour="photo-dropzone"]',
      title: "Зураг оруулах",
      description:
        "Тоолох зургаа энд дарж сонгох эсвэл чирж оруулна уу.",
      padding: 8,
    },
    {
      selector: '[data-tour="photo-actions"]',
      title: "Зургаас тоолох",
      description:
        "Тоолох товчийг дарж зураг дээрх малыг автоматаар илрүүлнэ.",
      padding: 6,
    },
    {
      selector: '[data-tour="photo-markers"]',
      title: "Тэмдэглэгээ шалгах ба засах",
      description:
        "Илэрсэн малыг цэг эсвэл хүрээгээр харах ба орхигдсон мал байвал «+ Мал нэмэх» дарж тэмдэглэнэ.",
      padding: 6,
    },
    {
      selector: '[data-tour="photo-reid"]',
      title: "Зүсээр бүртгэх",
      description:
        "Мал тус бүрийг зүсээр нь бүртгэлдээ хадгалж, өмнөх тооллогоос дутсан мал байгаа эсэхийг тулгана.",
      padding: 6,
    },
    {
      selector: '[data-tour="photo-summary"]',
      title: "Дүн шалгах ба хадгалах",
      description:
        "Төрөл тус бүрийн тоо болон нийт дүн энд гарна. Шаардлагатай бол тоог засаад «Тэмдэглэл хадгалах» дарна уу.",
      padding: 8,
    },
    {
      selector: '[data-tour="photo-switch-live"]',
      title: "Камер, бичлэг рүү шилжих",
      description:
        "Камер эсвэл бичлэгээр тоолох бол энэ товчоор шууд очно.",
      padding: 6,
    },
  ],
  account: [
    {
      selector: '[data-tour="account-header"]',
      title: "Хэрэглэгчийн хэсэг",
      description:
        "Таны нэр, зураг болон бүртгэлээс гарах товч энд байрлана.",
      padding: 8,
    },
    {
      selector: '[data-tour="account-alerts"]',
      title: "Дутуу малын мэдээлэл",
      description:
        "Сүүлийн тооллогоор малын тоо буурсан эсвэл бүртгэлтэй мал харагдаагүй бол энд мэдэгдэнэ.",
      padding: 8,
    },
    {
      selector: '[data-tour="account-profile-form"]',
      title: "Хувийн мэдээлэл",
      description:
        "Хэрэглэгчийн зургаа сонгож, овог нэр, аймаг сум, утасны дугаараа оруулаад хадгална уу.",
      padding: 8,
    },
    {
      selector: '[data-tour="account-roster"]',
      title: "Зүсээр бүртгэсэн мал",
      description:
        "Зураг болон бичлэгээс хадгалсан мал тус бүрийн зүс, зураг энд харагдана. Нэрийг нь засах эсвэл төрлөөр нь шүүж харж болно.",
      padding: 8,
    },
    {
      selector: '[data-tour="account-history"]',
      title: "Тооллогын түүх",
      description:
        "Өмнөх бүх тооллогын дүн, огноо, тэмдэглэл болон хадгалсан зургуудаа эндээс эргэн харна.",
      padding: 8,
    },
  ],
  auth: [
    {
      selector: '[data-tour="auth-form"]',
      title: "Бүртгэлээр нэвтрэх",
      description:
        "И-мэйл хаяг, нууц үгээ оруулж нэвтрэх эсвэл шинээр бүртгэл үүсгэнэ үү.",
      padding: 8,
    },
    {
      selector: '[data-tour="auth-quick"]',
      title: "Хялбар нэвтрэх",
      description:
        "Google хаягаараа шууд орох эсвэл бүртгүүлэлгүйгээр зочин эрхээр туршиж үзэх боломжтой.",
      padding: 8,
    },
  ],
};

function queryVisibleSteps(scope: TourScope): TourStep[] {
  if (typeof document === "undefined") return [];
  return TOUR_STEPS[scope].filter((s) => {
    const el = document.querySelector(s.selector);
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
}

export function OnboardingTour() {
  const { pathname, searchStr } = useRouterState({
    select: (s) => ({ pathname: s.location.pathname, searchStr: s.location.searchStr }),
  });

  const scope = useMemo(() => resolveTourScope(pathname, searchStr), [pathname, searchStr]);
  const [open, setOpen] = useState(false);
  const [activeScope, setActiveScope] = useState<TourScope>(scope);
  const [activeSteps, setActiveSteps] = useState<TourStep[]>([]);
  const [stepIdx, setStepIdx] = useState(0);
  const [spot, setSpot] = useState<SpotlightRect | null>(null);
  const [viewport, setViewport] = useState({ w: 1024, h: 768 });
  const prevRouteKey = useRef(`${pathname}?${searchStr}`);

  const startTourForCurrentScope = useCallback(() => {
    if (typeof window === "undefined") return;
    const available = queryVisibleSteps(scope);
    if (available.length === 0) return;
    setViewport({ w: window.innerWidth, h: window.innerHeight });
    setActiveScope(scope);
    setActiveSteps(available);
    setStepIdx(0);
    setOpen(true);
  }, [scope]);

  const finishTour = useCallback(() => {
    setOpen(false);
    try {
      localStorage.setItem(tourStorageKey(activeScope), "done");
    } catch {
      /* ignore private mode storage errors */
    }
  }, [activeScope]);

  // Close current tour cleanly on route transitions before checking the new page's first-visit tour
  useEffect(() => {
    const key = `${pathname}?${searchStr}`;
    if (prevRouteKey.current !== key) {
      prevRouteKey.current = key;
      if (open) setOpen(false);
    }
  }, [pathname, searchStr, open]);

  // Auto-open on the user's first visit to each main screen (dashboard, stream, photo, account)
  useEffect(() => {
    if (typeof window === "undefined" || scope === "auth") return;
    let seen = false;
    try {
      seen = localStorage.getItem(tourStorageKey(scope)) === "done";
    } catch {
      seen = false;
    }
    if (seen) return;

    let cancelled = false;
    let attempts = 0;
    let timer = 0;

    const tryLaunch = () => {
      if (cancelled) return;
      const available = queryVisibleSteps(scope);
      if (available.length > 0) {
        setViewport({ w: window.innerWidth, h: window.innerHeight });
        setActiveScope(scope);
        setActiveSteps(available);
        setStepIdx(0);
        setOpen(true);
        return;
      }
      if (++attempts < 8) {
        timer = window.setTimeout(tryLaunch, 350);
      }
    };

    timer = window.setTimeout(tryLaunch, 420);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [scope]);

  // Listen for manual "Заавар" button clicks from the navbar or page headers
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handler = () => startTourForCurrentScope();
    window.addEventListener(TOUR_OPEN_EVENT, handler);
    return () => window.removeEventListener(TOUR_OPEN_EVENT, handler);
  }, [startTourForCurrentScope]);

  const currentStep = open ? activeSteps[stepIdx] : undefined;

  // Scroll target into view & track its bounding box smoothly across resize/scroll
  useEffect(() => {
    if (!open || !currentStep || typeof window === "undefined") return;

    const el = document.querySelector(currentStep.selector);
    if (!el) {
      setSpot(null);
      return;
    }

    const pad = currentStep.padding ?? 8;
    const measure = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      setViewport((prev) => (prev.w === vw && prev.h === vh ? prev : { w: vw, h: vh }));
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) {
        setSpot(null);
        return;
      }
      setSpot({
        top: Math.max(4, r.top - pad),
        left: Math.max(4, r.left - pad),
        width: Math.min(vw - 8, r.width + pad * 2),
        height: Math.min(vh - 8, r.height + pad * 2),
      });
    };

    const initialRect = el.getBoundingClientRect();
    const outOfComfortZone = initialRect.top < 64 || initialRect.bottom > window.innerHeight - 64;
    if (outOfComfortZone && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
    }
    measure();

    let raf = 0;
    const t0 = performance.now();
    const settle = (now: number) => {
      measure();
      if (now - t0 < 450) {
        raf = window.requestAnimationFrame(settle);
      }
    };
    raf = window.requestAnimationFrame(settle);

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);

    return () => {
      window.cancelAnimationFrame(raf);
      ro?.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [open, currentStep]);

  // Keyboard navigation (Right = Next, Left = Back, Escape = Skip)
  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        finishTour();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        if (stepIdx + 1 < activeSteps.length) setStepIdx((i) => i + 1);
        else finishTour();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (stepIdx > 0) setStepIdx((i) => i - 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, stepIdx, activeSteps.length, finishTour]);

  if (!open || !currentStep) return null;

  const isFirst = stepIdx === 0;
  const isLast = stepIdx === activeSteps.length - 1;
  const placement = computeCalloutPlacement(spot, viewport.w, viewport.h);

  return (
    <div
      className="fixed inset-0 z-50"
      role="dialog"
      aria-modal="true"
      aria-label="Хэрэглэх заавар"
    >
      {/* Click shield so background buttons aren't accidentally triggered mid-tour */}
      <div className="fixed inset-0" onClick={finishTour} aria-hidden="true" />

      {/* Full-screen dimmed veil with smooth rounded spotlight cutout around the highlighted item */}
      {spot ? (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed rounded-2xl ring-2 ring-amber-400 transition-all duration-300 ease-out"
          style={{
            top: `${spot.top}px`,
            left: `${spot.left}px`,
            width: `${spot.width}px`,
            height: `${spot.height}px`,
            boxShadow: "0 0 0 9999px rgba(8, 22, 15, 0.74), 0 0 28px rgba(251, 191, 36, 0.45)",
          }}
        />
      ) : (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 bg-black/70 transition-opacity"
        />
      )}

      {/* Floating Callout Card */}
      <div
        className="fixed z-10 rounded-2xl border border-primary/25 bg-card p-4 text-card-foreground shadow-2xl transition-all duration-300 ease-out sm:p-5"
        style={{
          left: `${placement.left}px`,
          width: `${placement.width}px`,
          ...(placement.top !== undefined ? { top: `${placement.top}px` } : {}),
          ...(placement.bottom !== undefined ? { bottom: `${placement.bottom}px` } : {}),
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {placement.arrowSide === "top" && (
          <span
            aria-hidden="true"
            className="absolute -top-2 h-3.5 w-3.5 -translate-x-1/2 rotate-45 border-l border-t border-primary/25 bg-card"
            style={{ left: `${placement.arrowLeft}px` }}
          />
        )}
        {placement.arrowSide === "bottom" && (
          <span
            aria-hidden="true"
            className="absolute -bottom-2 h-3.5 w-3.5 -translate-x-1/2 rotate-45 border-b border-r border-primary/25 bg-card"
            style={{ left: `${placement.arrowLeft}px` }}
          />
        )}

        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-primary/12 px-2.5 py-0.5 text-xs font-bold text-primary">
            <Sparkles className="h-3.5 w-3.5" />
            Заавар {stepIdx + 1} / {activeSteps.length}
          </span>
          <button
            type="button"
            onClick={finishTour}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            aria-label="Заавар хаах"
          >
            Алгасах <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <h3 className="mt-3 text-base font-bold leading-snug text-foreground sm:text-lg">
          {currentStep.title}
        </h3>
        <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
          {currentStep.description}
        </p>

        {/* Step dots + Back / Next buttons */}
        <div className="mt-4 flex items-center justify-between gap-2 border-t pt-3">
          <div className="flex items-center gap-1.5" aria-hidden="true">
            {activeSteps.map((_, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => setStepIdx(idx)}
                className={`h-2 rounded-full transition-all ${
                  idx === stepIdx ? "w-5 bg-primary" : "w-2 bg-muted-foreground/30 hover:bg-muted-foreground/60"
                }`}
              />
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            {!isFirst && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
                className="h-9 px-2.5 text-xs font-semibold"
              >
                <ArrowLeft className="h-3.5 w-3.5" /> Өмнөх
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              onClick={() => {
                if (isLast) finishTour();
                else setStepIdx((i) => i + 1);
              }}
              className="h-9 px-3.5 text-xs font-semibold"
            >
              {isLast ? (
                <>
                  Ойлголоо <Check className="h-3.5 w-3.5" />
                </>
              ) : (
                <>
                  Дараах <ArrowRight className="h-3.5 w-3.5" />
                </>
              )}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function TourTriggerButton() {
  return (
    <button
      type="button"
      data-tour="nav-help"
      onClick={openOnboardingTour}
      title="Энэ хуудасны зааврыг харах"
      className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-primary/25 bg-primary/5 px-2 py-1.5 text-xs font-semibold text-primary transition-colors hover:bg-primary/15 sm:px-2.5"
    >
      <HelpCircle className="h-3.5 w-3.5 shrink-0" />
      <span className="hidden min-[520px]:inline">Заавар</span>
    </button>
  );
}

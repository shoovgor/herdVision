import { useRouterState } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, Check, HelpCircle, Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

export const TOUR_STORAGE_KEY = "herdvision.onboarding.v1";
export const TOUR_OPEN_EVENT = "herdvision:open-tour";

export type TourScope = "dashboard" | "stream" | "photo" | "account";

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

/** Dispatches a global event to open the interactive spotlight guide for the active screen. */
export function openOnboardingTour(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(TOUR_OPEN_EVENT));
}

export function resolveTourScope(pathname: string, searchStr: string): TourScope | null {
  if (pathname.startsWith("/auth")) return null;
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
      title: "Камер болон бичлэгээр тоолох",
      description:
        "Утасны камераар хашааны хаалга, гол гатлах, бэлчээрийн замд яваа малаа шууд харах эсвэл утсан дээрх бичлэгээ оруулж нэгбүрчлэн тоолно.",
      padding: 8,
    },
    {
      selector: '[data-tour="home-stream-open"]',
      title: "Камер ба бичлэг нээх",
      description:
        "Энэ товчийг дарж утасны камер асаах болон утсан дээрх малын бичлэгээ оруулж тоолох хэсэг рүү орно.",
      padding: 6,
    },
    {
      selector: '[data-tour="home-stream-example"]',
      title: "Жишээ сүрэг дээр турших",
      description:
        "Гадаа гаралгүйгээр систем мал сүргийг шугамаар хэрхэн тоолдгийг бэлэн хөдөлгөөнт жишээн дээр энд дарж туршиж үзээрэй.",
      padding: 6,
    },
    {
      selector: '[data-tour="home-photo-card"]',
      title: "Гэрэл зургаар тоолох",
      description:
        "Бэлчээрт байгаа олон малын зургийг дарж оруулахад бог, бод малыг ялган тоолж, мал бүрийн зүсийг таньж бүртгэнэ.",
      padding: 8,
    },
    {
      selector: '[data-tour="nav-menu"]',
      title: "Үндсэн цэсээр шилжих",
      description:
        "Дэлгэцийн дээд хэсгийн энэ цэсээр аль ч хуудаснаас үндсэн самбар, камер эсвэл зургаар тоолох горим руу хялбар шилжинэ.",
      padding: 6,
    },
    {
      selector: '[data-tour="nav-user"]',
      title: "Хувийн бүртгэл ба сэрэмжлүүлэг",
      description:
        "Энд нэвтэрснээр өдөр бүрийн тооллогын түүх, мал бүрийн зүсний бүртгэл болон сүргээс дутсан малын сэрэмжлүүлгийг хянана.",
      padding: 6,
    },
    {
      selector: '[data-tour="nav-help"]',
      title: "Зааврыг дахин нээх",
      description:
        "Хэзээ ч эргэлзсэн үедээ энэ «Заавар» товчийг дарж тухайн хуудасны алхамчилсан тайлбарыг дахин харж болно.",
      padding: 6,
    },
  ],
  stream: [
    {
      selector: '[data-tour="stream-sources"]',
      title: "Камер эсвэл бичлэг сонгох",
      description:
        "Утасны камераа шууд асаах, утсан дээрх бичлэгээ оруулах эсвэл жишээ сүрэг дээр турших эсэхээ эндээс сонгоно.",
      padding: 6,
    },
    {
      selector: '[data-tour="stream-stage"]',
      title: "Шар тоолох шугамыг тааруулах",
      description:
        "Дэлгэц дээрх шар шугамын хоёр дугуй үзүүрийг хуруугаараа чирж хашааны хаалга эсвэл малын замд байрлуулна. Шугам давсан мал бүр нэг удаа тоологдоно.",
      padding: 6,
    },
    {
      selector: '[data-tour="stream-toolbar"]',
      title: "Тоолох арга ба тохиргоо",
      description:
        "Цувж яваа малыг «Шугамаар», нэг дор бэлчиж буй сүргийг «Талбайгаар» тоолно. Мөн чиглэл солих болон хонь, ямааг «Бог мал» болгон нэгтгэж болно.",
      padding: 6,
    },
    {
      selector: '[data-tour="stream-controls"]',
      title: "Тооллогын дүн ба хадгалах",
      description:
        "Энд тоологдсон малын тоо шууд харагдана. Тоолж дуусмагц «Дуусгах» товчийг дарж дүнгээ хувийн бүртгэлдээ хадгалаарай.",
      padding: 8,
    },
  ],
  photo: [
    {
      selector: '[data-tour="photo-dropzone"]',
      title: "Бэлчээрийн зураг оруулах",
      description:
        "Энд дарж утас эсвэл компьютер дээрх мал сүргийнхээ гэрэл зургийг сонгож оруулна.",
      padding: 8,
    },
    {
      selector: '[data-tour="photo-summary"]',
      title: "Автомат тооллого ба хадгалалт",
      description:
        "Зураг оруулаад тоолох товч дарахад бог, бод малын тоо энд гарна. Шаардлагатай бол «+ / −» товчоор засаад «Тэмдэглэл хадгалах» дарна.",
      padding: 8,
    },
    {
      selector: '[data-tour="nav-help"]',
      title: "Заавар товч",
      description:
        "Хэзээ ч тусламж хэрэгтэй үед энэ «Заавар» товчийг дарж тайлбарыг дахин харж болно.",
      padding: 6,
    },
  ],
  account: [
    {
      selector: '[data-tour="nav-menu"]',
      title: "Шинэ тооллого эхлүүлэх",
      description:
        "Дээд цэснээс «Камер / Бичлэг» эсвэл «Гэрэл зургаар» горимыг сонгож шинэ тооллого хийнэ.",
      padding: 6,
    },
    {
      selector: '[data-tour="nav-help"]',
      title: "Хуудас бүрийн заавар",
      description:
        "Тоолох хуудас бүр дээр энэ товчийг дарж алхамчилсан тайлбарыг харж болно.",
      padding: 6,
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
  const [activeSteps, setActiveSteps] = useState<TourStep[]>([]);
  const [stepIdx, setStepIdx] = useState(0);
  const [spot, setSpot] = useState<SpotlightRect | null>(null);
  const [viewport, setViewport] = useState({ w: 1024, h: 768 });
  const prevRouteKey = useRef(`${pathname}?${searchStr}`);

  const startTourForCurrentScope = useCallback(() => {
    if (!scope || typeof window === "undefined") return;
    const available = queryVisibleSteps(scope);
    if (available.length === 0) return;
    setViewport({ w: window.innerWidth, h: window.innerHeight });
    setActiveSteps(available);
    setStepIdx(0);
    setOpen(true);
  }, [scope]);

  const finishTour = useCallback(() => {
    setOpen(false);
    try {
      localStorage.setItem(TOUR_STORAGE_KEY, "done");
    } catch {
      /* ignore private mode storage errors */
    }
  }, []);

  // Auto-open on the user's very first visit to HerdVision
  useEffect(() => {
    if (!scope || typeof window === "undefined") return;
    let seen = false;
    try {
      seen = localStorage.getItem(TOUR_STORAGE_KEY) === "done";
    } catch {
      seen = false;
    }
    if (seen) return;

    const timer = window.setTimeout(() => {
      const available = queryVisibleSteps(scope);
      if (available.length > 0) {
        setViewport({ w: window.innerWidth, h: window.innerHeight });
        setActiveSteps(available);
        setStepIdx(0);
        setOpen(true);
      }
    }, 450);

    return () => window.clearTimeout(timer);
  }, [scope]);

  // Listen for manual "Заавар" button clicks from the navbar
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handler = () => startTourForCurrentScope();
    window.addEventListener(TOUR_OPEN_EVENT, handler);
    return () => window.removeEventListener(TOUR_OPEN_EVENT, handler);
  }, [startTourForCurrentScope]);

  // Close tour cleanly if route changes mid-walkthrough
  useEffect(() => {
    const key = `${pathname}?${searchStr}`;
    if (prevRouteKey.current !== key) {
      prevRouteKey.current = key;
      if (open) setOpen(false);
    }
  }, [pathname, searchStr, open]);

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

    // Track smooth scroll animation for ~420ms so spotlight glides right onto target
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

  // Keyboard navigation (Right / Enter = Next, Left = Back, Escape = Skip)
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
      aria-label="Системийн танилцуулга заавар"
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

      {/* Floating Herder-Friendly Callout Card */}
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
      title="Хуудасны заавар харах"
      className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-primary/25 bg-primary/5 px-2 py-1.5 text-xs font-semibold text-primary transition-colors hover:bg-primary/15 sm:px-2.5"
    >
      <HelpCircle className="h-3.5 w-3.5 shrink-0" />
      <span className="hidden lg:inline">Заавар</span>
    </button>
  );
}

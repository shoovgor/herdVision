import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  useRouterState,
  HeadContent,
  Scripts,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Camera, Home, ImagePlus, LogIn } from "lucide-react";

import appCss from "../styles.css?url";
import { OnboardingTour, TourTriggerButton } from "@/components/OnboardingTour";
import { HerderProvider, useHerder } from "@/hooks/useHerder";
import { resolveUserAvatar } from "@/lib/records";

function AccountBar() {
  const { user, profile, loading } = useHerder();
  const { pathname, searchStr } = useRouterState({
    select: (s) => ({ pathname: s.location.pathname, searchStr: s.location.searchStr }),
  });

  const isStreamView = pathname === "/" && /(?:^|[?&])view=stream(?:&|$)/.test(searchStr);
  const isDashboard = pathname === "/" && !isStreamView;

  const meta = user?.user_metadata as Record<string, unknown> | undefined;
  const metaFullName =
    (typeof meta?.["full_name"] === "string" ? meta["full_name"] : "") ||
    (typeof meta?.["name"] === "string" ? meta["name"] : "");
  const displayName = profile?.name?.trim() || metaFullName || user?.email?.split("@")[0] || "Зочин";
  const avatarSrc = resolveUserAvatar(user?.id, profile?.avatarUrl, meta);

  return (
    <nav className="sticky top-0 z-30 border-b bg-card/90 text-sm backdrop-blur-md">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 px-3 py-2.5 sm:gap-3 sm:px-6 md:px-8">
        <Link
          to="/"
          search={{}}
          className="flex shrink-0 items-center gap-2 font-semibold text-foreground transition-colors hover:text-primary"
          title="HerdVision — Хянах самбар"
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Home className="h-4 w-4" />
          </span>
          <span className="hidden tracking-tight min-[420px]:inline">HerdVision</span>
        </Link>

        {/* Primary Navigation Menu */}
        <div className="flex min-w-0 items-center gap-1 sm:gap-1.5">
          <div data-tour="nav-menu" className="flex items-center gap-1 sm:gap-1.5">
            <Link
              to="/"
              search={{}}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-semibold transition-colors sm:px-2.5 ${
                isDashboard
                  ? "bg-primary/10 text-primary"
                  : "text-muted-foreground hover:bg-secondary hover:text-foreground"
              }`}
            >
              <Home className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden md:inline">Хянах самбар</span>
              <span className="md:hidden">Самбар</span>
            </Link>

            <Link
              to="/"
              search={{ view: "stream" }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-semibold transition-colors sm:px-2.5 ${
                isStreamView
                  ? "bg-primary/10 text-primary"
                  : "text-muted-foreground hover:bg-secondary hover:text-foreground"
              }`}
            >
              <Camera className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden sm:inline">Камер / Бичлэг</span>
              <span className="sm:hidden">Шууд</span>
            </Link>

            <Link
              to="/photo"
              className={`inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-semibold transition-colors sm:px-2.5 ${
                pathname.startsWith("/photo")
                  ? "bg-primary/10 text-primary"
                  : "text-muted-foreground hover:bg-secondary hover:text-foreground"
              }`}
            >
              <ImagePlus className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden sm:inline">Гэрэл зургаар</span>
              <span className="sm:hidden">Зураг</span>
            </Link>
          </div>

          <TourTriggerButton />

          <span className="mx-0.5 h-4 w-px shrink-0 bg-border sm:mx-1" />

          {loading ? (
            <span data-tour="nav-user" className="px-2 text-xs text-muted-foreground">…</span>
          ) : user ? (
            <Link
              to="/account"
              data-tour="nav-user"
              className={`inline-flex items-center gap-2 rounded-full border py-1 pl-1 pr-1.5 text-xs font-semibold transition-colors sm:pr-3 ${
                pathname.startsWith("/account")
                  ? "border-primary bg-primary/10 text-primary"
                  : "bg-background hover:border-primary/40"
              }`}
              title={displayName}
            >
              <img
                src={avatarSrc}
                alt={displayName}
                className="h-6 w-6 shrink-0 rounded-full border border-border object-cover"
              />
              <span className="hidden max-w-[110px] truncate sm:inline">{displayName}</span>
            </Link>
          ) : (
            <Link
              to="/auth"
              data-tour="nav-user"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-primary px-2.5 py-1.5 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90 sm:px-3"
            >
              <LogIn className="h-3.5 w-3.5" />
              <span className="hidden min-[380px]:inline">Нэвтрэх</span>
            </Link>
          )}
        </div>
      </div>
    </nav>
  );
}

function NotFoundComponent() {
  return (
    <div className="flex min-h-[75vh] items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">Хуудас олдсонгүй</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Таны хандсан хаяг устгагдсан эсвэл шилжсэн байна. Үндсэн цэс рүү буцна уу.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Үндсэн цэс рүү буцах
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: ErrorComponentProps) {
  console.error(error);
  const router = useRouter();
  return (
    <div className="flex min-h-[75vh] items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          Хуудсыг ачаалахад алдаа гарлаа
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Системийн түр саатал гарлаа. Хуудсаа дахин ачаалах эсвэл үндсэн цэс рүү шилжинэ үү.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              router.invalidate();
              reset();
            }}
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Дахин ачаалах
          </button>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Үндсэн цэс
          </a>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "HerdVision — Малын тоо толгойн ухаалаг бүртгэлийн систем" },
      { name: "description", content: "Малын тоо толгойг камераар, бичлэгээр болон гэрэл зургаар тоолж бүртгэх ухаалаг систем." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [
      {
        rel: "stylesheet",
        href: appCss,
      },
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "stylesheet", href: "https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;600;700&family=Unbounded:wght@500;600;700&display=swap" },
      { rel: "icon", href: "/favicon.ico", type: "image/x-icon" },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="mn">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();

  return (
    <QueryClientProvider client={queryClient}>
      <HerderProvider>
        <AccountBar />
        <Outlet />
        <OnboardingTour />
      </HerderProvider>
    </QueryClientProvider>
  );
}

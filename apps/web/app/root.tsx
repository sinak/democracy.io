import { useEffect, useState } from "react";
import {
  isRouteErrorResponse,
  Link,
  useLocation,
  useMatches,
  useRouteLoaderData,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
} from "react-router";

import type { Route } from "./+types/root";
import { Page } from "~/components/site";
import "./app.css";
import "./fonts.css";
import publicSansLatin from "./fonts/public-sans-normal-latin.woff2?url";
import sourceSerifLatin from "./fonts/source-serif-4-normal-latin.woff2?url";
import { env } from "~/lib/config.server";
import { hasReports } from "~/lib/reports.server";
import { getUser } from "~/lib/auth.server";
import { EARLY_ERROR_SCRIPT, installErrorReporter, reportError } from "~/lib/report-error";
import { startSentry } from "~/lib/diag-client";
import { sentryBrowserConfig } from "~/lib/sentry.server";
import { measurementId } from "~/lib/visits.server";
import { createVisits } from "~/lib/visits";
import { FeedbackButton } from "~/components/feedback-button";
import { useNonce } from "~/components/nonce";
import { EmbedFrame, useEmbed } from "~/components/embed";
import { embedStartHref, readEmbed } from "~/lib/embed";
import { HYDRATION_URL_SCRIPT } from "~/lib/hydration-url";
import { LEGACY_URL_SCRIPT } from "~/lib/legacy-urls";
import { clearPageProblem, installFeedbackContext, notePageChange, notePageProblem, openFeedback } from "~/lib/feedback-context";

export async function loader({ request }: Route.LoaderArgs) {
  const sentry = sentryBrowserConfig(env);
  // The address this page was served from, for link-preview tags (lib/og/meta.ts siteOrigin): their
  // share images then come from this same deployment (production, staging or a PR preview).
  const site = new URL(request.url).origin;
  // Embedded pages never act as (or reveal) a signed-in visitor.
  if (readEmbed(new URL(request.url).searchParams)) return { user: null, sentry, site, visits: false };
  const [user, reports] = await Promise.all([
    getUser(env.DB, request).catch(() => null),
    hasReports(env.DB).catch(() => false),
  ]);
  // Only whether someone is signed in reaches every page; never the email.
  return { reports, user: user ? { signedIn: true } : null, sentry, site, visits: !!measurementId(request, env) };
}

export function Layout({ children }: { children: React.ReactNode }) {
  // Embedded forms stay light whatever the device's setting: app.css keys dark mode off this attribute.
  const { pathname, search } = useLocation();
  const embedOptions = readEmbed(search);
  const embed = pathname === "/embed" || Boolean(embedOptions);
  // Fonts are self-hosted (app/fonts.css). Preloading the two upright latin files lets them arrive
  // with the page instead of after the CSS, so text rarely paints in a fallback first. Embeds that
  // chose system or serif fonts use neither file, and "sans" skips the serif.
  const font = embedOptions?.font ?? "site";
  const preloadSans = font === "site" || font === "sans";
  const preloadSerif = font === "site";
  const root = useRouteLoaderData<typeof loader>("root");
  // Public settings for the browser's error reporting (lib/diag-client.ts); absent when Sentry is off.
  const sentry = root?.sentry;
  // The script removes both attributes, so suppress the warning and keep props stable to avoid restoring them.
  const [initial] = useState(() => ({ url: pathname + search, origin: root?.site }));
  // Inline scripts carry the response's CSP nonce (lib/csp.ts); only the server knows it, and browsers
  // hide it from the DOM, so hydration is told not to compare it.
  const nonce = useNonce();
  return (
    <html lang="en" className="scroll-smooth" data-embed={embed ? "" : undefined}>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        {/* iPhones link numbers that look like phone numbers while the page loads, such as the ZIP code 02109-9998.
            React then rebuilds the page and drops what was typed (error 418). Our own tel: links still work. */}
        <meta name="format-detection" content="telephone=no" />
        {/* First: makes the address match this page before anything reads it (lib/hydration-url.ts). */}
        <script
          nonce={nonce}
          data-url={initial.url}
          data-origin={initial.origin}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: HYDRATION_URL_SCRIPT }}
        />
        {/* Handle legacy links, missing TextEncoderStream and stale imports before hydration. */}
        <script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: LEGACY_URL_SCRIPT }} />
        {/* Holds errors from before our code runs, for lib/report-error.ts. */}
        <script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: EARLY_ERROR_SCRIPT }} />
        {embed ? (
          <meta name="theme-color" content="#ffffff" />
        ) : (
          <>
            <meta name="theme-color" media="(prefers-color-scheme: light)" content="#ffffff" />
            <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#17171a" />
          </>
        )}
        {preloadSans && <link rel="preload" href={publicSansLatin} as="font" type="font/woff2" crossOrigin="anonymous" />}
        {preloadSerif && <link rel="preload" href={sourceSerifLatin} as="font" type="font/woff2" crossOrigin="anonymous" />}
        {sentry && <meta name="dio-sentry" content={JSON.stringify(sentry)} />}
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <ScrollRestoration nonce={nonce} />
        <Scripts nonce={nonce} />
      </body>
    </html>
  );
}

/** Starts the error reporter and the Feedback button's record of recent steps (once, in the browser). */
function useReporting() {
  const { pathname } = useLocation();
  useEffect(() => {
    // Already listening since report-error.ts loaded (and so is Sentry, lib/diag-client.ts); this is a no-op kept for clarity.
    const stopErrors = installErrorReporter();
    const stopContext = installFeedbackContext();
    // Sentry's SDK loads once the browser is idle after hydration (or at once on an error).
    startSentry();
    return () => {
      stopErrors();
      stopContext();
    };
  }, []);
  useEffect(() => notePageChange(pathname), [pathname]);
}

// A 404 can delay App's first mount until after navigation.
const landingPath = typeof window === "undefined" ? "" : window.location.pathname;

// Keep the last public referrer and any block for the whole document, even
// when the root error boundary replaces App and later hands back to it.
let visits: ReturnType<typeof createVisits> | undefined;

function useVisits(enabled: boolean) {
  const { pathname, search } = useLocation();
  // A campaign can change moderation status at the same URL.
  const loaderData = useMatches().at(-1)?.loaderData;
  useEffect(() => {
    if (!enabled) return visits?.leave(pathname);
    // Read the committed title and skip StrictMode's discarded first effect.
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      if (document.querySelector("[data-visit-skip]")) return visits?.leave(pathname);
      const campaign = document.querySelector("[data-visit-campaign]")?.getAttribute("data-visit-campaign");
      visits ??= createVisits(landingPath);
      visits.view(pathname, search, loaderData != null, campaign);
    });
    return () => { cancelled = true; };
  }, [enabled, pathname, search, loaderData]);
}

export default function App({ loaderData }: Route.ComponentProps) {
  useReporting();
  useVisits(loaderData.visits);
  // An embedded form has no Feedback button: it would float over the host site's page.
  const embed = useEmbed();
  return (
    <>
      <Outlet />
      {!embed && <FeedbackButton />}
    </>
  );
}

/** Root has no title of its own; this only shows when a route error falls back to the root boundary. */
export function meta({ error }: Route.MetaArgs) {
  if (!error) return [];
  const notFound = isRouteErrorResponse(error) && error.status === 404;
  return [{ title: `${notFound ? "Page not found" : "Something went wrong"} · Democracy.io` }];
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  const notFound = isRouteErrorResponse(error) && error.status === 404;
  const { pathname, search } = useLocation();
  const embed = useEmbed();
  useReporting();
  // Back can land on a blocked campaign while this boundary is already mounted.
  useEffect(() => visits?.leave(pathname), [pathname]);
  // Thrown errors and server errors (5xx) are logged; other 4xx pages aren't.
  const logged = !isRouteErrorResponse(error) || error.status >= 500;
  useEffect(() => {
    if (!isRouteErrorResponse(error)) reportError(error);
    // The Feedback button turns into "Report a problem" on an error page (not on a 404), until it goes away.
    if (notFound) return;
    notePageProblem({ logged });
    return clearPageProblem;
  }, [error, notFound, logged]);
  let message = "Something went wrong";
  let details = "An unexpected error occurred.";
  let stack: string | undefined;

  if (isRouteErrorResponse(error)) {
    message = error.status === 404 ? "Page not found" : "Error";
    details =
      error.status === 404
        ? "We couldn't find that page. It may have moved, or the legislator may no longer be in office."
        : error.statusText || details;
  } else if (import.meta.env.DEV && error && error instanceof Error) {
    details = error.message;
    stack = error.stack;
  }

  if (embed) {
    return (
      <EmbedFrame options={embed}>
        <main className="capitol-top rounded-[8px] border border-line px-5 pb-6 [&>:first-child]:mt-4">
          <h1 className="font-display text-2xl font-semibold">{message}</h1>
          <p className="mt-2 text-[15.5px] text-body">{details}</p>
          <p className="mt-4">
            <a href={embedStartHref(embed, Object.fromEntries(new URLSearchParams(search)))}>Start again</a>
          </p>
        </main>
      </EmbedFrame>
    );
  }

  return (
    <Page>
      <main className="mx-auto max-w-2xl px-6 pt-12 pb-20">
        <h1 className="font-display text-4xl font-bold">{message}</h1>
        <p className="mt-4 text-lg text-body">{details}</p>
        <p className="mt-6 flex flex-wrap gap-x-5 gap-y-2">
          <a href="/">Write to Congress</a>
          <a href="/legislators">Find your legislators</a>
          <a href="/campaigns">Browse campaigns</a>
        </p>
        {!notFound && (
          <p className="mt-6 text-[15px] text-muted">
            {logged ? "We log errors like this automatically. If you can tell us what you were doing, " : "If this looks wrong, "}
            <Link
              to={`/feedback?kind=problem&from=${encodeURIComponent(pathname)}`}
              reloadDocument
              onClick={(e) => {
                // With JavaScript running, the Feedback panel opens right here instead.
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                if (openFeedback("problem")) e.preventDefault();
              }}
            >
              report the problem
            </Link>
            .
          </p>
        )}
        {stack && (
          <pre className="w-full overflow-x-auto p-4">
            <code>{stack}</code>
          </pre>
        )}
      </main>
      <FeedbackButton />
    </Page>
  );
}

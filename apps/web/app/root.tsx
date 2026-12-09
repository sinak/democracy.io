import { useEffect } from "react";
import {
  isRouteErrorResponse,
  Link,
  useLocation,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
} from "react-router";

import type { Route } from "./+types/root";
import { Page } from "~/components/site";
import "./app.css";
import { env } from "~/lib/config.server";
import { getUser } from "~/lib/auth.server";
import { installErrorReporter, reportError } from "~/lib/report-error";

export async function loader({ request }: Route.LoaderArgs) {
  const user = await getUser(env.DB, request).catch(() => null);
  // Only whether someone is signed in reaches every page; never the email.
  return { user: user ? { signedIn: true } : null };
}

export const links: Route.LinksFunction = () => [
  { rel: "preconnect", href: "https://fonts.googleapis.com" },
  {
    rel: "preconnect",
    href: "https://fonts.gstatic.com",
    crossOrigin: "anonymous",
  },
  {
    rel: "stylesheet",
    href: "https://fonts.googleapis.com/css2?family=Public+Sans:ital,wght@0,400;0,500;0,600;0,700;1,400&family=Source+Serif+4:ital,opsz,wght@0,8..60,400;0,8..60,600;0,8..60,700;1,8..60,400&display=swap",
  },
];

export function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="scroll-smooth">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="theme-color" content="#ffffff" />
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  useEffect(() => installErrorReporter(), []);
  return <Outlet />;
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  const notFound = isRouteErrorResponse(error) && error.status === 404;
  const { pathname } = useLocation();
  useEffect(() => {
    if (!isRouteErrorResponse(error)) reportError(error);
  }, [error]);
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
            We log errors like this automatically. If you can tell us what you were doing,{" "}
            <Link to={`/feedback?kind=problem&from=${encodeURIComponent(pathname)}`} reloadDocument>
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
    </Page>
  );
}

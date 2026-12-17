import type { ReactNode } from "react";
import { AuthProvider } from "../components/AuthProvider";
import { SiteHeader } from "../components/SiteHeader";
import "./globals.css";

export const metadata = {
  title: "GovDex — Government Body Index across the U.S.",
  description: "Who represents you everywhere - a crowdsourced project.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  // Read server-side (never bundled to the client) so a stray env var can't
  // leak the bypass into a prod build — it's also force-false in prod here,
  // belt-and-suspenders alongside the same check in apps/api/src/auth.ts.
  // Also off unless DATABASE_URL is on this machine (see isLocalDatabase in
  // packages/db), so pointing the local server at the prod DB never shows it.
  const dbHost = (() => {
    try {
      return new URL(process.env.DATABASE_URL ?? "").hostname;
    } catch {
      return "";
    }
  })();
  const dbIsLocal = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(dbHost);
  const localUnauthCanEdit = process.env.LOCAL_UNAUTH_CAN_EDIT === "true" && process.env.NODE_ENV !== "production" && dbIsLocal;

  return (
    <html lang="en">
      <head>
        <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@tabler/icons-webfont@latest/dist/tabler-icons.min.css" />
      </head>
      <body>
        <AuthProvider localUnauthCanEdit={localUnauthCanEdit}>
          <SiteHeader />
          {children}
        </AuthProvider>
      </body>
    </html>
  );
}

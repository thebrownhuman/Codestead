import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";

import { envelopeTarget } from "@/lib/observability/envelope-tunnel";
import { ACCESSIBILITY_PREFERENCES_BOOTSTRAP_SCRIPT } from "@/lib/preferences/accessibility-preferences";
import { SITE_URL } from "@/lib/site";

import "./globals.css";

const DESCRIPTION = "Build skills that stay with a private, adaptive learning studio for coding, DSA, web, and AI.";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: "Codestead",
    template: "%s | Codestead"
  },
  description: DESCRIPTION,
  applicationName: "Codestead",
  alternates: {
    canonical: "/"
  },
  openGraph: {
    type: "website",
    url: SITE_URL,
    siteName: "Codestead",
    title: "Codestead",
    description: DESCRIPTION
  },
  twitter: {
    card: "summary_large_image",
    title: "Codestead",
    description: DESCRIPTION
  }
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  colorScheme: "dark light",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f4f6f1" },
    { media: "(prefers-color-scheme: dark)", color: "#121611" }
  ]
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // Reading request headers opts every page into dynamic nonce-aware rendering.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html
      lang="en"
      // Read by instrumentation-client.ts; pages are rendered per request, so this is the runtime setting.
      data-error-monitoring={envelopeTarget(process.env.SENTRY_BROWSER_DSN) ? "on" : undefined}
      data-scroll-behavior="smooth"
      suppressHydrationWarning
    >
      <head>
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{ __html: ACCESSIBILITY_PREFERENCES_BOOTSTRAP_SCRIPT }}
          id="accessibility-preferences-bootstrap"
        />
      </head>
      <body>
        <a className="skip-link" href="#main-content" tabIndex={0}>
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
}

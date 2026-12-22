import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import "./globals.css";
import "./looks.css";
import "./phone.css";
import { PhoneTables } from "@/components/PhoneTables";
import { LOOK_COOKIE, lookFor } from "@/lib/look";
import { SubmitGuard } from "@/components/SubmitGuard";
import { ViewAsBar } from "@/components/ViewAsBar";

export const metadata: Metadata = {
  title: { default: "Job Manager", template: "%s · Job Manager" },
  description: "Projects, estimates and contracts",
  manifest: "/manifest.webmanifest",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#111111",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Settings > Look: each person picks a look; it is kept in a cookie on their device.
  const look = lookFor((await cookies()).get(LOOK_COOKIE)?.value);
  return (
    <html lang="en" data-look={look.id || undefined}>
      <head>
        {/* Archivo is the Hi-vis lettering. Without internet it falls back to the system font. */}
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        {/* eslint-disable-next-line @next/next/no-page-custom-font -- app router root layout loads it for every page */}
        <link href="https://fonts.googleapis.com/css2?family=Archivo:wght@400;600;700;800&display=swap" rel="stylesheet" />
        {look.font ? <link href={look.font} rel="stylesheet" /> : null}
      </head>
      <body>
        <SubmitGuard />
        <ViewAsBar />
        {children}
        <PhoneTables />
      </body>
    </html>
  );
}

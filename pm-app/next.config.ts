import type { NextConfig } from "next";

// Intuit's security rules for the QuickBooks link: HTTPS only, and nothing with job or money data kept in a browser cache.
const HEADERS = [
  { key: "Cache-Control", value: "no-cache, no-store" },
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Only our own pages may show this app inside a frame, so no other site can trick a click.
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
  // Page addresses never go to other sites.
  { key: "Referrer-Policy", value: "same-origin" },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // PGlite loads its own files at runtime; exceljs reaches for optional packages it does not need.
  serverExternalPackages: ["@electric-sql/pglite", "exceljs"],
  // Plans (up to 95 MB) and spreadsheet imports are sent through server actions. The middleware has its own limit,
  // 10 MB unless set, and silently cuts anything bigger, so both have to be raised together.
  experimental: { serverActions: { bodySizeLimit: "100mb" }, middlewareClientMaxBodySize: "100mb" },
  // Three pages became one. Saved links and bookmarks still land.
  async redirects() {
    return [
      { source: "/cost-history", destination: "/pricing", permanent: false },
      { source: "/bid-helper", destination: "/pricing", permanent: false },
      { source: "/ballpark/:path*", destination: "/pricing/:path*", permanent: false },
    ];
  },
  async headers() {
    return [{ source: "/((?!_next/|icon.svg|manifest.webmanifest).*)", headers: HEADERS }];
  },
};

export default nextConfig;

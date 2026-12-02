import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Local mode's built-in database loads its own files at runtime.
  serverExternalPackages: ["@electric-sql/pglite", "pdfjs-dist"],
  // Spreadsheet imports are sent through server actions.
  experimental: { serverActions: { bodySizeLimit: "100mb" } },
};

export default nextConfig;

import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Local mode's built-in database loads its own files at runtime.
  serverExternalPackages: ["@electric-sql/pglite"],
  experimental: {
    // Spreadsheet imports and plan sets are sent through server actions.
    serverActions: { bodySizeLimit: "100mb" },
    // Every request passes the sign-in check (middleware.ts), which cuts bodies off at 10 MB unless told otherwise.
    middlewareClientMaxBodySize: "100mb",
  },
};

export default nextConfig;

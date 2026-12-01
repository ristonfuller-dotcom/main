import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Local mode's built-in database loads its own files at runtime.
  serverExternalPackages: ["@electric-sql/pglite"],
};

export default nextConfig;

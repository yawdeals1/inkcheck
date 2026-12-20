import path from "node:path";
import type { NextConfig } from "next";

// The repo root is a pnpm workspace: packages live in <root>/node_modules/.pnpm, outside web/.
const ROOT = path.resolve(process.cwd(), "..");

// Several dev servers can run from this folder at the same time:
// give each one its own build folder with NEXT_DIST_DIR=.next-<key>.
const nextConfig: NextConfig = {
  distDir: process.env.NEXT_DIST_DIR || ".next",
  reactStrictMode: true,
  poweredByHeader: false,
  devIndicators: false,
  outputFileTracingRoot: ROOT,
  turbopack: { root: ROOT },
  // The dev server listens on 127.0.0.1; without this entry Next blocks the dev resources
  // (and hydration) for pages opened at http://127.0.0.1:<port>.
  allowedDevOrigins: ["127.0.0.1", "localhost"],
  experimental: {
    turbopackFileSystemCacheForDev: false,
    // Deploro's build machine is shared and memory-constrained: one static-generation worker, no worker threads.
    cpus: 1,
    workerThreads: false,
  },
  // Inkcheck has no contact, sales or team page, and the old detector pages are gone.
  async redirects() {
    return [
      { source: "/contact-us", destination: "/", permanent: false },
      { source: "/sales", destination: "/", permanent: false },
      { source: "/team", destination: "/", permanent: false },
      { source: "/hallucination-detector", destination: "/humanizer", permanent: false },
      { source: "/hallucination-detector/scan", destination: "/scan", permanent: false },
    ];
  },
  async headers() {
    return [
      {
        // Documents revalidate on every load, so a redeploy never leaves a browser with stale chunk names.
        source: "/((?!_next/static|api/writing-studio/harper).*)",
        headers: [
          { key: "Cache-Control", value: "private, no-cache" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};

export default nextConfig;

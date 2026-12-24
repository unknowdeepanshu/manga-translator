import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  experimental: {
    agentFeedback: true,
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  images: {
    unoptimized: true,
  },
  async redirects() {
    // The previous dashboard/settings/credits pages were replaced by the
    // single /account page (per the current product spec). Keep old links
    // and bookmarks working.
    return [
      { source: "/dashboard", destination: "/account", permanent: false },
      { source: "/dashboard/:path*", destination: "/account", permanent: false },
      { source: "/settings", destination: "/account", permanent: false },
      { source: "/credits", destination: "/account", permanent: false },
    ];
  },
};

export default nextConfig;

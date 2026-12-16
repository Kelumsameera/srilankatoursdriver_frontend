import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

import { API_PROXY_ENABLED, BACKEND_API_URL, SERVER_API_URL } from "./src/lib/config";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

/* ───────────── API Origin ───────────── */

const apiOrigin = (() => {
  try {
    return new URL(BACKEND_API_URL).origin;
  } catch {
    return "http://localhost:5000";
  }
})();

/* ───────────── Content Security Policy ───────────── */

/**
 * Content-Security-Policy remains in REPORT-ONLY mode.
 * Inline scripts are allowed to preserve ISR caching.
 */

const isDev = process.env.NODE_ENV === "development";

const contentSecurityPolicy = [
  "default-src 'self'",

  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""} https://accounts.google.com/gsi/client https://www.googletagmanager.com https://www.jscache.com https://www.tripadvisor.com https://static.tacdn.com`,

  "style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style https://fonts.googleapis.com https://static.tacdn.com",

  "img-src 'self' data: blob: https:",

  "media-src 'self' blob: https://res.cloudinary.com",

  "font-src 'self' data: https://fonts.gstatic.com",

  `connect-src 'self' ${apiOrigin} https://accounts.google.com/gsi/ https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com`,

  "frame-src https://www.youtube-nocookie.com https://www.youtube.com https://www.instagram.com https://www.tiktok.com https://www.google.com https://maps.google.com https://www.openstreetmap.org https://accounts.google.com/gsi/",

  "object-src 'none'",

  "base-uri 'self'",

  "form-action 'self' https://www.tripadvisor.com",

  "frame-ancestors 'self'",
].join("; ");

/* ───────────── Security Headers ───────────── */

const securityHeaders = [
  {
    key: "X-Content-Type-Options",
    value: "nosniff",
  },
  {
    key: "Referrer-Policy",
    value: "strict-origin-when-cross-origin",
  },
  {
    key: "X-Frame-Options",
    value: "SAMEORIGIN",
  },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=()",
  },
  {
    key: "Content-Security-Policy-Report-Only",
    value: contentSecurityPolicy,
  },
  {
    key: "Strict-Transport-Security",
    value: "max-age=31536000",
  },
];

/* ───────────── Next.js Configuration ───────────── */

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Self-contained server bundle for hosts without a working `next build` (Hostinger).
  output: "standalone",

  devIndicators: {
    position: "bottom-right",
  },

  poweredByHeader: false,

  experimental: {
    agentUpgrade: "security",
  },

  /* ───────────── TypeScript ───────────── */

  typescript: {
    tsconfigPath: "tsconfig.build.json",
  },

  /* ───────────── Image Optimization ───────────── */

  images: {
    loader: "custom",
    loaderFile: "./src/lib/cloudinary-loader.ts",
  },

  /* ───────────── Turbopack ───────────── */

  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },

  /* ───────────── HTTP Headers ───────────── */

  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },

      // Prevent search engines from indexing Admin.
      {
        source: "/admin/:path*",
        headers: [
          {
            key: "X-Robots-Tag",
            value: "noindex, nofollow",
          },
        ],
      },

      // Prevent caching of authenticated API responses.
      ...(API_PROXY_ENABLED
        ? [
            {
              source: "/api/:path*",
              headers: [
                {
                  key: "x-vercel-enable-rewrite-caching",
                  value: "0",
                },
              ],
            },
          ]
        : []),
    ];
  },

  /* ───────────── Redirects ───────────── */

  async redirects() {
    return [
      // Legacy destination URLs.
      {
        source: "/destination/:slug",
        destination: "/destinations/:slug",
        permanent: true,
      },

      {
        source: "/:locale(en|si|ta|de|fr|es|it|zh|ja|ko|ru|ar|hi|pt)/destination/:slug",

        destination: "/:locale/destinations/:slug",

        permanent: true,
      },

      // Legacy vehicles pages.
      {
        source: "/vehicles/:slug*",
        destination: "/offers",
        permanent: true,
      },

      {
        source: "/:locale(en|si|ta|de|fr|es|it|zh|ja|ko|ru|ar|hi|pt)/vehicles/:slug*",

        destination: "/:locale/offers",

        permanent: true,
      },
    ];
  },

  /* ───────────── API Rewrites ───────────── */

  /**
   * Forward Express API requests before dynamic locale/slug pages can match.
   * Keep all native Next.js API namespaces local, including dynamic email routes.
   */
  async rewrites() {
    return {
      beforeFiles: [],

      afterFiles: API_PROXY_ENABLED
        ? [
            {
              source: "/api/:path((?!(?:admin/email|currency|revalidate|internal-mail)(?:/|$)).*)",
              destination: `${SERVER_API_URL}/:path`,
            },
          ]
        : [],

      fallback: [],
    };
  },

  /* ───────────── Public Environment ───────────── */

  env: {
    NEXT_PUBLIC_API_ORIGIN: apiOrigin,
  },
};

export default withNextIntl(nextConfig);

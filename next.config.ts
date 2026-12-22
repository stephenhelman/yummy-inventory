import path from "node:path";
import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // A stray package-lock.json exists in the home directory; pin the root to this project.
  turbopack: { root: path.resolve(__dirname) },
};

export default withNextIntl(nextConfig);

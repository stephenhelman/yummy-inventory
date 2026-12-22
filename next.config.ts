import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // A stray package-lock.json exists in the home directory; pin the root to this project.
  turbopack: { root: path.resolve(__dirname) },
};

export default nextConfig;

import type { MetadataRoute } from "next";

// Minimal PWA manifest so the app can be installed ("Add to Home Screen").
// There is no service worker yet: offline support is Sprint 6.
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Yummy Inventory",
    short_name: "Inventory",
    description: "Inventory counts for La Michoacana Yummy",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#fffaf3",
    theme_color: "#c2410c",
    icons: [
      { src: "/pwa-icon/192", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/pwa-icon/512", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/pwa-icon/maskable", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}

import { ImageResponse } from "next/og";
import { AppIcon } from "@/components/AppIcon";

// iOS uses this (not the manifest icons) for the Home Screen. Full-bleed square; iOS rounds it.
export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(<AppIcon size={180} glyphScale={0.6} />, size);
}

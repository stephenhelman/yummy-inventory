import { ImageResponse } from "next/og";
import { AppIcon } from "@/components/AppIcon";

// Placeholder manifest icons generated at build time: /pwa-icon/192, /pwa-icon/512,
// /pwa-icon/maskable (the glyph stays inside the central 80% "safe zone").
export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams() {
  return [{ size: "192" }, { size: "512" }, { size: "maskable" }];
}

export async function GET(_request: Request, { params }: { params: Promise<{ size: string }> }) {
  const { size } = await params;
  const px = size === "192" ? 192 : 512;
  const glyphScale = size === "maskable" ? 0.46 : 0.62;
  return new ImageResponse(<AppIcon size={px} glyphScale={glyphScale} />, { width: px, height: px });
}

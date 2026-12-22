// Placeholder app icon artwork (a white "Y" on the brand orange), shared by every icon route.
// Replace the icon routes with real PNGs when a logo exists.
export function AppIcon({ size, glyphScale = 0.62 }: { size: number; glyphScale?: number }) {
  return (
    <div
      style={{
        width: size,
        height: size,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "#c2410c",
        color: "#fffaf3",
        fontSize: Math.round(size * glyphScale),
        fontWeight: 800,
        lineHeight: 1,
      }}
    >
      Y
    </div>
  );
}

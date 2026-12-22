import "dotenv/config";
import { defineConfig } from "prisma/config";

// The Prisma CLI (migrate, generate) uses the DIRECT (unpooled) URL.
// The app at runtime uses the pooled DATABASE_URL through the Neon adapter (src/lib/db.ts).
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: { url: process.env.DIRECT_URL ?? "" },
});

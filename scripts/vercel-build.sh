#!/bin/sh
# Vercel build: generate the Prisma client, migrate ONLY in production, then build.
set -e

npx prisma generate

if [ "$VERCEL_ENV" = "production" ]; then
  echo "Production build: running prisma migrate deploy"
  npx prisma migrate deploy
else
  echo "VERCEL_ENV='${VERCEL_ENV:-unset}': skipping migrations"
fi

npx next build

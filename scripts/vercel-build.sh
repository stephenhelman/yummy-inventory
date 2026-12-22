#!/bin/sh
# Vercel build: generate the Prisma client, migrate ONLY in production, then build.
set -e

# The dev-only browser STAFF login flag must never exist in production.
if [ "$VERCEL_ENV" = "production" ] && [ -n "${ALLOW_BROWSER_STAFF_LOGIN+x}" ]; then
  echo "ERROR: ALLOW_BROWSER_STAFF_LOGIN is set in the Production environment. Remove it in Vercel." >&2
  exit 1
fi

npx prisma generate

if [ "$VERCEL_ENV" = "production" ]; then
  echo "Production build: running prisma migrate deploy"
  npx prisma migrate deploy
else
  echo "VERCEL_ENV='${VERCEL_ENV:-unset}': skipping migrations"
fi

npx next build

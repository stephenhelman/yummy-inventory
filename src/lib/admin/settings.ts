import { Prisma } from "@/generated/prisma/client";
import { writeAudit, type DbClient } from "@/lib/auth/audit";
import { StaleStoreError, updateStoreGeo } from "@/lib/auth/geo";
import { ActionError, ConflictError, assertUpdated, parseVersion, type AdminContext } from "./core";
import { parseGeoForm, parseReportForm, parseStoreOptions, reportToForm, type GeoFormState, type ReportFormState } from "./settings-rules";

// Store settings (Owner only; the actions wrap these in adminAction("OWNER")). Every write checks the version
// (updatedAt) the screen loaded and writes a before/after audit row.

export interface StoreSettings {
  id: string;
  name: string;
  timezone: string;
  showParToStaff: boolean;
  geo: { lat: number; lng: number; radiusMeters: number } | null;
  radiusMeters: number;
  /** Store.updatedAt: the version for the options form and the location form. */
  version: string;
}

export async function loadStoreSettings(client: DbClient, storeId: string): Promise<StoreSettings> {
  const s = await client.store.findUniqueOrThrow({ where: { id: storeId } });
  return {
    id: s.id,
    name: s.name,
    timezone: s.timezone,
    showParToStaff: s.showParToStaff,
    geo: s.geoLat !== null && s.geoLng !== null ? { lat: s.geoLat, lng: s.geoLng, radiusMeters: s.geoRadiusMeters } : null,
    radiusMeters: s.geoRadiusMeters,
    version: s.updatedAt.toISOString(),
  };
}

export function geoToForm(s: Pick<StoreSettings, "geo" | "radiusMeters">): GeoFormState {
  return {
    lat: s.geo ? String(s.geo.lat) : "",
    lng: s.geo ? String(s.geo.lng) : "",
    radius: String(s.radiusMeters),
    source: "typed",
    accuracy: "",
    readingAt: "",
  };
}

/** The "show the target to staff" switch. */
export async function updateStoreOptionsRecord(ctx: AdminContext, args: { version: unknown; form: unknown }): Promise<{ version: string; changed: boolean }> {
  const { actor } = ctx;
  const version = parseVersion(args.version);
  const parsed = parseStoreOptions(args.form);
  if (!parsed.ok) throw new ActionError("INVALID", undefined, parsed.issues);
  const { showParToStaff } = parsed.value;

  return ctx.db.$transaction(async (tx) => {
    const current = await tx.store.findUniqueOrThrow({ where: { id: actor.storeId } });
    if (current.updatedAt.getTime() !== version.getTime()) throw new ConflictError();
    if (current.showParToStaff === showParToStaff) return { version: current.updatedAt.toISOString(), changed: false };
    assertUpdated(await tx.store.updateMany({ where: { id: actor.storeId, updatedAt: version }, data: { showParToStaff } }));
    await writeAudit(tx, {
      storeId: actor.storeId,
      userId: actor.id,
      action: "store.options.update",
      entityType: "Store",
      entityId: actor.storeId,
      before: { showParToStaff: current.showParToStaff },
      after: { showParToStaff },
    });
    const fresh = await tx.store.findUniqueOrThrow({ where: { id: actor.storeId }, select: { updatedAt: true } });
    return { version: fresh.updatedAt.toISOString(), changed: true };
  });
}

/** Where the shop is and how far the fence reaches. Validation here, the write (and its audit row) in updateStoreGeo. */
export async function updateGeoRecord(ctx: AdminContext, args: { version: unknown; form: unknown }): Promise<{ version: string }> {
  const version = parseVersion(args.version);
  const parsed = parseGeoForm(args.form, ctx.now);
  if (!parsed.ok) throw new ActionError("INVALID", undefined, parsed.issues);
  const { lat, lng, radiusMeters, accuracyMeters } = parsed.value;
  try {
    const done = await updateStoreGeo(ctx.db, ctx.actor, { lat, lng, radiusMeters, expectedVersion: version, accuracyMeters });
    return { version: done.version };
  } catch (err) {
    if (err instanceof StaleStoreError) throw new ConflictError();
    throw err;
  }
}

export interface ReportSettingsView {
  form: ReportFormState;
  /** "" while no row exists yet; the first save creates it. */
  version: string;
}

export async function loadReportSettings(client: DbClient, storeId: string): Promise<ReportSettingsView> {
  const row = await client.reportSettings.findUnique({ where: { storeId } });
  return { form: reportToForm(row), version: row ? row.updatedAt.toISOString() : "" };
}

/** The weekly report's day, time and recipients. Stored now; the email itself is Sprint 7. */
export async function updateReportSettingsRecord(ctx: AdminContext, args: { version: unknown; form: unknown }): Promise<{ version: string; changed: boolean }> {
  const { actor } = ctx;
  const isFirst = args.version === "";
  const version = isFirst ? null : parseVersion(args.version);
  const parsed = parseReportForm(args.form);
  if (!parsed.ok) throw new ActionError("INVALID", undefined, parsed.issues);
  const next = parsed.value;
  const snap = (v: { active: boolean; sendDay: number; sendHour: number; sendMinute: number; recipients: string[] }) => ({
    active: v.active,
    sendDay: v.sendDay,
    sendHour: v.sendHour,
    sendMinute: v.sendMinute,
    recipients: v.recipients,
  });

  try {
    return await ctx.db.$transaction(async (tx) => {
      const current = await tx.reportSettings.findUnique({ where: { storeId: actor.storeId } });
      if (isFirst) {
        if (current) throw new ConflictError(); // somebody saved first
        const created = await tx.reportSettings.create({ data: { storeId: actor.storeId, ...next } });
        await writeAudit(tx, { storeId: actor.storeId, userId: actor.id, action: "reports.settings.update", entityType: "ReportSettings", entityId: created.id, after: snap(next) });
        return { version: created.updatedAt.toISOString(), changed: true };
      }
      if (!current || current.updatedAt.getTime() !== version!.getTime()) throw new ConflictError();
      if (JSON.stringify(snap(current)) === JSON.stringify(snap(next))) return { version: current.updatedAt.toISOString(), changed: false };
      assertUpdated(await tx.reportSettings.updateMany({ where: { id: current.id, updatedAt: version! }, data: next }));
      await writeAudit(tx, { storeId: actor.storeId, userId: actor.id, action: "reports.settings.update", entityType: "ReportSettings", entityId: current.id, before: snap(current), after: snap(next) });
      const fresh = await tx.reportSettings.findUniqueOrThrow({ where: { id: current.id }, select: { updatedAt: true } });
      return { version: fresh.updatedAt.toISOString(), changed: true };
    });
  } catch (err) {
    // Two first saves at once: the unique storeId turns the loser into a conflict instead of an error.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw new ConflictError();
    throw err;
  }
}

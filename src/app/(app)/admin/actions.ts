"use server";

import { adminAction } from "@/lib/admin/action";
import { createProductRecord, moveProduct as moveProductRecord, saveProductChanges, type CreateResult, type SaveResult } from "@/lib/admin/products";
import {
  createLocationRecord,
  createSupplierRecord,
  moveLocationRecord,
  updateLocationRecord,
  updateSupplierRecord,
} from "@/lib/admin/places";
import {
  changeMyPinRecord,
  createUserRecord,
  resetPhonesRecord,
  setUserPinRecord,
  unlockUserRecord,
  updateUserRecord,
} from "@/lib/admin/users";
import { updateGeoRecord, updateReportSettingsRecord, updateStoreOptionsRecord } from "@/lib/admin/settings";
import type { ActionResult } from "@/lib/admin/action";

// Thin server-action wrappers. Everything that matters (role check, validation, conflict check, audit row)
// is in adminAction and saveProductChanges. `clear` is set HERE, never taken from the browser.

interface SaveInput {
  productId: string;
  version: string;
  form: unknown;
}

const doSave = adminAction("MANAGER", async (ctx, args: Parameters<typeof saveProductChanges>[1]) => saveProductChanges(ctx, args));

/** Save the product form and leave it in the review queue. */
export async function saveProduct(input: SaveInput): Promise<ActionResult<SaveResult>> {
  return doSave({ productId: input?.productId, version: input?.version, form: input?.form, clear: false });
}

/** "Looks good": strict check, clear needsReview and reviewReasons. */
export async function clearReview(input: SaveInput): Promise<ActionResult<SaveResult>> {
  return doSave({ productId: input?.productId, version: input?.version, form: input?.form, clear: true });
}

const doCreate = adminAction("MANAGER", async (ctx, args: { form: unknown }) => createProductRecord(ctx, args));
const doMove = adminAction("MANAGER", async (ctx, args: { productId: unknown; direction: unknown }) => moveProductRecord(ctx, args));

/** Add a product by hand (strictly validated, not put in the review queue). */
export async function createProduct(input: { form: unknown }): Promise<ActionResult<CreateResult>> {
  return doCreate({ form: input?.form });
}

/** Move a product one place up or down inside its location. */
export async function moveProduct(input: { productId: string; direction: "up" | "down" }): Promise<ActionResult<{ moved: boolean }>> {
  return doMove({ productId: input?.productId, direction: input?.direction });
}

// ---------- locations and suppliers ----------

const doCreateLocation = adminAction("MANAGER", async (ctx, a: { form: unknown }) => createLocationRecord(ctx, a));
const doUpdateLocation = adminAction("MANAGER", async (ctx, a: { locationId: unknown; version: unknown; form: unknown }) => updateLocationRecord(ctx, a));
const doMoveLocation = adminAction("MANAGER", async (ctx, a: { locationId: unknown; direction: unknown }) => moveLocationRecord(ctx, a));
const doCreateSupplier = adminAction("MANAGER", async (ctx, a: { form: unknown }) => createSupplierRecord(ctx, a));
const doUpdateSupplier = adminAction("MANAGER", async (ctx, a: { supplierId: unknown; version: unknown; form: unknown }) => updateSupplierRecord(ctx, a));

export async function createLocation(input: { form: unknown }): Promise<ActionResult<{ id: string; version: string }>> {
  return doCreateLocation({ form: input?.form });
}
export async function updateLocation(input: { locationId: string; version: string; form: unknown }): Promise<ActionResult<{ version: string; changed: boolean }>> {
  return doUpdateLocation({ locationId: input?.locationId, version: input?.version, form: input?.form });
}
export async function moveLocation(input: { locationId: string; direction: "up" | "down" }): Promise<ActionResult<{ moved: boolean }>> {
  return doMoveLocation({ locationId: input?.locationId, direction: input?.direction });
}
export async function createSupplier(input: { form: unknown }): Promise<ActionResult<{ id: string; version: string }>> {
  return doCreateSupplier({ form: input?.form });
}
export async function updateSupplier(input: { supplierId: string; version: string; form: unknown }): Promise<ActionResult<{ version: string; changed: boolean }>> {
  return doUpdateSupplier({ supplierId: input?.supplierId, version: input?.version, form: input?.form });
}

// ---------- users ----------

const doCreateUser = adminAction("MANAGER", async (ctx, a: { form: unknown }) => createUserRecord(ctx, a));
const doUpdateUser = adminAction("MANAGER", async (ctx, a: { userId: unknown; version: unknown; form: unknown }) => updateUserRecord(ctx, a));
const doSetPin = adminAction("MANAGER", async (ctx, a: { userId: unknown; pin: unknown }) => setUserPinRecord(ctx, a));
const doUnlock = adminAction("MANAGER", async (ctx, a: { userId: unknown }) => unlockUserRecord(ctx, a));
const doResetPhones = adminAction("MANAGER", async (ctx, a: { userId: unknown }) => resetPhonesRecord(ctx, a));
// Everyone, STAFF included, may change their own PIN.
const doChangeMyPin = adminAction("STAFF", async (ctx, a: { currentPin: unknown; newPin: unknown; confirmPin: unknown }) => changeMyPinRecord(ctx, a));

export async function createUser(input: { form: unknown }): Promise<ActionResult<{ id: string; version: string }>> {
  return doCreateUser({ form: input?.form });
}
export async function updateUser(input: { userId: string; version: string; form: unknown }): Promise<ActionResult<{ version: string; changed: boolean }>> {
  return doUpdateUser({ userId: input?.userId, version: input?.version, form: input?.form });
}
export async function setUserPin(input: { userId: string; pin: string }): Promise<ActionResult<{ sessionsRevoked: number }>> {
  return doSetPin({ userId: input?.userId, pin: input?.pin });
}
export async function unlockUserAction(input: { userId: string }): Promise<ActionResult<{ ok: true }>> {
  return doUnlock({ userId: input?.userId });
}
export async function resetPhones(input: { userId: string }): Promise<ActionResult<{ devicesRevoked: number; sessionsRevoked: number }>> {
  return doResetPhones({ userId: input?.userId });
}
export async function changeMyPin(input: { currentPin: string; newPin: string; confirmPin: string }): Promise<ActionResult<{ sessionsRevoked: number }>> {
  return doChangeMyPin({ currentPin: input?.currentPin, newPin: input?.newPin, confirmPin: input?.confirmPin });
}

// ---------- store settings (Owner only) ----------

const doStoreOptions = adminAction("OWNER", async (ctx, a: { version: unknown; form: unknown }) => updateStoreOptionsRecord(ctx, a));
const doGeo = adminAction("OWNER", async (ctx, a: { version: unknown; form: unknown }) => updateGeoRecord(ctx, a));
const doReports = adminAction("OWNER", async (ctx, a: { version: unknown; form: unknown }) => updateReportSettingsRecord(ctx, a));

export async function saveStoreOptions(input: { version: string; form: unknown }): Promise<ActionResult<{ version: string; changed: boolean }>> {
  return doStoreOptions({ version: input?.version, form: input?.form });
}

/** Save the shop's location and radius (the accuracy cap is enforced on the server, not just on the screen). */
export async function saveStoreGeo(input: { version: string; form: unknown }): Promise<ActionResult<{ version: string }>> {
  return doGeo({ version: input?.version, form: input?.form });
}

export async function saveReportSettings(input: { version: string; form: unknown }): Promise<ActionResult<{ version: string; changed: boolean }>> {
  return doReports({ version: input?.version, form: input?.form });
}

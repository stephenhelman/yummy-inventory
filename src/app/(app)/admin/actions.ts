"use server";

import { adminAction } from "@/lib/admin/action";
import { saveProductChanges, type SaveResult } from "@/lib/admin/products";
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

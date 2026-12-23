// The product form's state: every field a string (what an <input> holds), so it can cross the
// browser/server boundary and be re-parsed by parseProductInput on both sides. Pure.
import type { ProductInput } from "./product-rules";

export interface ProductFormState {
  name: string;
  nameEs: string;
  locationId: string;
  orderUnit: string;
  countUnit: string;
  packSize: string;
  /** Target in BUY units. Kept at full precision until the reviewer edits it (see par.ts). */
  target: string;
  cadence: string;
  orderType: string;
  primarySupplierId: string;
  alternateSupplierIds: string[];
  notes: string;
  active: boolean;
}

export function isDirty(initial: ProductFormState, current: ProductFormState): boolean {
  return JSON.stringify(initial) !== JSON.stringify(current);
}

/** For the preview line: "2 cases = 48 bags" needs the numbers parsed; this is just the raw state back as input. */
export type { ProductInput };

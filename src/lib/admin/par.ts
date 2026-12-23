// Target (in BUY units) <-> par (in COUNT units). Pure; everything is Decimal.
//
//   par = target x packSize          (packSize = count units in one order unit)
//
// A missing (or zero) packSize counts as 1. That is also why an unreviewed product imported as
// "4 cases" (par 4, no packSize) already reads as "target 4 cases": effective packSize is 1.
// The form works in TARGET (what Gabe thinks in: "2 cases"). par is derived on save.
// The browser entry exports the same Decimal and has no Node-only code, so the form can use these rules live.
import { Prisma } from "@/generated/prisma/browser";

type D = InstanceType<typeof Prisma.Decimal>;
const D = Prisma.Decimal;

/** Decimal(10,3) holds up to 9,999,999.999. */
export const PAR_MAX = new D("9999999.999");
const ONE = new D(1);

export function effectivePackSize(packSize: D | null | undefined): D {
  return packSize && packSize.gt(0) ? packSize : ONE;
}

/** par / packSize at full precision (do not round here: rounding on display only). */
export function targetFromPar(par: D | null | undefined, packSize: D | null | undefined): D | null {
  if (par === null || par === undefined) return null;
  return par.div(effectivePackSize(packSize));
}

/** target x packSize, rounded to the 3 decimals the column holds. */
export function parFromTarget(target: D | null | undefined, packSize: D | null | undefined): D | null {
  if (target === null || target === undefined) return null;
  return target.mul(effectivePackSize(packSize)).toDecimalPlaces(3);
}

const same = (a: D | null | undefined, b: D | null | undefined) =>
  (a ?? null) === null || (b ?? null) === null ? (a ?? null) === (b ?? null) : (a as D).eq(b as D);

export type ParResult = { ok: true; par: D | null } | { ok: false; code: "TARGET_INVALID" | "PAR_TOO_LARGE" };

/**
 * The par to store. If neither the target nor the pack size changed from what is stored, the stored
 * par is kept exactly (so an unrelated edit can never nudge it by a rounding error). Otherwise
 * par = target x packSize. Changing packSize later keeps the TARGET and recomputes par.
 */
export function resolvePar(
  loaded: { par: D | null; packSize: D | null } | null,
  input: { target: D | null; packSize: D | null },
): ParResult {
  if (input.target !== null && (input.target.isNaN() || input.target.isNeg())) {
    return { ok: false, code: "TARGET_INVALID" };
  }
  if (loaded && same(input.packSize, loaded.packSize) && same(input.target, targetFromPar(loaded.par, loaded.packSize))) {
    return { ok: true, par: loaded.par };
  }
  const par = parFromTarget(input.target, input.packSize);
  if (par !== null && par.gt(PAR_MAX)) return { ok: false, code: "PAR_TOO_LARGE" };
  return { ok: true, par };
}

/** For the screen: "2 cases = 48 bags". Rounded to 3 decimals, trailing zeros dropped. */
export function describeTarget(args: {
  target: D | null;
  packSize: D | null;
  orderUnit: string | null;
  countUnit: string | null;
}): { target: string; par: string } | null {
  const par = parFromTarget(args.target, args.packSize);
  if (args.target === null || par === null) return null;
  const n = (v: D) => v.toDecimalPlaces(3).toString();
  return {
    target: `${n(args.target)}${args.orderUnit ? ` ${args.orderUnit}` : ""}`,
    par: `${n(par)}${args.countUnit ? ` ${args.countUnit}` : ""}`,
  };
}

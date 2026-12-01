// Estimate money math. Keep in step with the SQL in
// supabase/migrations/*_projects_estimates.sql (line_cost, line_price, estimate_totals).

/** Round to cents, half away from zero, like Postgres round(numeric, 2). */
export function round2(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const cents = Number((Math.abs(n) * 100).toPrecision(12));
  return (Math.sign(n) * Math.round(cents)) / 100;
}

export type CostedLine = {
  quantity: number;
  unit_cost: number;
  markup_pct: number;
  taxable: boolean;
  is_optional: boolean;
  is_selected: boolean;
};

export type PricedLine = {
  price: number;
  taxable: boolean;
  is_optional: boolean;
  is_selected: boolean;
};

export function lineCost(l: Pick<CostedLine, "quantity" | "unit_cost">): number {
  return round2(Number(l.quantity) * Number(l.unit_cost));
}

export function linePrice(l: Pick<CostedLine, "quantity" | "unit_cost" | "markup_pct">): number {
  return round2(lineCost(l) * (1 + Number(l.markup_pct) / 100));
}

/** A line counts toward the total unless it is an option the client has not picked. */
export function isIncluded(l: { is_optional: boolean; is_selected: boolean }): boolean {
  return !l.is_optional || l.is_selected;
}

export type PriceTotals = { subtotal: number; tax: number; total: number };

/** Totals from client-facing prices (no costs needed). */
export function priceTotals(lines: PricedLine[], taxRate: number): PriceTotals {
  let subtotal = 0;
  let taxable = 0;
  for (const l of lines) {
    if (!isIncluded(l)) continue;
    subtotal += Number(l.price);
    if (l.taxable) taxable += Number(l.price);
  }
  subtotal = round2(subtotal);
  const tax = round2(round2(taxable) * Number(taxRate || 0));
  return { subtotal, tax, total: round2(subtotal + tax) };
}

export type EstimateTotals = PriceTotals & {
  cost: number;
  /** Price minus cost, before tax. */
  profit: number;
  /** Profit as a percent of the pre-tax price. */
  marginPct: number;
};

export function estimateTotals(lines: CostedLine[], taxRate: number): EstimateTotals {
  let cost = 0;
  for (const l of lines) if (isIncluded(l)) cost += lineCost(l);
  cost = round2(cost);
  const pt = priceTotals(
    lines.map((l) => ({ ...l, price: linePrice(l) })),
    taxRate,
  );
  const profit = round2(pt.subtotal - cost);
  const marginPct = pt.subtotal > 0 ? round2((profit / pt.subtotal) * 100) : 0;
  return { ...pt, cost, profit, marginPct };
}

/** Parse a number typed into a form; blank or junk becomes the fallback. */
export function toNumber(v: unknown, fallback = 0): number {
  if (typeof v === "number") return Number.isFinite(v) ? v : fallback;
  if (typeof v !== "string") return fallback;
  const n = Number(v.replace(/[$,\s%]/g, ""));
  return Number.isFinite(n) ? n : fallback;
}

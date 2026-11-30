export interface SeasonalPrice { from: Date | string; to: Date | string; mode: "price" | "percent" | "fixed"; amount: number; vehicle?: string | null; persons?: number | null; }
const day = (value: string | Date) => value instanceof Date ? value.toISOString().slice(0, 10) : value.slice(0, 10);
export function seasonalPrice(base: number, rows: SeasonalPrice[] | undefined, start?: string | Date, persons?: number, vehicle?: string): number {
  if (!start) return base;
  const date = day(start);
  const row = rows?.filter(row => day(row.from) <= date && day(row.to) >= date && (!row.persons || row.persons === persons) && (!row.vehicle || row.vehicle === vehicle)).sort((a, b) => Number(!!b.persons) + Number(!!b.vehicle) - Number(!!a.persons) - Number(!!a.vehicle))[0];
  if (!row) return base;
  return Math.round(Math.max(0, row.mode === "price" ? row.amount : row.mode === "percent" ? base * (1 + row.amount / 100) : base + row.amount) * 100) / 100;
}

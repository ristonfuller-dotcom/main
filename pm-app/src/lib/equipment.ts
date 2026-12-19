export type Equipment = {
  id: string;
  name: string;
  category: string | null;
  tag: string | null;
  serial: string | null;
  quantity: number;
  status: "ok" | "repair" | "retired";
  project_id: string | null;
  since: string;
  notes: string | null;
};

export const EQUIPMENT_COLUMNS = "id, name, category, tag, serial, quantity, status, project_id, since, notes";

export const EQUIPMENT_STATUS_LABEL: Record<string, string> = { ok: "Good", repair: "Needs repair", retired: "Retired" };

/** Suggestions for the category box. Anything typed is fine too. */
export const EQUIPMENT_CATEGORIES = [
  "Spider box",
  "Temp power pedestal",
  "Generator",
  "Heater",
  "Fuel tank",
  "Light tower",
  "Temp fence",
  "Barricades",
  "Trailer",
  "Conex / storage container",
  "Scaffolding",
  "Ladders",
  "Porta-potty",
  "Dumpster",
  "Signs",
];

/** Days since it went where it is. */
export function daysSince(since: string, today: string): number {
  return Math.max(0, Math.round((Date.parse(today) - Date.parse(since)) / 86400000));
}

/** "1 day", "5 days". */
export const daysText = (n: number) => `${n} day${n === 1 ? "" : "s"}`;

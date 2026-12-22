// Sunrise, sunset and daylight length, worked out from the date and place
// (NOAA's standard solar formulas), so no outside service is needed.
// Good to about a minute, which is plenty for "five and a half hours of daylight".

const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

export type SunDay = {
  sunrise: Date | null; // null on days the sun doesn't rise or set (far north)
  sunset: Date | null;
  daylightMin: number; // minutes of daylight (with fractions)
};

/** Sun times for the calendar day `isoDay` (YYYY-MM-DD) at a place. */
export function sunDay(isoDay: string, lat: number, lon: number): SunDay {
  const noonUtc = Date.parse(`${isoDay}T12:00:00Z`);
  const jd = noonUtc / 86400000 + 2440587.5; // Julian day at noon UTC
  const n = jd - 2451545.0 + 0.0008;
  const jStar = n - lon / 360; // mean solar noon
  const M = (357.5291 + 0.98560028 * jStar) % 360;
  const C = 1.9148 * Math.sin(rad(M)) + 0.02 * Math.sin(rad(2 * M)) + 0.0003 * Math.sin(rad(3 * M));
  const L = (M + C + 180 + 102.9372) % 360;
  const jTransit = 2451545.0 + jStar + 0.0053 * Math.sin(rad(M)) - 0.0069 * Math.sin(rad(2 * L));
  const decl = Math.asin(Math.sin(rad(L)) * Math.sin(rad(23.4397)));
  const cosH = (Math.sin(rad(-0.833)) - Math.sin(rad(lat)) * Math.sin(decl)) / (Math.cos(rad(lat)) * Math.cos(decl));
  if (cosH >= 1) return { sunrise: null, sunset: null, daylightMin: 0 }; // polar night
  if (cosH <= -1) return { sunrise: null, sunset: null, daylightMin: 24 * 60 }; // midnight sun
  const H = deg(Math.acos(cosH));
  const toDate = (j: number) => new Date((j - 2440587.5) * 86400000);
  const rise = toDate(jTransit - H / 360);
  const set = toDate(jTransit + H / 360);
  return { sunrise: rise, sunset: set, daylightMin: (set.getTime() - rise.getTime()) / 60000 };
}

/** Minutes of daylight gained (+) or lost (-) since yesterday. */
export function daylightChange(isoDay: string, lat: number, lon: number): number {
  const y = new Date(Date.parse(`${isoDay}T12:00:00Z`) - 86400000).toISOString().slice(0, 10);
  return sunDay(isoDay, lat, lon).daylightMin - sunDay(y, lat, lon).daylightMin;
}

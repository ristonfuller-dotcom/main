import Link from "next/link";
import { getProfile, requireStaff } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getWeather, placeFrom } from "@/lib/jarvis/weather";
import { sourceText, windText } from "@/lib/jarvis/wind";

export const metadata = { title: "Wind" };
export const dynamic = "force-dynamic";

const time = (iso: string) => new Date(iso).toLocaleString("en-US", { timeZone: "America/Anchorage", weekday: "short", hour: "numeric" });
const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { timeZone: "America/Anchorage", hour: "numeric", minute: "2-digit" });

/** Wind at the job site: what the nearest airports measured, and the forecast, never mixed. */
export default async function WindPage() {
  await requireStaff();
  const isOwner = (await getProfile())?.role === "owner";
  const supabase = await createClient();
  const { data: s } = await supabase.from("company_settings").select("weather_place, weather_lat, weather_lon").maybeSingle();
  const place = placeFrom(s);
  const w = await getWeather(place).catch(() => null);
  const wind = w?.wind;
  const rows = wind?.now ? [wind.now, ...wind.others] : [];
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Wind</h1>
          <div className="small muted">
            For {place.name} ({place.lat.toFixed(3)}, {place.lon.toFixed(3)}).{" "}
            {isOwner ? <Link href="/settings#jarvis">Change the spot</Link> : null}
          </div>
        </div>
      </div>
      {!wind ? <p className="error">The weather service couldn&apos;t be reached. Try again in a few minutes.</p> : null}
      {wind ? (
        <>
          <section className="card">
            <h2 style={{ marginTop: 0 }}>Measured</h2>
            {wind.now ? (
              <>
                <p style={{ fontSize: "1.75rem", fontWeight: 800, margin: 0 }}>Wind {windText(wind.now)}</p>
                <p className="small muted" style={{ margin: "0.25rem 0 0" }}>
                  {sourceText(wind.now)}
                  {wind.now.peak3h ? `. Strongest in the last 3 hours: ${wind.now.peak3h.mph} mph at ${clock(wind.now.peak3h.at)}` : ""}.
                </p>
              </>
            ) : (
              <p style={{ margin: 0 }}>No airport within 25 miles has a recent reading. Only the forecast below is available.</p>
            )}
            {wind.uneven ? <p className="notice">Another airport nearby is reporting much stronger wind. Plan for the stronger one.</p> : null}
            {rows.length > 1 ? (
              <div className="table-wrap" style={{ marginTop: "0.75rem" }}>
                <table>
                  <thead>
                    <tr>
                      <th>Airport</th>
                      <th>Distance</th>
                      <th>Wind</th>
                      <th>From</th>
                      <th>Read at</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.id}>
                        <td>
                          {r.name}
                        </td>
                        <td className="nowrap">
                          {r.miles} mi {r.toward}
                        </td>
                        <td className="nowrap">{windText(r)}</td>
                        <td>{r.from ?? "–"}</td>
                        <td className="nowrap">{clock(r.at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </section>
          <section className="card">
            <h2 style={{ marginTop: 0 }}>Forecast for the site, next 24 hours</h2>
            {wind.peak ? (
              <>
                <p style={{ marginTop: 0 }}>
                  Strongest around <strong>{time(wind.peak.at)}</strong>: <strong>{windText(wind.peak)}</strong>
                </p>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Hour</th>
                        <th>Wind</th>
                        <th>From</th>
                      </tr>
                    </thead>
                    <tbody>
                      {wind.hours.map((h) => (
                        <tr key={h.at}>
                          <td className="nowrap">{time(h.at)}</td>
                          <td className="nowrap">{(h.gustMph ?? h.mph ?? 0) >= 25 ? <strong>{windText(h)}</strong> : windText(h)}</td>
                          <td>{h.from ?? "–"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <p style={{ margin: 0 }}>The hourly forecast isn&apos;t available right now.</p>
            )}
          </section>
          <p className="small muted">
            Measured wind is from the airports&apos; own reports, about once an hour. The forecast is from the National Weather Service. Nothing here is measured at the site itself, so check a wind meter on site before a crane pick or lift.
          </p>
        </>
      ) : null}
    </>
  );
}

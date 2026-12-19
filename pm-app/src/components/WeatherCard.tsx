// The weather shown with Jarvis's morning briefing: now, today, daylight,
// alerts, construction concerns and the 7-day outlook.
import type { Weather } from "@/lib/jarvis/weather";
import type { Concern } from "@/lib/jarvis/concerns";

const TZ = "America/Anchorage";
const time = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }) : "none");
const deg = (n: number | null | undefined) => (n == null ? "–" : `${n}°`);
const hm = (min: number) => `${Math.floor(min / 60)}h ${Math.round(min % 60)}m`;

export function WeatherCard({ w, concerns }: { w: Weather; concerns: Concern[] }) {
  const ch = w.sun.changeMin;
  return (
    <div className="wx">
      <div className="wx-now">
        <span className="wx-temp">{deg(w.now.tempF)}</span>
        <span>
          <strong>{w.place}</strong> · {w.now.text ?? w.today?.summary ?? ""}
          <br />
          Feels {deg(w.now.feelsLikeF)} · High {deg(w.today?.high)} · Low {deg(w.next24.lowF ?? w.today?.low)}
          <br />
          Wind {w.now.windMph ?? "–"} mph{w.next24.gustMaxMph ? `, gusts to ${w.next24.gustMaxMph}` : ""}
          {w.next24.snowIn >= 0.5 ? ` · Snow ${w.next24.snowIn}"` : ""}
        </span>
      </div>
      <div className="wx-sun">
        ☀ {time(w.sun.sunrise)} – {time(w.sun.sunset)} · {hm(w.sun.daylightMin)} daylight ({ch >= 0 ? "+" : "−"}
        {Math.abs(Math.round(ch * 60))}s)
        {w.next24.precipStarts ? ` · ${w.next24.precipText ?? "Precipitation"} from ${time(w.next24.precipStarts)}` : ""}
      </div>
      {w.alerts.map((a) => (
        <p key={a.headline} className="wx-alert">
          ⚠ {a.headline}
        </p>
      ))}
      {concerns.filter((c) => !c.text.startsWith("National Weather Service:")).map((c) => (
        <p key={c.text} className={`wx-concern is-${c.level}`}>
          {c.text}
        </p>
      ))}
      <div className="wx-days">
        {w.days.map((d) => (
          <div key={d.date} title={d.summary}>
            <b>{/^(Today|Tonight|This)/i.test(d.name) ? "Today" : d.name.slice(0, 3)}</b>
            <span>
              {deg(d.high)}/{deg(d.low)}
            </span>
            {d.snowIn >= 0.5 ? <small>{d.snowIn}&quot; snow</small> : d.gustMaxMph && d.gustMaxMph >= 20 ? <small>gust {d.gustMaxMph}</small> : <small>&nbsp;</small>}
          </div>
        ))}
      </div>
    </div>
  );
}

// The weather readout on Jarvis's command deck (owner only): now, gusts and the worst
// alert, from the National Weather Service for the place set in Settings > Jarvis.
import { getProfile } from "@/lib/auth";
import { sourceText, windText } from "@/lib/jarvis/wind";
import { createClient } from "@/lib/supabase/server";
import { getWeather, placeFrom } from "@/lib/jarvis/weather";

export const dynamic = "force-dynamic";

const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

export async function GET(req: Request) {
  if (req.headers.get("sec-fetch-site") === "cross-site") return reply({ error: "Forbidden" }, 403);
  const me = await getProfile();
  if (me?.role !== "owner") return reply({ error: "Not found" }, 404);
  const supabase = await createClient();
  const { data: s } = await supabase.from("company_settings").select("weather_place, weather_lat, weather_lon").maybeSingle();
  const place = placeFrom(s);
  try {
    const w = await getWeather(place);
    return reply({
      place: w.place,
      tempF: w.now.tempF,
      feelsF: w.now.feelsLikeF,
      gustMph: w.now.gustMph,
      // Measured, with its station and time. The forecast peak is sent apart, never as "now".
      wind: w.wind?.now ? { text: windText(w.wind.now), source: sourceText(w.wind.now) } : null,
      windPeak: w.wind?.peak ? windText(w.wind.peak) : null,
      text: w.now.text,
      alert: w.alerts[0]?.event ?? null,
    });
  } catch {
    return reply({ error: "The weather service couldn't be reached." }, 502);
  }
}

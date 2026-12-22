// The weather readout on Jarvis's command deck (owner only): now, gusts and the worst
// alert, from the National Weather Service for the place set in Settings > Jarvis.
import { getProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getWeather, WASILLA, type Place } from "@/lib/jarvis/weather";

export const dynamic = "force-dynamic";

const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

export async function GET(req: Request) {
  if (req.headers.get("sec-fetch-site") === "cross-site") return reply({ error: "Forbidden" }, 403);
  const me = await getProfile();
  if (me?.role !== "owner") return reply({ error: "Not found" }, 404);
  const supabase = await createClient();
  const { data: s } = await supabase.from("company_settings").select("weather_place, weather_lat, weather_lon").maybeSingle();
  const place: Place =
    s && s.weather_lat != null && s.weather_lon != null
      ? { name: (s.weather_place as string) || WASILLA.name, lat: Number(s.weather_lat), lon: Number(s.weather_lon) }
      : WASILLA;
  try {
    const w = await getWeather(place);
    return reply({
      place: w.place,
      tempF: w.now.tempF,
      feelsF: w.now.feelsLikeF,
      gustMph: w.now.gustMph ?? w.next24.gustMaxMph,
      text: w.now.text,
      alert: w.alerts[0]?.event ?? null,
    });
  } catch {
    return reply({ error: "The weather service couldn't be reached." }, 502);
  }
}

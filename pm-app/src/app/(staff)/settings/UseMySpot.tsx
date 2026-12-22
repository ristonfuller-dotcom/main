"use client";

import { useState } from "react";

/** Fills in the weather latitude and longitude from where this device is. Nothing is saved until Save. */
export function UseMySpot() {
  const [note, setNote] = useState<string | null>(null);
  return (
    <div className="row" style={{ alignItems: "center", gap: "0.75rem", flexWrap: "wrap" }}>
      <button
        type="button"
        className="btn"
        onClick={(e) => {
          const form = e.currentTarget.form;
          if (!form || !navigator.geolocation) return setNote("This device can't share its location. Type the numbers in instead.");
          setNote("Finding you…");
          navigator.geolocation.getCurrentPosition(
            (p) => {
              (form.elements.namedItem("weather_lat") as HTMLInputElement).value = p.coords.latitude.toFixed(4);
              (form.elements.namedItem("weather_lon") as HTMLInputElement).value = p.coords.longitude.toFixed(4);
              const off = Math.round(p.coords.accuracy * 3.281);
              setNote(`Got it, within about ${off >= 5280 ? `${(off / 5280).toFixed(1)} miles` : `${off} feet`}. Name the spot, then press Save.`);
            },
            () => setNote("Your location didn't come through. Allow it for this site, or type the numbers in."),
            { enableHighAccuracy: true, timeout: 20000 },
          );
        }}
      >
        Use where I&apos;m standing
      </button>
      {note ? <span className="small" role="status">{note}</span> : null}
    </div>
  );
}

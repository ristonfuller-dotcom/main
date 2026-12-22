// The app's look (colors, lettering, spacing), picked in Settings > Look.
// Each person's choice is kept in a cookie on their own computer or phone.
export const LOOK_COOKIE = "jm_look";

export type Look = { id: string; name: string; about: string; font?: string };

export const LOOKS: Look[] = [
  { id: "", name: "Current", about: "Black + gold Hi-vis, as it has been since Dec 2." },
  { id: "a", name: "A. Refined Hi-vis", about: "Same black + gold, softer cards, no ALL CAPS." },
  { id: "b", name: "B. Night Shift", about: "Dark screen with gold. Less glare early and late." },
  {
    id: "c",
    name: "C. Clean Slate",
    about: "White and roomy, light menu, like office software.",
    font: "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap",
  },
  {
    id: "d",
    name: "D. Blueprint",
    about: "Plan-set blue grid paper, white linework, title-block lettering.",
    font: "https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;700&family=IBM+Plex+Sans+Condensed:wght@400;600;700&display=swap",
  },
  {
    id: "e",
    name: "E. Caution Tape",
    about: "Concrete grey, safety orange, giant numbers, menu across the top.",
    font: "https://fonts.googleapis.com/css2?family=Anton&family=Barlow:wght@400;500;600;700&display=swap",
  },
  {
    id: "f",
    name: "F. Aurora",
    about: "Alaska night sky: navy, northern-lights glow, glass panels.",
    font: "https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;600;700;800&display=swap",
  },
];

/** The look for a cookie value; anything unknown means the current look. */
export function lookFor(value: string | undefined): Look {
  return LOOKS.find((l) => l.id && l.id === value) ?? LOOKS[0];
}

// The browser's best British male voice, used for Jarvis until ElevenLabs is set up.
// Edge's "Natural" (neural) voices sound best; then Chrome's Google UK English Male;
// then Windows and Mac voices.
const VOICE_PREFS: RegExp[] = [
  /Ryan.*Natural/i,
  /Thomas.*Natural/i,
  /Oliver.*Natural/i,
  /Alfie.*Natural/i,
  /Elliot.*Natural/i,
  /Noah.*Natural/i,
  /Ethan.*Natural/i,
  /Google UK English Male/i,
  /Daniel/i,
  /Arthur/i,
  /George/i,
  /Oliver/i,
  /Ryan/i,
  /Thomas/i,
];

export function pickVoice(): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis?.getVoices() ?? [];
  const gb = voices.filter((v) => /^en[-_]GB/i.test(v.lang));
  const en = voices.filter((v) => /^en/i.test(v.lang));
  for (const re of VOICE_PREFS) {
    const v = gb.find((x) => re.test(x.name)) ?? en.find((x) => re.test(x.name) && /UK|United Kingdom|British/i.test(x.name));
    if (v) return v;
  }
  for (const re of VOICE_PREFS) {
    const v = en.find((x) => re.test(x.name));
    if (v) return v;
  }
  return gb[0] ?? en[0] ?? null;
}

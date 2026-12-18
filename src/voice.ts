export const STOP_PHRASES = new Set([
  "stop", "stop it", "stop that", "stop now",
  "cancel", "cancel that", "cancel it",
  "never mind", "nevermind", "forget it", "abort",
  "arrête", "arrete", "arrête-toi", "annule", "annule ça",
  "para", "cancela", "olvídalo", "olvidalo",
]);

export function isStopPhrase(transcript: string): boolean {
  const normalized = String(transcript ?? "")
    .trim()
    .toLowerCase()
    .replace(/[.!?,;:…]+$/u, "")
    .replace(/\s+/g, " ")
    .trim();
  return normalized.length > 0 && STOP_PHRASES.has(normalized);
}

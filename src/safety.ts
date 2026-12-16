export const DEFAULT_RISKY_KEYWORDS = [
  "send",
  "email",
  "e-mail",
  "mail",
  "reply",
  "submit",
  "post",
  "publish",
  "share",
  "delete",
  "remove",
  "trash",
  "erase",
  "format",
  "pay",
  "payment",
  "buy",
  "purchase",
  "checkout",
  "order",
  "transfer",
  "wire",
  "donate",
  "subscribe",
  "password",
  "passwd",
  "credential",
  "credentials",
  "secret",
  "api key",
  "login",
  "log in",
  "sign in",
  "sign-in",
  "envoyer",
  "supprimer",
  "effacer",
  "payer",
  "acheter",
  "commander",
  "virement",
  "mot de passe",
  "enviar",
  "borrar",
  "eliminar",
  "pagar",
  "comprar",
  "contraseña",
  "clave",
];

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function detectRiskKeywords(text: string, keywords: string[] = DEFAULT_RISKY_KEYWORDS): string[] {
  const source = String(text ?? "");
  if (!source.trim()) return [];
  const hits = new Set<string>();
  for (const keyword of keywords) {
    const term = keyword.trim();
    if (!term) continue;
    const pattern = new RegExp(
      "(?:^|[^\\p{L}\\p{N}_])(?:" + escapeRegex(term) + ")(?=$|[^\\p{L}\\p{N}_])",
      "iu",
    );
    if (pattern.test(source)) hits.add(term);
  }
  return Array.from(hits);
}

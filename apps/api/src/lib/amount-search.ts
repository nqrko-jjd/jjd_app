/**
 * Recherche d'une dépense par montant : « 441,83 », « 441.83 », « 1.234,56 », « € 441,83 », « 441 ».
 * Un montant complet (2 décimales) cherche le centime près ; 1 décimale → la dizaine de centimes ; un entier → toute la tranche
 * « 441,00 à 441,99 ». Renvoie null si le texte n'est pas un montant (alors la recherche reste textuelle).
 */
export interface AmountRange { gte: number; lt: number }

export function parseSearchAmount(raw: string | null | undefined): { value: number; range: AmountRange } | null {
  const s = (raw ?? '').replace(/[€\s]/g, '').replace(/^-/, '');
  if (!s || !/^\d[\d.,]*$/.test(s) || /[.,]$/.test(s) || /[.,]{2}/.test(s)) return null;
  let intPart: string, dec = '';
  const comma = s.lastIndexOf(',');
  if (comma >= 0) { intPart = s.slice(0, comma).replace(/\./g, ''); dec = s.slice(comma + 1); }
  else if (/^\d+\.\d{1,2}$/.test(s)) { [intPart, dec] = s.split('.') as [string, string]; }
  else intPart = s.replace(/\./g, '');
  if (!/^\d+$/.test(intPart) || (dec && !/^\d{1,2}$/.test(dec))) return null;
  const value = Number(`${intPart}.${dec || '0'}`);
  if (!Number.isFinite(value)) return null;
  const step = dec.length === 2 ? 0.01 : dec.length === 1 ? 0.1 : 1;
  const r = (n: number) => Math.round(n * 1000) / 1000;
  // marge d'un demi-centime pour les montants stockés en flottants
  return { value, range: dec.length === 2 ? { gte: r(value - 0.005), lt: r(value + 0.005) } : { gte: r(value), lt: r(value + step) } };
}

/** Clauses Prisma : TTC ou HT dans la tranche (et son opposé, pour les notes de crédit saisies en négatif). */
export function amountClauses(range: AmountRange): Record<string, unknown>[] {
  const neg = { gte: -range.lt, lte: -range.gte };
  return [{ ttc: { gte: range.gte, lt: range.lt } }, { ht: { gte: range.gte, lt: range.lt } }, { ttc: neg }, { ht: neg }];
}

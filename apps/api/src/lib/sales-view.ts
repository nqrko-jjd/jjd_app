import type { RequestHandler } from 'express';

/**
 * Vue « commercial(e) » d'une réponse : on retire tout ce qui touche à l'argent après la vente
 * (factures, paiements, marges, coûts, achats, heures, paie). Les devis restent visibles.
 * Appliqué à toutes les réponses (lecture et écriture) sur devis, chantiers, immeubles et contacts.
 */
const HIDDEN_KEY = /^(margin|invoic|paid|payment|unpaid|toCollect|collected|receivable|cost|labou?r|purchase|supplierAccount|clientAccount|ledger|balance|expense|hours|timeEntr|payout|hourlyRate|payroll|adjust|profit|billed|remaining|dailyHours|to_invoice|invoiced)/i;

function scrub(v: unknown, depth = 0): unknown {
  if (depth > 8) return v;
  if (Array.isArray(v)) {
    // une liste de documents : on ne garde que les devis
    if (v.length && v.every((x) => x && typeof x === 'object' && 'kind' in (x as object) && 'number' in (x as object))) {
      return v.filter((x) => (x as { kind: string }).kind === 'quote').map((x) => scrub(x, depth + 1));
    }
    return v.map((x) => scrub(x, depth + 1));
  }
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (!HIDDEN_KEY.test(k)) out[k] = scrub(x, depth + 1);
    return out;
  }
  return v;
}

export const salesView: RequestHandler = (req, res, next) => {
  if (req.user?.role !== 'sales') return next();
  const json = res.json.bind(res);
  res.json = ((body: unknown) => json(scrub(body))) as typeof res.json;
  next();
};

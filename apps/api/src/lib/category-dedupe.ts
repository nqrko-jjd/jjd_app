import { prisma } from '../db.js';

/**
 * Catégories en double (« Achat véhicule » / « Achat Véhicule », « Carburant » ×2, « Rémunération ouvrier » /
 * « Rémunération - Ouvrier »…) : une seule catégorie par poste. Les doublons sont désactivés (plus proposés), les
 * dépenses passent sur la catégorie gardée et leur libellé est aligné — le compte de résultat ne montre plus deux lignes.
 * Une fois (Setting categoryDedupe1).
 */
const MERGE: Record<string, string> = { 'E-02': 'carburant', 'E-15': 'assurances_auto', 'E-12': 'credit_auto', 'E-18': 'impot', 'E-17': 'tva', 'E-10': 'rem_ouvrier' };
const LABEL: Record<string, string> = { achat_vehicule: 'Achat véhicule', assurances_auto: 'Assurances auto', credit_auto: 'Crédit auto', impot: 'Impôt' };

const key = (s: string | null | undefined) => (s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]/g, '');

export async function dedupeCategories(): Promise<number> {
  const KEY = 'categoryDedupe1';
  if (await prisma.setting.findUnique({ where: { key: KEY } })) return 0;
  for (const [code, label] of Object.entries(LABEL)) await prisma.category.updateMany({ where: { code }, data: { label } });
  for (const [dup, keep] of Object.entries(MERGE)) {
    const k = await prisma.category.findUnique({ where: { code: keep } });
    if (!k) continue;
    await prisma.ledgerEntry.updateMany({ where: { categoryCode: dup }, data: { categoryCode: keep } });
    await prisma.category.updateMany({ where: { code: dup }, data: { active: false } });
  }
  // libellés : toute variante (casse, accents, tiret) d'une catégorie active prend son libellé exact et son code
  const cats = await prisma.category.findMany({ where: { active: true } });
  const byKey = new Map(cats.map((c) => [key(c.label), c]));
  byKey.set(key('Rémunération ouvrier'), cats.find((c) => c.code === 'rem_ouvrier')!);
  const raws = await prisma.ledgerEntry.groupBy({ by: ['categoryRaw'], where: { categoryRaw: { not: null } }, _count: true });
  let n = 0;
  for (const r of raws) {
    const c = byKey.get(key(r.categoryRaw));
    if (!c || r.categoryRaw === c.label) continue;
    const u = await prisma.ledgerEntry.updateMany({ where: { categoryRaw: r.categoryRaw }, data: { categoryRaw: c.label, categoryCode: c.code } });
    n += u.count;
  }
  // même libellé que la catégorie mais sans code : on met le code (filtres et listes cohérents)
  for (const c of cats) n += (await prisma.ledgerEntry.updateMany({ where: { categoryRaw: c.label, categoryCode: null }, data: { categoryCode: c.code } })).count;
  await prisma.setting.upsert({ where: { key: KEY }, create: { key: KEY, value: n }, update: {} });
  return n;
}

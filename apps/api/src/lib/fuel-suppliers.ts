/**
 * Fournisseurs dont les factures vont TOUJOURS en « Carburant » + poste E-02 (ex. recharges Tesla payées en Visa,
 * une facture PDF par paiement). Sans cette règle, la catégorie dépendait de l'historique du fournisseur et le poste
 * restait vide, à remplir à la main.
 *
 * Exception : les abonnements Tesla à 9,99 € par mois (options du véhicule) ne sont pas du carburant.
 */
import type { Prisma } from '@prisma/client';

export const FUEL_CATEGORY = 'carburant';
export const FUEL_POST_REF = 'E-02';

const norm = (s: string | null | undefined) => (s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Facture de recharge Tesla : fournisseur Tesla, hors abonnement mensuel de 9,99 €. */
export function isTeslaCharging(d: { supplierName?: string | null; ttc?: number | null }): boolean {
  if (!/\btesla\b/.test(norm(d.supplierName))) return false;
  if (d.ttc != null && Math.abs(Math.abs(d.ttc) - 9.99) < 0.005) return false;
  return true;
}

/** Catégorie + poste imposés par la règle carburant, ou null. Le poste E-02 est cherché parmi les chantiers « frais généraux ». */
export async function fuelDefaults(
  db: Pick<Prisma.TransactionClient, 'worksite'>,
  d: { supplierName?: string | null; ttc?: number | null; direction?: string },
): Promise<{ categoryCode: string; worksiteId: string | null; worksiteRef: string } | null> {
  if (d.direction && d.direction !== 'purchase') return null;
  if (!isTeslaCharging(d)) return null;
  const post = await db.worksite.findFirst({ where: { ref: FUEL_POST_REF, kind: 'overhead' }, select: { id: true } });
  return { categoryCode: FUEL_CATEGORY, worksiteId: post?.id ?? null, worksiteRef: FUEL_POST_REF };
}

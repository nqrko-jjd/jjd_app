import type { Prisma } from '@prisma/client';
import { prisma } from '../db.js';
import { normalizeName } from '@jjd/shared';

/**
 * Fournisseur d'une facture reçue (Peppol, e-mail, saisie) → fiche de la liste des fournisseurs.
 * Avant, l'import gardait le nom tel qu'écrit sur la facture (« GT Light Concept BV », « Lukoil België »…) sans
 * le relier à la fiche existante : le même fournisseur apparaissait sous plusieurs noms, et une facture reçue
 * par mail puis par Peppol n'était pas reconnue comme la même.
 *
 * Ordre : n° de TVA (fiche ou facture déjà reliée avec ce n°), puis nom normalisé (sans forme juridique, accents,
 * ponctuation) s'il désigne une seule fiche fournisseur. Rien trouvé mais un n° de TVA connu : une fiche
 * fournisseur est créée (nom + TVA), pour que le fournisseur soit dans la liste.
 */

type Db = Prisma.TransactionClient | typeof prisma;

const LEGAL = /\b(srl|sprl|sa|nv|bv|bvba|vof|scomm|scs|scrl|sc|sas|sarl|gmbh|ltd|cv|cvba|comm\s*v|asbl|vzw)\b/g;
export function supplierKey(name: string | null | undefined): string {
  return (name ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(LEGAL, ' ')
    .replace(/[^a-z0-9]/g, '');
}
/** N° de TVA comparable : chiffres seuls (BE0600.938.853 = 0600938853 = BE 600938853). */
export function vatKey(vat: string | null | undefined): string {
  const d = (vat ?? '').replace(/\D/g, '');
  return d.length >= 9 ? d.replace(/^0+/, '') : '';
}

export async function resolveSupplier(db: Db, input: { name?: string | null; vat?: string | null }, opts: { create?: boolean } = {}): Promise<{ id: string; name: string } | null> {
  const vk = vatKey(input.vat);
  const nk = supplierKey(input.name);
  if (!vk && nk.length < 3) return null;
  const contacts = await db.contact.findMany({ select: { id: true, name: true, vat: true, type: true } });
  if (vk) {
    const byVat = contacts.filter((c) => vatKey(c.vat) === vk);
    const sup = byVat.filter((c) => c.type === 'supplier' || c.type === 'both');
    const hit = sup.length === 1 ? sup[0] : byVat.length === 1 ? byVat[0] : undefined;
    if (hit) return { id: hit.id, name: hit.name };
    // une facture déjà reliée à une fiche avec ce n° de TVA
    const prev = await db.ledgerEntry.findMany({ where: { supplierVat: { not: null }, contactId: { not: null } }, select: { supplierVat: true, contactId: true, contact: { select: { name: true } } }, orderBy: { createdAt: 'desc' }, take: 5000 });
    const p = prev.find((e) => vatKey(e.supplierVat) === vk);
    if (p?.contactId) return { id: p.contactId, name: p.contact?.name ?? input.name ?? '' };
  }
  if (nk.length >= 3) {
    const byName = contacts.filter((c) => (c.type === 'supplier' || c.type === 'both') && supplierKey(c.name) === nk);
    if (byName.length === 1) {
      const c = byName[0]!;
      if (vk && !vatKey(c.vat)) await db.contact.update({ where: { id: c.id }, data: { vat: input.vat } }).catch(() => undefined);
      return { id: c.id, name: c.name };
    }
  }
  if (opts.create && vk && input.name?.trim()) {
    const c = await db.contact.create({ data: { name: input.name.trim(), normalizedName: normalizeName(input.name.trim()), type: 'supplier', vat: input.vat ?? null } });
    return { id: c.id, name: c.name };
  }
  return null;
}

/** Rattrapage : les dépenses sans fiche fournisseur sont reliées quand le fournisseur est reconnu avec certitude. */
export async function linkUnlinkedSuppliers(): Promise<number> {
  const KEY = 'supplierResolve1';
  if (await prisma.setting.findUnique({ where: { key: KEY } })) return 0;
  const rows = await prisma.ledgerEntry.findMany({
    where: { contactId: null, direction: { in: ['purchase', 'credit_note', 'delivery_slip'] }, OR: [{ supplierVat: { not: null } }, { supplierName: { not: null } }], source: { not: 'demo' } },
    select: { id: true, supplierName: true, supplierVat: true },
  });
  let n = 0;
  for (const r of rows) {
    const hit = await resolveSupplier(prisma, { name: r.supplierName, vat: r.supplierVat });
    if (!hit) continue;
    await prisma.ledgerEntry.update({ where: { id: r.id }, data: { contactId: hit.id, supplierName: hit.name } });
    n++;
  }
  await prisma.setting.upsert({ where: { key: KEY }, create: { key: KEY, value: String(n) }, update: { value: String(n) } });
  return n;
}

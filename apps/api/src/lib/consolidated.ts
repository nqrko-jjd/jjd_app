import type { Prisma } from '@prisma/client';
import { prisma } from '../db.js';
import { round2 } from '@jjd/shared';
import { allWorksitesTransport } from './vehicle-cost.js';
import { expandAllocations, allocationSelect } from './ledger-allocation.js';

/**
 * P&L consolidé — reproduit l'onglet « Dashboard Général » du fichier Excel.
 * CA par entité (JJD / Tonton / M7), dépenses ventilées, résultat, marge.
 * Le partage des bénéfices est calculé à part (réservé aux associés).
 */

const norm = (s: string | null) => (s ?? '').toLowerCase().trim();
// Égalité stricte : "Non Payé" contient "Payé" comme sous-chaîne, un .includes() les confondrait.
export const isPaid = (s: string | null) => norm(s) === 'payé';

/** Ce que l'écriture d'une facture fait réellement entrer : tout si elle est payée, sinon la part déjà versée si la facture est
 *  « payée partiellement » (un mouvement d'argent existe : il doit compter dans l'encaissé et la marge), sinon rien. */
export type PaidShareInput = { paymentStatus: string | null; document?: { status: string; paidAmount: number; totalTtc: number } | null };
export function paidFraction(e: PaidShareInput): number {
  if (isPaid(e.paymentStatus)) return 1;
  const d = e.document;
  if (d && d.status === 'partial' && d.totalTtc > 0 && d.paidAmount > 0) return Math.min(1, d.paidAmount / d.totalTtc);
  return 0;
}
/** Filtre Prisma : écritures payées OU rattachées à une facture payée partiellement. */
export const PAID_OR_PARTIAL: Prisma.LedgerEntryWhereInput = { OR: [{ paymentStatus: 'Payé' }, { document: { is: { status: 'partial' } } }] };
export const PAID_SHARE_SELECT = { paymentStatus: true, document: { select: { status: true, paidAmount: true, totalTtc: true } } } as const;

export function entityOf(cat: string | null, wsEntity: string | null): 'jjd' | 'tonton' | 'm7' | 'autre' {
  const c = norm(cat);
  if (c.includes('tonton')) return 'tonton';
  if (c.includes('m7')) return 'm7';
  if (c.includes('jjd') || c.includes('julien') || c.includes('ouvrier')) return 'jjd';
  if (wsEntity === 'tonton' || wsEntity === 'm7' || wsEntity === 'jjd') return wsEntity;
  return 'autre';
}

/**
 * Rémunération versée à un ouvrier JJD pointé (payé à la journée sur base du
 * pointage, puis facturé) — à distinguer de « Rémunération - Julien/Tonton »
 * (associés) et « Rémunération - M7 » (ancien associé, reclassé sous-traitance :
 * il ne pointe pas, sa facture s'ajoute au coût du chantier sans remplacer rien).
 */
export function isOuvrierRemuneration(cat: string | null): boolean {
  const c = norm(cat);
  return c === 'rémunération - ouvrier' || c === 'remuneration - ouvrier';
}

/**
 * Une note de crédit peut réduire une vente ("Note de crédit vente") ou un achat
 * ("Note de crédit") — le montant (déjà négatif) doit rejoindre le bon camp
 * (CA / coût), sinon vente et achat se neutralisent l'un l'autre à tort.
 */
export function isCreditNoteSale(cat: string | null): boolean {
  return norm(cat).includes('vente');
}

/**
 * Crédit / leasing véhicule : un financement, pas une dépense d'exploitation — seuls
 * les frais/intérêts réels (déjà dans « Charges ») comptent comme charge. Le capital
 * emprunté ou remboursé n'entre donc pas dans le calcul des dépenses.
 */
export function isVehicleFinancing(cat: string | null): boolean {
  return norm(cat) === 'crédit auto' || norm(cat) === 'credit auto';
}

/**
 * TVA (versements à l'État et remboursements du SPF Finances) : le compte de résultat est HORS TVA — ces mouvements n'en
 * font pas partie. Ils sont souvent remboursés (crédit de TVA) et ont parfois été saisis avec le mauvais signe ; on les
 * sort du résultat et on les montre à part.
 */
export function isVat(cat: string | null): boolean {
  return norm(cat) === 'tva';
}

/**
 * Montant HT signé : une note de crédit (fournisseur ou client) est TOUJOURS négative — elle réduit les achats (de l'argent
 * pour nous) ou le CA — quel que soit le signe sous lequel elle a été saisie ou importée.
 */
export function htOf(e: { direction: string; ht: number }): number {
  return e.direction === 'credit_note' ? -Math.abs(e.ht) : e.ht;
}

/** Bordereau déjà relié à sa facture : la facture porte la dépense, le bordereau ne compte pas une seconde fois. */
export function isLinkedSlip(e: { direction: string; linkedInvoiceId?: string | null }): boolean {
  return e.direction === 'delivery_slip' && !!e.linkedInvoiceId;
}

/** Factures GT Light Concept (« Rémunération - Tonton ») : apporteur d'affaires / gestion de chantiers — une dépense normale,
 *  montrée sur sa propre ligne pour la suivre (le comptable la passe en sous-traitance générale). */
export function isGtLight(cat: string | null): boolean {
  return norm(cat).replace('remuneration', 'rémunération') === 'rémunération - tonton';
}

/** Regroupe une catégorie de dépense dans une section du compte de résultat. */
export function section(cat: string | null): string {
  const c = norm(cat);
  if (c.includes('m7')) return 'sous_traitance';
  if (isGtLight(cat)) return 'gt_light';
  if (c.startsWith('rémunération') || c.startsWith('remuneration')) return 'salaires';
  if (c.includes('sous-trait')) return 'sous_traitance';
  if (c.startsWith('matériel') || c.startsWith('materiel')) return 'materiel';
  if (['location matériel', 'location materiel', 'container/décheterie', 'container/decheterie'].includes(c)) return 'chantier_divers';
  if (['carburant', 'charges véhicules', 'charges vehicules', 'assurances auto', 'achat véhicule', 'achat vehicule', 'crédit auto', 'credit auto'].includes(c)) return 'vehicules';
  if (['loyer', 'garantie locative', 'charges'].includes(c)) return 'charges_fixes';
  if (['tva', 'impot', 'impôt'].includes(c)) return 'fiscal';
  if (c.includes('note de crédit') || c.includes('note de credit')) return 'notes_credit';
  return 'autres';
}

export const SECTION_LABEL: Record<string, string> = {
  materiel: 'Matériel',
  sous_traitance: 'Sous-traitance',
  chantier_divers: 'Location / décheterie',
  salaires: 'Rémunérations',
  gt_light: 'GT Light (apporteur d’affaires / gestion)',
  vehicules: 'Véhicules',
  charges_fixes: 'Charges fixes',
  fiscal: 'TVA / impôts',
  notes_credit: 'Notes de crédit',
  autres: 'Autres',
};

export interface ConsolidatedInput {
  year?: number;
  month?: number; // 1-12
  entity?: 'jjd' | 'tonton' | 'm7';
}

export async function consolidatedPnl(input: ConsolidatedInput) {
  const where: Record<string, unknown> = { source: { not: 'demo' } };
  // période = date de la pièce (comme le comptable et la page Analyse) — la colonne « année » importée de l'Excel
  // est vide sur certaines lignes et rattache d'autres à l'exercice précédent
  if (input.year) where.date = { gte: new Date(Date.UTC(input.year, 0, 1)), lt: new Date(Date.UTC(input.year + 1, 0, 1)) };
  if (input.month && input.year) {
    where.date = {
      gte: new Date(Date.UTC(input.year, input.month - 1, 1)),
      lt: new Date(Date.UTC(input.year, input.month, 1)),
    };
  }

  const entries = await prisma.ledgerEntry.findMany({
    where,
    select: { direction: true, ht: true, categoryRaw: true, linkedInvoiceId: true, worksite: { select: { entity: true } } },
  });

  const revenueByEntity: Record<string, number> = { jjd: 0, tonton: 0, m7: 0, autre: 0 };
  const creditNoteSales = { jjd: 0, tonton: 0, m7: 0, autre: 0 } as Record<string, number>;
  const expenseSections = new Map<string, { total: number; lines: Map<string, number> }>();
  let labour = 0;
  // Une note de crédit d'achat n'est pas une dépense (c'est un fournisseur qui nous doit de
  // l'argent) — elle réduit le total des dépenses mais n'apparaît pas comme sa propre catégorie.
  let creditNoteAchatTotal = 0;
  let vatNet = 0; // hors résultat : versé (+) / remboursé (−) tel que saisi
  let linkedSlips = 0;

  for (const e of entries) {
    if (isLinkedSlip(e)) { linkedSlips += e.ht; continue; }
    if (isVat(e.categoryRaw)) { vatNet += e.ht; continue; }
    const ent = entityOf(e.categoryRaw, e.worksite?.entity ?? null);
    if (input.entity && ent !== input.entity && ent !== 'autre') continue;

    if (e.direction === 'sale') {
      revenueByEntity[ent] = (revenueByEntity[ent] ?? 0) + e.ht;
    } else if (e.direction === 'credit_note' && isCreditNoteSale(e.categoryRaw)) {
      creditNoteSales[ent] = (creditNoteSales[ent] ?? 0) + htOf(e);
    } else if (e.direction === 'credit_note') {
      if (!isVehicleFinancing(e.categoryRaw)) creditNoteAchatTotal += htOf(e);
    } else if (isVehicleFinancing(e.categoryRaw)) {
      // crédit/leasing véhicule : financement, pas une dépense d'exploitation
      continue;
    } else {
      // achat -> dépense
      const sec = section(e.categoryRaw);
      if (sec === 'salaires') labour += e.ht;
      const bucket = expenseSections.get(sec) ?? { total: 0, lines: new Map() };
      bucket.total += e.ht;
      bucket.lines.set(e.categoryRaw ?? '(sans catégorie)', (bucket.lines.get(e.categoryRaw ?? '(sans catégorie)') ?? 0) + e.ht);
      expenseSections.set(sec, bucket);
    }
  }

  // main-d'œuvre non facturée en interne : pointages validés (hors ce qui est déjà en "Rémunération")
  const timeAgg = await prisma.timeEntry.aggregate({
    where: {
      status: { in: ['approved', 'submitted'] },
      source: { not: 'demo' },
      ...(input.year ? { date: { gte: new Date(Date.UTC(input.year, (input.month ?? 1) - 1, 1)), lt: input.month ? new Date(Date.UTC(input.year, input.month, 1)) : new Date(Date.UTC(input.year + 1, 0, 1)) } } : {}),
    },
    _sum: { amount: true },
  });

  const revenueTotal = round2(Object.values(revenueByEntity).reduce((a, b) => a + b, 0));
  const creditNoteTotal = round2(Object.values(creditNoteSales).reduce((a, b) => a + b, 0));
  const netRevenue = round2(revenueTotal + creditNoteTotal);

  const sections = [...expenseSections.entries()]
    .map(([key, v]) => ({
      key,
      label: SECTION_LABEL[key] ?? key,
      total: round2(v.total),
      lines: [...v.lines.entries()].map(([label, amount]) => ({ label, amount: round2(amount) })).sort((a, b) => b.amount - a.amount),
    }))
    .sort((a, b) => b.total - a.total);

  const expenseTotal = round2(sections.reduce((a, s) => a + s.total, 0) + creditNoteAchatTotal);
  const result = round2(netRevenue - expenseTotal);
  const margin = netRevenue > 0 ? round2((result / netRevenue) * 100) : null;

  return {
    filters: input,
    revenue: {
      total: revenueTotal,
      byEntity: Object.fromEntries(Object.entries(revenueByEntity).map(([k, v]) => [k, round2(v)])),
      creditNotes: creditNoteTotal,
      net: netRevenue,
    },
    expenses: { total: expenseTotal, sections, creditNotesAchat: round2(creditNoteAchatTotal) },
    labour: round2(labour),
    excluded: { vat: round2(vatNet), linkedDeliverySlips: round2(linkedSlips) },
    timesheetLabour: round2(timeAgg._sum.amount ?? 0),
    result,
    margin,
  };
}

/**
 * Partage des bénéfices — réservé aux associés.
 * Reproduit les onglets « Calculs détails JJD » / « Calculs Tonton » :
 * somme des marges RÉELLES par chantier (CA encaissé − matériaux − main-d'œuvre),
 * groupée par entité. Bénéfice JJD ÷ 2 (David & Julien) ; bénéfice Tonton, la
 * « Part GT » = ÷ 3.
 */
export async function profitShare(_year?: number) {
  const [worksites, buysRaw, salesRaw, creditNotesRaw0, times, transportMap, materielTontonAgg, dejaPayeTontonAgg] = await Promise.all([
    prisma.worksite.findMany({ where: { kind: 'project', source: { not: 'demo' } }, select: { id: true, entity: true, ref: true, title: true } }),
    prisma.ledgerEntry.findMany({
      where: { direction: 'purchase', worksiteId: { not: null }, source: { not: 'demo' } },
      select: { worksiteId: true, ht: true, categoryRaw: true, allocations: allocationSelect },
    }),
    prisma.ledgerEntry.findMany({
      where: { direction: 'sale', ...PAID_OR_PARTIAL, worksiteId: { not: null }, source: { not: 'demo' } },
      select: { worksiteId: true, ht: true, ...PAID_SHARE_SELECT },
    }),
    // Notes de crédit : réduisent le CA encaissé si "vente" (et payées), sinon le coût matériaux.
    prisma.ledgerEntry.findMany({
      where: { direction: 'credit_note', worksiteId: { not: null }, source: { not: 'demo' } },
      select: { worksiteId: true, ht: true, categoryRaw: true, paymentStatus: true, allocations: allocationSelect },
    }),
    prisma.timeEntry.groupBy({ by: ['worksiteId'], where: { status: { in: ['approved', 'submitted'] }, worksiteId: { not: null }, source: { not: 'demo' } }, _sum: { amount: true } }),
    allWorksitesTransport(),
    // Matériel que Tonton achète pour un chantier via sa société puis nous refacture (à
    // rembourser en plus de sa part de bénéfice — ce n'est pas une prestation).
    prisma.ledgerEntry.aggregate({ where: { direction: 'purchase', categoryRaw: 'Matériel - Tonton', source: { not: 'demo' } }, _sum: { ht: true } }),
    // Déjà versé sur son bénéfice (factures "Rémunération - Tonton" à sa société GT Light Concept).
    prisma.ledgerEntry.aggregate({ where: { direction: 'purchase', categoryRaw: 'Rémunération - Tonton', source: { not: 'demo' } }, _sum: { ht: true } }),
  ]);
  // "Rémunération - Ouvrier" (ouvriers JJD pointés) remplace l'estimation par pointage plutôt
  // que de s'y ajouter (sinon double compte). Les autres achats — dont "Rémunération -
  // Julien/Tonton/M7", personnes distinctes des ouvriers pointés — s'additionnent normalement.
  // une facture répartie entre plusieurs chantiers compte pour la part de chacun
  const buys = expandAllocations(buysRaw);
  const creditNotesRaw = expandAllocations(creditNotesRaw0);
  const buyMap = new Map<string, number>();
  const invoicedLabourMap = new Map<string, number>();
  for (const b of buys) {
    if (!b.worksiteId || isVehicleFinancing(b.categoryRaw)) continue;
    const target = isOuvrierRemuneration(b.categoryRaw) ? invoicedLabourMap : buyMap;
    target.set(b.worksiteId, (target.get(b.worksiteId) ?? 0) + b.ht);
  }
  const sellMap = new Map<string, number>();
  for (const s of salesRaw) {
    if (!s.worksiteId) continue;
    sellMap.set(s.worksiteId, (sellMap.get(s.worksiteId) ?? 0) + s.ht * paidFraction(s));
  }
  for (const c of creditNotesRaw) {
    if (!c.worksiteId || isVehicleFinancing(c.categoryRaw)) continue;
    if (isCreditNoteSale(c.categoryRaw)) {
      if (isPaid(c.paymentStatus)) sellMap.set(c.worksiteId, (sellMap.get(c.worksiteId) ?? 0) + -Math.abs(c.ht)); // note de crédit : toujours négative
    } else {
      buyMap.set(c.worksiteId, (buyMap.get(c.worksiteId) ?? 0) + -Math.abs(c.ht)); // note de crédit : toujours négative
    }
  }
  const timeMap = new Map(times.map((t) => [t.worksiteId, t._sum.amount ?? 0]));

  const totals: Record<string, { worksites: number; profit: number }> = {
    jjd: { worksites: 0, profit: 0 },
    tonton: { worksites: 0, profit: 0 },
    m7: { worksites: 0, profit: 0 },
  };
  // Détail par chantier — pour pouvoir vérifier le calcul plutôt que de se fier au seul total
  // (demandé après la correction en masse de factures/doublons qui alimentent ce calcul).
  const detailsByEntity: Record<string, { id: string; ref: string; title: string; sell: number; buy: number; labour: number; transport: number; profit: number }[]> = {
    jjd: [], tonton: [], m7: [],
  };

  for (const w of worksites) {
    const ent = (w.entity as keyof typeof totals) ?? 'jjd';
    if (!totals[ent]) continue;
    const invoicedLabour = invoicedLabourMap.get(w.id) ?? 0;
    const labourCost = invoicedLabour > 0 ? invoicedLabour : (timeMap.get(w.id) ?? 0);
    const sell = sellMap.get(w.id) ?? 0;
    const buy = buyMap.get(w.id) ?? 0;
    const transport = transportMap.get(w.id) ?? 0;
    const profit = sell - buy - labourCost - transport;
    totals[ent].worksites += 1;
    totals[ent].profit += profit;
    if (sell !== 0 || buy !== 0 || labourCost !== 0 || transport !== 0) {
      detailsByEntity[ent]!.push({ id: w.id, ref: w.ref, title: w.title, sell: round2(sell), buy: round2(buy), labour: round2(labourCost), transport: round2(transport), profit: round2(profit) });
    }
  }
  for (const key of Object.keys(detailsByEntity)) detailsByEntity[key]!.sort((a, b) => b.profit - a.profit);

  const jjdProfit = round2(totals.jjd!.profit);
  const tontonProfit = round2(totals.tonton!.profit);

  return {
    year: _year ?? null,
    jjd: {
      worksites: totals.jjd!.worksites,
      profit: jjdProfit,
      david: round2(jjdProfit / 2),
      julien: round2(jjdProfit / 2),
    },
    tonton: {
      worksites: totals.tonton!.worksites,
      profit: tontonProfit,
      partGt: round2(tontonProfit / 3),
      resteJjd: round2(tontonProfit - tontonProfit / 3),
      // Solde = sa part de bénéfice + le matériel qu'il a avancé − ce qu'on lui a déjà versé.
      // Positif = on lui doit encore de l'argent ; négatif = on a payé plus que ce qu'il fallait.
      materielTonton: round2(materielTontonAgg._sum.ht ?? 0),
      dejaPayeTonton: round2(dejaPayeTontonAgg._sum.ht ?? 0),
      solde: round2(tontonProfit / 3 + (materielTontonAgg._sum.ht ?? 0) - (dejaPayeTontonAgg._sum.ht ?? 0)),
      details: detailsByEntity.tonton,
    },
    m7: { worksites: totals.m7!.worksites, profit: round2(totals.m7!.profit), details: detailsByEntity.m7 },
  };
}

/**
 * Prévisionnel « reste à facturer » — devis explicitement marqués "accepté", nets du
 * montant déjà facturé (factures émises − notes de crédit) sur le même chantier. Sert à
 * estimer le chiffre d'affaires qui va encore rentrer sur du travail déjà acté, pour
 * anticiper les dépenses de fin d'année (éviter un bénéfice taxable trop élevé).
 * Choix assumé le 2026-10-01 : seul le statut du DEVIS compte (pas celui du chantier,
 * moins fiable — ex. chantier "planifié" avec un devis resté "envoyé").
 */
export async function forecastReceivable() {
  const [acceptedQuotes, invoices, ledgerSales, worksites] = await Promise.all([
    prisma.document.findMany({
      where: { kind: 'quote', status: 'accepted', source: { not: 'demo' } },
      select: { id: true, worksiteId: true, totalHt: true, number: true, title: true, billingName: true, contact: { select: { name: true } } },
    }),
    prisma.document.findMany({
      where: { kind: { in: ['invoice', 'deposit_invoice'] }, status: { not: 'draft' }, source: { not: 'demo' } },
      select: { worksiteId: true, totalHt: true, parentId: true, title: true, status: true },
    }),
    // facturé par chantier = grand livre (même base que la fiche chantier) : il reprend aussi les factures importées de l'Excel,
    // qui n'ont pas de Document ; les factures et notes de crédit créées dans l'appli y sont synchronisées.
    prisma.ledgerEntry.findMany({
      where: { direction: { in: ['sale', 'credit_note'] }, worksiteId: { not: null } },
      select: { worksiteId: true, ht: true, direction: true, categoryRaw: true },
    }),
    prisma.worksite.findMany({ where: { kind: 'project', source: { not: 'demo' } }, select: { id: true, ref: true, title: true, status: true } }),
  ]);
  const worksiteLabel = new Map(worksites.map((w) => [w.id, { ref: w.ref, title: w.title }]));

  const invoicedByWorksite = new Map<string, number>();
  const invoicedByParent = new Map<string, number>();
  for (const inv of invoices) {
    if (inv.parentId) invoicedByParent.set(inv.parentId, (invoicedByParent.get(inv.parentId) ?? 0) + inv.totalHt);
  }
  for (const e of ledgerSales) {
    if (e.direction === 'credit_note' && !isCreditNoteSale(e.categoryRaw)) continue; // avoir d'achat : n'est pas du facturé client
    invoicedByWorksite.set(e.worksiteId!, (invoicedByWorksite.get(e.worksiteId!) ?? 0) + htOf(e)); // notes de crédit : toujours négatives
  }

  // Mêmes règles que la fiche chantier (worksite-margin) : un devis « facture de solde » ne s'ajoute pas au devis
  // principal, et un chantier terminé (Facturé / Clôturé) ou dont la facture de solde est payée n'a plus rien à facturer.
  const isSolde = (t: string | null) => /\bsolde\b/i.test(t ?? '');
  const hasMainQuote = new Set(acceptedQuotes.filter((q) => q.worksiteId && !isSolde(q.title)).map((q) => q.worksiteId!));
  const finished = new Set([
    ...worksites.filter((w) => ['invoiced', 'closed'].includes(w.status ?? '')).map((w) => w.id),
    ...invoices.filter((i) => i.worksiteId && i.status === 'paid' && isSolde(i.title)).map((i) => i.worksiteId!),
  ]);
  const quotedByWorksite = new Map<string, number>();
  const orphanQuotes: { id: string; totalHt: number; number: string | null; subject: string | null; client: string | null }[] = [];
  for (const q of acceptedQuotes) {
    if (q.worksiteId && (finished.has(q.worksiteId) || (isSolde(q.title) && hasMainQuote.has(q.worksiteId)))) continue;
    if (q.worksiteId) quotedByWorksite.set(q.worksiteId, (quotedByWorksite.get(q.worksiteId) ?? 0) + q.totalHt);
    else orphanQuotes.push({ id: q.id, totalHt: q.totalHt, number: q.number, subject: q.title, client: q.billingName ?? q.contact?.name ?? null });
  }

  // documentId/number/client/subject : seulement pour un devis sans chantier — pour le retrouver et lui imputer un R- depuis la page Finances
  const items: { worksiteId: string | null; ref: string; title: string; quotedHt: number; invoicedHt: number; remaining: number; documentId?: string; number?: string | null; client?: string | null; subject?: string | null }[] = [];
  for (const [worksiteId, quotedHt] of quotedByWorksite) {
    const invoicedHt = invoicedByWorksite.get(worksiteId) ?? 0;
    const remaining = round2(Math.max(0, quotedHt - invoicedHt));
    if (remaining <= 0.01) continue;
    const label = worksiteLabel.get(worksiteId);
    items.push({ worksiteId, ref: label?.ref ?? '—', title: label?.title ?? '—', quotedHt: round2(quotedHt), invoicedHt: round2(invoicedHt), remaining });
  }
  // Devis accepté pas (encore) rattaché à un chantier : on ne peut rapprocher que les
  // factures directement issues de ce devis (lien de filiation parentId), pas par chantier.
  for (const q of orphanQuotes) {
    const invoicedHt = invoicedByParent.get(q.id) ?? 0;
    const remaining = round2(Math.max(0, q.totalHt - invoicedHt));
    if (remaining <= 0.01) continue;
    items.push({ worksiteId: null, ref: '—', title: 'Devis sans chantier lié', quotedHt: round2(q.totalHt), invoicedHt: round2(invoicedHt), remaining, documentId: q.id, number: q.number, client: q.client, subject: q.subject });
  }
  items.sort((a, b) => b.remaining - a.remaining);

  return { total: round2(items.reduce((s, i) => s + i.remaining, 0)), items };
}

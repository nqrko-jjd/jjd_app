import { marketQuotes, isFinishedWorksite, documentDueTtc } from './figures.js';
import { creditedTtcMap } from './documents.js';
import { computeWorksiteMargin, type Entity, type WorksiteMargin } from '@jjd/shared';
import { prisma } from '../db.js';
import { worksiteTransport, type WorksiteTransport } from './vehicle-cost.js';
import { invoiceWorksiteAllocation } from './invoice-allocation.js';
import { expandAllocations, allocationSelect } from './ledger-allocation.js';
import { isOuvrierRemuneration, isCreditNoteSale, isVehicleFinancing, paidFraction, htOf } from './consolidated.js';

/**
 * « Devisé HT » d'un chantier d'après les devis présents dans le logiciel : devis émis et
 * acceptés ; à défaut d'acceptés, les devis envoyés (en attente). Les devis refusés, expirés
 * ou encore en brouillon ne comptent pas. Un chantier sans devis dans le logiciel garde le
 * montant historique importé d'Excel (`Worksite.quotedHt`).
 */
export interface WorksiteMarket { quotedHt: number | null; acceptedHt: number; finished: boolean }

/**
 * Marché d'un chantier, d'après les devis du logiciel — règle unique (lib/figures.ts) pour la fiche, la liste, le prévisionnel
 * Finances : `quotedHt` = devis acceptés (à défaut, devis envoyés), `acceptedHt` = devis acceptés seulement (base du « reste à
 * facturer »), les devis « facture de solde » ne s'ajoutant pas au devis principal ; `finished` = chantier Facturé / Clôturé ou
 * facture de solde payée (plus rien à facturer).
 */
export async function worksiteMarketBatch(worksiteIds: string[]): Promise<Map<string, WorksiteMarket>> {
  const out = new Map<string, WorksiteMarket>();
  if (worksiteIds.length === 0) return out;
  const [quotes, worksites, soldeInvoices] = await Promise.all([
    prisma.document.findMany({
      where: { kind: 'quote', worksiteId: { in: worksiteIds }, lockedAt: { not: null }, status: { in: ['accepted', 'sent'] }, source: { not: 'demo' } },
      select: { worksiteId: true, status: true, totalHt: true, title: true },
    }),
    prisma.worksite.findMany({ where: { id: { in: worksiteIds } }, select: { id: true, status: true } }),
    prisma.document.findMany({
      where: { kind: { in: ['invoice', 'deposit_invoice'] }, worksiteId: { in: worksiteIds }, status: 'paid' },
      select: { worksiteId: true, status: true, title: true },
    }),
  ]);
  const accepted = new Map<string, number>();
  const sent = new Map<string, number>();
  for (const q of marketQuotes(quotes)) {
    if (!q.worksiteId) continue;
    const m = q.status === 'accepted' ? accepted : sent;
    m.set(q.worksiteId, (m.get(q.worksiteId) ?? 0) + q.totalHt);
  }
  const statusOf = new Map(worksites.map((w) => [w.id, w.status]));
  for (const id of worksiteIds) {
    const a = accepted.get(id);
    const v = a ?? sent.get(id);
    out.set(id, {
      quotedHt: v != null ? Math.round(v * 100) / 100 : null,
      acceptedHt: Math.round((a ?? 0) * 100) / 100,
      finished: isFinishedWorksite(statusOf.get(id), soldeInvoices.filter((d) => d.worksiteId === id)),
    });
  }
  return out;
}

/** Montant devisé par chantier (voir worksiteMarketBatch). */
export async function worksiteQuotedHtBatch(worksiteIds: string[]): Promise<Map<string, number>> {
  const market = await worksiteMarketBatch(worksiteIds);
  const out = new Map<string, number>();
  for (const [id, m] of market) if (m.quotedHt != null) out.set(id, m.quotedHt);
  return out;
}

/** Remplace `quotedHt` par le total des devis du logiciel quand il y en a (voir ci-dessus). */
export async function withQuotedFromDocuments<T extends { id: string; quotedHt: number | null }>(rows: T[]): Promise<T[]> {
  const quoted = await worksiteQuotedHtBatch(rows.map((r) => r.id));
  return rows.map((r) => (quoted.has(r.id) ? { ...r, quotedHt: quoted.get(r.id)! } : r));
}

/**
 * Facturé HT par chantier — juste la partie "CA vente" de worksiteMargin(), en un seul aller-
 * retour DB pour toute une liste (page Chantiers) plutôt qu'un worksiteMargin() complet par ligne
 * (qui ferait 4+ requêtes par chantier, bien trop coûteux sur une liste).
 */
export async function worksiteInvoicedHtBatch(worksiteIds: string[]): Promise<Map<string, number>> {
  const totals = new Map<string, number>();
  if (worksiteIds.length === 0) return totals;
  const ledger = await prisma.ledgerEntry.findMany({
    where: { worksiteId: { in: worksiteIds }, direction: { in: ['sale', 'credit_note'] } },
    select: { worksiteId: true, ht: true, direction: true, categoryRaw: true },
  });
  for (const e of ledger) {
    if (!e.worksiteId) continue;
    if (e.direction === 'sale' || (e.direction === 'credit_note' && isCreditNoteSale(e.categoryRaw))) {
      totals.set(e.worksiteId, (totals.get(e.worksiteId) ?? 0) + htOf(e));
    }
  }
  return totals;
}

/**
 * Marge réelle d'un chantier, calculée à partir des lignes du grand livre
 * (CA vente / coût achat) et du pointage validé (coût main-d'œuvre).
 */
/** Une ligne = un ouvrier, un jour (plusieurs pointages le même jour sont cumulés). */
export interface WorksiteLabourDay {
  date: string; // YYYY-MM-DD
  personId: string;
  personName: string;
  hours: number;
  amount: number;
  pending: boolean; // au moins un pointage encore "submitted" (pas validé bureau)
}

export interface WorksiteMarginFull extends WorksiteMargin {
  /** Factures de vente émises et pas encore payées (TVAC, part déjà versée déduite) : ce que le client doit encore. */
  toCollectTtc: number;
  toCollectCount: number;
  transport: WorksiteTransport;
  labour: WorksiteLabourDay[];
}

/** Détail main-d'œuvre par jour/ouvrier pour ce chantier : heures pointées ici + part de la garantie « jour presté »
 *  (complément jusqu'à `dailyHours`, tout sur ce chantier s'il est seul ce jour-là, sinon au prorata des heures). */
export async function worksiteLabourDetail(worksiteId: string): Promise<WorksiteLabourDay[]> {
  const entries = await prisma.timeEntry.findMany({
    where: { worksiteId, status: { in: ['approved', 'submitted'] }, date: { not: null } },
    select: {
      date: true, hours: true, amount: true, status: true, rateUsed: true, source: true,
      person: { select: { id: true, displayName: true, firstName: true, dailyHours: true, hourlyRate: true } },
    },
    orderBy: { date: 'asc' },
  });

  const byKey = new Map<string, WorksiteLabourDay & { liveHours: number; dailyHours: number; defaultRate: number | null; imported: boolean }>();
  for (const e of entries) {
    const date = e.date!.toISOString().slice(0, 10);
    const key = `${date}|${e.person.id}`;
    const row = byKey.get(key) ?? {
      date, personId: e.person.id, personName: e.person.displayName || e.person.firstName,
      hours: 0, amount: 0, pending: false,
      liveHours: 0, dailyHours: e.person.dailyHours ?? 10, defaultRate: e.person.hourlyRate ?? null, imported: true,
    };
    row.hours += e.hours ?? 0;
    row.amount += e.amount ?? 0;
    if (e.source !== 'xlsx') { row.imported = false; row.liveHours += e.hours ?? 0; } // la garantie ne vaut que pour les pointages de l'appli
    if (e.status === 'submitted') row.pending = true;
    byKey.set(key, row);
  }

  // Garantie « jour presté » : un jour presté est payé au moins `dailyHours` (10 h). Le complément est imputé au chantier du jour
  // quand l'ouvrier n'a travaillé que sur celui-ci ; s'il a pointé sur plusieurs chantiers, il est réparti au prorata des heures.
  const days = [...byKey.values()].filter((r) => !r.imported);
  if (days.length) {
    const personIds = [...new Set(days.map((r) => r.personId))];
    const dates = days.map((r) => r.date).sort();
    const all = await prisma.timeEntry.findMany({
      where: { personId: { in: personIds }, status: { in: ['approved', 'submitted'] }, date: { gte: new Date(`${dates[0]}T00:00:00Z`), lte: new Date(`${dates[dates.length - 1]}T00:00:00Z`) } },
      select: { personId: true, date: true, hours: true, amount: true, rateUsed: true, source: true },
    });
    const dayTotals = new Map<string, { hours: number; amount: number; rate: number | null }>();
    for (const e of all) {
      if (e.source === 'xlsx' || !e.date) continue;
      const k = `${e.date.toISOString().slice(0, 10)}|${e.personId}`;
      const t = dayTotals.get(k) ?? { hours: 0, amount: 0, rate: null };
      t.rate = t.rate ?? e.rateUsed ?? null; // taux du jour, tous chantiers confondus (comme le décompte de l'ouvrier)
      t.hours += e.hours ?? 0;
      t.amount += e.amount ?? 0;
      dayTotals.set(k, t);
    }
    for (const r of days) {
      const total = dayTotals.get(`${r.date}|${r.personId}`) ?? { hours: r.liveHours, amount: r.amount, rate: null };
      const rate = total.rate ?? r.defaultRate;
      if (!rate || total.hours <= 0) continue;
      const addHours = Math.max(0, r.dailyHours - total.hours);
      const addAmount = Math.max(0, Math.round(r.dailyHours * rate * 100) / 100 - total.amount);
      if (addAmount <= 0) continue;
      const share = r.liveHours / total.hours; // 1 si le chantier est le seul du jour
      r.hours += addHours * share;
      r.amount += addAmount * share;
    }
  }
  return [...byKey.values()]
    .map(({ liveHours: _l, dailyHours: _d, defaultRate: _f, imported: _i, ...r }) => ({ ...r, hours: Math.round(r.hours * 100) / 100, amount: Math.round(r.amount * 100) / 100 }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.personName.localeCompare(b.personName));
}

/**
 * Facture consolidée : un fournisseur regroupe parfois plusieurs bordereaux de CHANTIERS DIFFÉRENTS sur une seule facture, qui n'a qu'un chantier.
 * Le coût de chaque bordereau est reporté sur SON chantier ; ce que les bordereaux ne couvrent pas reste sur le chantier de la facture.
 * Retourne l'écart à appliquer au coût matériaux de `worksiteId` (négatif : coût qui part vers un autre chantier ; positif : coût qui arrive).
 */
export async function slipCostShift(worksiteId: string): Promise<number> {
  const involved = await prisma.ledgerEntry.findMany({
    where: {
      direction: 'delivery_slip', NOT: { linkedInvoiceId: null },
      OR: [
        { worksiteId, linkedInvoice: { is: { direction: 'purchase', OR: [{ worksiteId: null }, { worksiteId: { not: worksiteId } }] } } },
        { NOT: { worksiteId }, linkedInvoice: { is: { direction: 'purchase', worksiteId } } },
      ],
    },
    select: { linkedInvoiceId: true },
  });
  const invoiceIds = [...new Set(involved.map((s) => s.linkedInvoiceId!))];
  if (!invoiceIds.length) return 0;
  const [invoices, slips] = await Promise.all([
    prisma.ledgerEntry.findMany({ where: { id: { in: invoiceIds } }, select: { id: true, ht: true, worksiteId: true, docNumber: true, contactId: true, supplierName: true, _count: { select: { allocations: true } } } }),
    prisma.ledgerEntry.findMany({ where: { direction: 'delivery_slip', linkedInvoiceId: { in: invoiceIds } }, select: { linkedInvoiceId: true, worksiteId: true, ht: true } }),
  ]);
  let delta = 0;
  for (const inv of invoices) {
    if (inv._count.allocations) continue; // répartition enregistrée sur la fiche : elle fait foi (voir lib/ledger-allocation.ts)
    // facture déjà répartie par chantier à la saisie (une écriture par chantier, même n° de facture) : la répartition existe déjà, on n'y touche pas
    if (inv.docNumber && await prisma.ledgerEntry.count({ where: { direction: 'purchase', docNumber: inv.docNumber, id: { not: inv.id }, OR: [...(inv.contactId ? [{ contactId: inv.contactId }] : []), ...(inv.supplierName ? [{ supplierName: inv.supplierName }] : [])] } }) > 0) continue;
    const alloc = invoiceWorksiteAllocation(inv, slips.filter((s) => s.linkedInvoiceId === inv.id));
    if (!alloc.length) continue;
    delta += (alloc.find((a) => a.worksiteId === worksiteId)?.ht ?? 0) - (inv.worksiteId === worksiteId ? inv.ht : 0);
  }
  return Math.round(delta * 100) / 100;
}

export async function worksiteMargin(worksiteId: string): Promise<WorksiteMarginFull | null> {
  const ws = await prisma.worksite.findUnique({ where: { id: worksiteId } });
  if (!ws) return null;

  const [ledger, time, transport, labour] = await Promise.all([
    // une facture répartie entre plusieurs chantiers compte pour la part de CE chantier
    prisma.ledgerEntry.findMany({ where: { OR: [{ worksiteId }, { allocations: { some: { worksiteId } } }] }, include: { document: { select: { status: true, paidAmount: true, totalTtc: true } }, allocations: allocationSelect } })
      .then((rows) => expandAllocations(rows).filter((r) => r.worksiteId === worksiteId)),
    prisma.timeEntry.aggregate({
      where: { worksiteId, status: { in: ['approved', 'submitted'] }, date: null },
      _sum: { amount: true },
    }),
    worksiteTransport(worksiteId),
    worksiteLabourDetail(worksiteId),
  ]);
  // pointages datés (garantie de la journée incluse) + pointages sans date
  const timeAmount = labour.reduce((s, d) => s + d.amount, 0) + (time._sum.amount ?? 0);

  let invoicedHt = 0;
  let paidHt = 0;
  // Reste à encaisser (TVAC, c'est ce que le client vire) : pour une facture de l'app, son solde (total − paiements
  // rapprochés) fait foi — l'écriture comptable synchronisée n'est pas toujours reliée à la facture.
  const appInvoices = await prisma.document.findMany({
    where: { worksiteId, kind: { in: ['invoice', 'deposit_invoice'] }, status: { notIn: ['draft', 'declined'] } },
    select: { id: true, number: true, status: true, totalTtc: true, paidAmount: true, title: true },
  });
  const creditedApp = await creditedTtcMap(appInvoices.map((d) => d.id));
  const appInvoiceNumbers = new Set(appInvoices.map((d) => d.number).filter((n): n is string => !!n));
  let toCollectTtc = 0;
  let toCollectCount = 0;
  for (const d of appInvoices) {
    if (['paid', 'credited'].includes(d.status)) continue;
    const due = documentDueTtc(d, creditedApp.get(d.id) ?? 0); // notes de crédit déduites (lib/figures.ts)
    if (due > 0.005) { toCollectTtc += due; toCollectCount++; }
  }
  let materialCost = 0;
  // Main-d'œuvre JJD (ouvriers pointés) déjà facturée : ils sont payés à la journée sur base
  // du pointage, puis la facture "Rémunération - Ouvrier" formalise ce même paiement. Une fois
  // passée, elle remplace l'estimation par pointage — sinon la main-d'œuvre compte deux fois.
  // Les autres "Rémunération - ..." (Julien, Tonton, M7/sous-traitance) payent des personnes
  // distinctes des ouvriers pointés : elles s'additionnent normalement, comme au dépôt d'origine.
  let invoicedLabourCost = 0;
  for (const e of ledger) {
    if (e.direction === 'sale') {
      invoicedHt += e.ht;
      paidHt += e.ht * paidFraction(e); // payée partiellement : la part déjà versée compte dans l'encaissé
      // reste dû des ventes importées (sans facture de l'app) ; celles de l'app sont comptées plus bas, depuis la facture
      if (!e.document && !(e.docNumber && appInvoiceNumbers.has(e.docNumber))) {
        const due = (e.ttc ?? e.ht) * (1 - paidFraction(e));
        if (due > 0.005) { toCollectTtc += due; toCollectCount++; }
      }
    } else if (e.direction === 'purchase') {
      if (isVehicleFinancing(e.categoryRaw)) continue; // crédit/leasing : financement, pas une dépense
      if (isOuvrierRemuneration(e.categoryRaw)) invoicedLabourCost += e.ht;
      else materialCost += e.ht;
    } else if (e.direction === 'credit_note') {
      // signe déjà négatif dans la donnée — mais une note de crédit d'achat doit réduire
      // le coût matériaux, pas le CA (sinon vente et achat se neutralisent à tort).
      if (isCreditNoteSale(e.categoryRaw)) {
        invoicedHt += htOf(e);
        paidHt += htOf(e) * paidFraction(e);
      } else if (!isVehicleFinancing(e.categoryRaw)) {
        materialCost += htOf(e);
      }
    }
  }

  materialCost += await slipCostShift(worksiteId);

  // Tant qu'aucune facture "Rémunération - Ouvrier" n'existe pour ce chantier, on garde
  // l'estimation par pointage (c'est elle qui sert à préparer la facture, cf. décompte mensuel).
  const labourCost = invoicedLabourCost > 0 ? invoicedLabourCost : timeAmount;

  // Chantier terminé (statut « Facturé » / « Clôturé ») ou facture de solde payée : il n'y a plus rien à
  // facturer — le marché vaut ce qui a été facturé, et la marge prévisionnelle devient la marge facturée.
  const market = (await worksiteMarketBatch([worksiteId])).get(worksiteId)!;
  const finished = market.finished;
  const quoted = market.quotedHt ?? ws.quotedHt ?? 0;
  const margin = computeWorksiteMargin({
    entity: (ws.entity as Entity) ?? 'jjd',
    quotedHt: finished && invoicedHt > 0 ? invoicedHt : quoted,
    invoicedHt,
    paidHt,
    materialCost,
    labourCost,
    vehicleCost: transport.cost,
  });
  // Reste à facturer = devis ACCEPTÉS − facturé (même règle que le prévisionnel Finances) ; chantier terminé → 0.
  // Sans devis du logiciel, on garde le montant historique importé de l'Excel.
  if (finished) margin.leftToInvoice = 0;
  else if (market.quotedHt != null) margin.leftToInvoice = market.acceptedHt > 0 ? Math.round((market.acceptedHt - invoicedHt) * 100) / 100 : 0;
  return { ...margin, toCollectTtc: Math.round(toCollectTtc * 100) / 100, toCollectCount, transport, labour };
}

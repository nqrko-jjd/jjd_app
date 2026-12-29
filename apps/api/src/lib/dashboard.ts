import { plannedProposals, brusselsDay } from './planned-time.js';
import { prisma } from '../db.js';
import { round2 } from '@jjd/shared';
import { forecastReceivable } from './consolidated.js';
import { supplierAccounts } from './supplier-account.js';
import { brusselsMonthStart } from './figures.js';
import { creditedTtcMap } from './documents.js';

const DAY = 86_400_000;

export interface Alert {
  kind: string;
  severity: 'info' | 'warning' | 'critical';
  label: string;
  count: number;
  amount?: number;
  href: string;
}

/**
 * « Sur le terrain aujourd'hui » : les affectations du planning du jour, avec pour chaque
 * ouvrier son état de pointage (compteur en cours / heures déjà pointées sur ce chantier / rien).
 * Lecture seule, composée à partir du planning et du pointage existants.
 */
async function fieldTodayList(todayStart: Date, todayEnd: Date) {
  const events = await prisma.planningEvent.findMany({
    where: { startAt: { lt: todayEnd }, endAt: { gt: todayStart } },
    orderBy: { startAt: 'asc' },
    include: {
      worksite: { select: { id: true, ref: true, title: true, city: true } },
      team: { select: { name: true } },
      assignments: { include: { person: { select: { id: true, displayName: true, firstName: true } } } },
    },
  });
  const personIds = [...new Set(events.flatMap((e) => e.assignments.map((a) => a.personId)))];
  const entries = personIds.length
    ? await prisma.timeEntry.findMany({
        where: {
          personId: { in: personIds },
          OR: [{ status: 'running' }, { date: { gte: todayStart, lt: todayEnd } }],
        },
        select: { personId: true, worksiteId: true, status: true },
      })
    : [];
  return events.map((e) => ({
    id: e.id,
    startAt: e.startAt,
    endAt: e.endAt,
    allDay: e.allDay,
    tentative: e.status === 'tentative',
    worksite: e.worksite,
    team: e.team?.name ?? null,
    people: e.assignments.map((a) => {
      const mine = entries.filter((t) => t.personId === a.personId);
      const state: 'running' | 'done' | 'none' = mine.some((t) => t.status === 'running')
        ? 'running'
        : mine.some((t) => t.worksiteId === e.worksiteId && t.status !== 'rejected')
          ? 'done'
          : 'none';
      return { id: a.personId, name: a.person.displayName || a.person.firstName, state };
    }),
  }));
}

/** Le dashboard bureau : KPI du mois + file d'alertes triée par urgence. */
export async function bureauDashboard() {
  const now = new Date();
  // bornes du mois en heure de Bruxelles (lib/figures.ts), pas celle du serveur
  const monthStart = brusselsMonthStart(0, now);
  const prevMonthStart = brusselsMonthStart(-1, now);
  const in30 = new Date(now.getTime() + 30 * DAY);

  // "Chantiers en cours" = statut in_progress uniquement — pas "planifié" (pas encore démarré)
  // ni "en attente" (matériel, accord client…), même si le chantier n'est pas clôturé.
  const ACTIVE_STATUS = ['in_progress'];

  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const todayEnd = new Date(todayStart.getTime() + DAY);

  const [
    invoicedMonth, invoicedPrevMonth, paidTx, overdue, receivable, quotesPending, worksitesToInvoice,
    expiringDocs, ctExpiring, activeCount, activeWorksites,
    crmNextActions, todayEvents, supplierOverdue, forecast, onHoldCount,
  ] = await Promise.all([
    // Facturé du mois = factures émises − notes de crédit émises (brouillons exclus)
    prisma.document.findMany({
      where: { kind: { in: ['invoice', 'deposit_invoice', 'credit_note'] }, status: { not: 'draft' }, issuedOn: { gte: monthStart }, source: { not: 'demo' } }, select: { kind: true, totalHt: true },
    }),
    prisma.document.findMany({
      where: { kind: { in: ['invoice', 'deposit_invoice', 'credit_note'] }, status: { not: 'draft' }, issuedOn: { gte: prevMonthStart, lt: monthStart }, source: { not: 'demo' } }, select: { kind: true, totalHt: true },
    }),
    // Encaissé = argent réellement reçu ce mois-ci : filtre sur la date de paiement
    // (paidOn), pas la date d'émission — une facture peut être émise un mois et payée
    // un autre. Bug corrigé le 2026-09-30 (filtrait par erreur sur issuedOn).
    // Encaissé du mois = argent client réellement reçu ce mois (virements entrants rapprochés d'une vente), au prorata
    // HT — les acomptes et paiements partiels comptent, pas seulement les factures soldées.
    prisma.bankTransaction.findMany({
      where: { bookingDate: { gte: monthStart }, amount: { gt: 0 } },
      select: { amount: true, matches: { select: { amount: true, ledgerEntry: { select: { direction: true, ht: true, ttc: true } }, document: { select: { kind: true, totalHt: true, totalTtc: true } } } } },
    }),
    prisma.document.findMany({ where: { kind: { in: ['invoice', 'deposit_invoice'] }, status: 'overdue', source: { not: 'demo' } } }),
    prisma.document.findMany({ where: { kind: { in: ['invoice', 'deposit_invoice'] }, status: { in: ['sent', 'partial', 'overdue'] }, source: { not: 'demo' } } }),
    prisma.document.findMany({ where: { kind: 'quote', status: 'sent', source: { not: 'demo' } } }),
    prisma.worksite.count({ where: { status: 'to_invoice', archived: false, source: { not: 'demo' } } }),
    prisma.legalDoc.findMany({
      where: { expiresOn: { not: null, lte: in30 } },
      include: { person: true },
    }),
    prisma.vehicle.count({ where: { nextInspection: { not: null, lte: in30 } } }),
    prisma.worksite.count({ where: { archived: false, kind: 'project', status: { in: ACTIVE_STATUS }, source: { not: 'demo' } } }),
    prisma.worksite.findMany({
      where: { archived: false, kind: 'project', status: { in: ACTIVE_STATUS }, source: { not: 'demo' } },
      orderBy: { updatedAt: 'desc' },
      take: 12,
      include: {
        client: { select: { name: true } },
        manager: { select: { displayName: true, firstName: true } },
        acp: { select: { photoThumbUrl: true } },
      },
    }),
    prisma.crmOpportunity.count({
      where: { stage: { notIn: ['won', 'lost'] }, nextActionOn: { not: null, lte: now } },
    }),
    prisma.planningEvent.findMany({
      where: { startAt: { lt: todayEnd }, endAt: { gt: todayStart } },
      select: { teamId: true },
    }),
    // factures d'achat échues et pas encore payées — pendant fournisseur, symétrique des « Impayés » client
    // même calcul que les comptes fournisseurs (soldées, crédit auto, paiements partiels)
    supplierAccounts(),
    forecastReceivable(),
    // chantiers « en observation / attente » (séchage, contrôle, attente terrain) : à garder à l'œil jusqu'à la reprise
    prisma.worksite.count({ where: { kind: 'project', status: 'on_hold', source: { not: 'demo' } } }),
  ]);

  const teamsOnSiteToday = new Set(todayEvents.map((e) => e.teamId).filter((id): id is string => !!id)).size;
  const fieldToday = await fieldTodayList(todayStart, todayEnd);

  // reste à encaisser = total − paiements reçus − notes de crédit déjà émises sur la facture
  const creditedOf = await creditedTtcMap([...overdue, ...receivable].map((d) => d.id));
  const leftOf = (d: { id: string; totalTtc: number | null; paidAmount: number | null }) => Math.max(0, (d.totalTtc || 0) - (d.paidAmount || 0) - (creditedOf.get(d.id) ?? 0));
  const overdueAmount = round2(overdue.reduce((s, d) => s + leftOf(d), 0));
  const receivableAmount = round2(receivable.reduce((s, d) => s + leftOf(d), 0));
  const quotesPendingAmount = round2(quotesPending.reduce((s, d) => s + (d.totalHt || 0), 0));
  const supplierOverdueLeft = supplierOverdue.flatMap((g) => g.invoices.filter((i) => i.remaining > 0.01 && i.dueDate && i.dueDate < now).map((i) => i.remaining));
  const supplierOverdueAmount = round2(supplierOverdueLeft.reduce((s, left) => s + left, 0));
  const netHt = (docs: { kind: string; totalHt: number }[]) => round2(docs.reduce((s, d) => s + (d.kind === 'credit_note' ? -Math.abs(d.totalHt) : d.totalHt), 0));
  let paidMonthHt = 0;
  for (const t of paidTx) {
    for (const m of t.matches) {
      // la ligne peut viser l'écriture comptable ou directement la facture de l'app
      const l = m.ledgerEntry?.direction === 'sale' ? { ht: m.ledgerEntry.ht, ttc: m.ledgerEntry.ttc ?? m.ledgerEntry.ht }
        : m.document && ['invoice', 'deposit_invoice'].includes(m.document.kind) ? { ht: m.document.totalHt, ttc: m.document.totalTtc } : null;
      if (!l) continue;
      const ttc = Math.abs(l.ttc) || 1;
      const part = m.amount ?? Math.min(t.amount ?? 0, ttc);
      paidMonthHt += part * (l.ht / ttc);
    }
  }

  const alerts: Alert[] = [];
  if (overdue.length)
    alerts.push({ kind: 'overdue_invoices', severity: 'critical', label: 'Factures échues impayées', count: overdue.length, amount: overdueAmount, href: '/app/documents?kind=invoice&statut=overdue' });
  if (supplierOverdueLeft.length)
    alerts.push({ kind: 'overdue_supplier_invoices', severity: 'critical', label: 'Factures fournisseurs échues', count: supplierOverdueLeft.length, amount: supplierOverdueAmount, href: '/app/achats?paid=0' });
  if (worksitesToInvoice)
    alerts.push({ kind: 'to_invoice', severity: 'warning', label: 'Chantiers terminés à facturer', count: worksitesToInvoice, href: '/app/chantiers?statut=to_invoice' });
  if (onHoldCount)
    alerts.push({ kind: 'on_hold', severity: 'warning', label: 'Chantiers sous observation (à planifier à la reprise)', count: onHoldCount, href: '/app/chantiers?statut=on_hold' });
  if (quotesPending.length)
    alerts.push({ kind: 'quotes_follow', severity: 'warning', label: 'Devis envoyés sans réponse', count: quotesPending.length, amount: quotesPendingAmount, href: '/app/documents?kind=quote&statut=sent' });
  if (crmNextActions)
    alerts.push({ kind: 'crm_due', severity: 'warning', label: 'Relances CRM à faire', count: crmNextActions, href: '/app/crm' });
  if (expiringDocs.length)
    alerts.push({ kind: 'expiring_docs', severity: 'warning', label: 'Documents légaux qui expirent (30 j)', count: expiringDocs.length, href: '/app/equipe' });
  if (ctExpiring)
    alerts.push({ kind: 'ct_expiring', severity: 'info', label: 'Contrôles techniques à faire (30 j)', count: ctExpiring, href: '/app/flotte' });

  // pointages prévus au planning sur les 7 derniers jours (hier et avant) qui attendent encore d'être validés
  try {
    const yesterday = brusselsDay(new Date(Date.now() - 86400000));
    const weekAgo = brusselsDay(new Date(Date.now() - 7 * 86400000));
    const planned = (await plannedProposals(weekAgo, yesterday)).filter((p) => p.state === 'open');
    if (planned.length)
      alerts.push({ kind: 'planned_time', severity: 'warning', label: 'Pointages du planning à valider', count: planned.length, href: '/app/pointage' });
  } catch { /* le tableau de bord ne doit jamais échouer pour ça */ }

  const order = { critical: 0, warning: 1, info: 2 } as const;
  alerts.sort((a, b) => order[a.severity] - order[b.severity] || (b.amount ?? 0) - (a.amount ?? 0));

  return {
    kpis: {
      invoicedMonth: netHt(invoicedMonth),
      invoicedPrevMonth: netHt(invoicedPrevMonth),
      paidMonth: round2(paidMonthHt),
      overdueAmount,
      overdueCount: overdue.length,
      supplierOverdueAmount,
      supplierOverdueCount: supplierOverdueLeft.length,
      openWorksites: activeCount,
      onHoldWorksites: onHoldCount,
      teamsOnSiteToday,
      receivableAmount,
      quotesPendingAmount,
      quotesPendingCount: quotesPending.length,
      forecastAmount: forecast.total,
      forecastCount: forecast.items.length,
    },
    alerts,
    fieldToday,
    inProgress: activeWorksites.map((w) => ({
      id: w.id,
      ref: w.ref,
      title: w.title,
      city: w.city,
      status: w.status,
      client: w.client?.name ?? null,
      manager: w.manager?.displayName || w.manager?.firstName || null,
      photoThumbUrl: w.acp?.photoThumbUrl ?? null,
    })),
    expiringDocs: expiringDocs.map((d) => ({
      id: d.id,
      person: d.person.displayName || `${d.person.firstName} ${d.person.lastName ?? ''}`.trim(),
      type: d.type,
      label: d.label,
      expiresOn: d.expiresOn,
    })),
  };
}

/**
 * Tableau de bord commercial : tout vient des données réelles (fiches, journal des échanges, historique des étapes,
 * devis). Rien n'est estimé : un indicateur sans source (réponses aux mailings, campagnes) est renvoyé à null.
 */
import { isSoldeTitle } from './figures.js';
import type { Prisma } from '@prisma/client';
import { CRM_OPEN_STAGES } from '@jjd/shared';
import { prisma } from '../db.js';

export interface DashFilters { from: Date; to: Date; ownerId?: string | null; category?: string | null; region?: string | null }

const MEETING_STAGES = ['meeting_planned', 'meeting_done'];
const WON_STAGES = ['first_job', 'won'];
const round = (n: number) => Math.round(n * 100) / 100;

function weekKey(d: Date) {
  const x = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = (x.getUTCDay() + 6) % 7; // lundi = 0
  x.setUTCDate(x.getUTCDate() - day);
  return x.toISOString().slice(0, 10);
}
function monthKey(d: Date) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; }

export async function crmDashboard(f: DashFilters) {
  const range = { gte: f.from, lte: f.to };
  // périmètre : affaires et fiches filtrées par commercial / catégorie / région
  const profileWhere: Prisma.CrmProfileWhereInput = {
    ...(f.ownerId ? { ownerId: f.ownerId } : {}), ...(f.category ? { category: f.category } : {}), ...(f.region ? { region: f.region } : {}),
  };
  const oppWhere: Prisma.CrmOpportunityWhereInput = {
    ...(f.ownerId ? { ownerId: f.ownerId } : {}),
    ...(f.category ? { clientType: f.category } : {}),
    ...(f.region ? { contact: { crmProfile: { region: f.region } } } : {}),
  };
  const contactScope: Prisma.ContactWhereInput = { OR: [{ type: 'prospect' }, { crmProfile: { isNot: null } }], ...(Object.keys(profileWhere).length ? { crmProfile: profileWhere } : {}) };

  const endOfToday = new Date(); endOfToday.setHours(23, 59, 59, 999);
  const [prospects, newProspects, openOpps, actsInRange, stageChanges, quotesSent, quotesAccepted, dueProfiles, users, closedInRange] = await Promise.all([
    prisma.contact.count({ where: { ...contactScope, type: 'prospect' } }),
    prisma.contact.count({ where: { ...contactScope, createdAt: range } }),
    prisma.crmOpportunity.findMany({ where: { ...oppWhere, stage: { in: [...CRM_OPEN_STAGES] } }, select: { id: true, stage: true, estimatedValue: true, nextActionOn: true, ownerId: true } }),
    prisma.crmActivity.findMany({
      where: {
        at: range,
        ...(f.ownerId ? { authorId: f.ownerId } : {}),
        ...(f.category || f.region ? { OR: [{ contact: { crmProfile: profileWhere } }, { opportunity: oppWhere }] } : {}),
      },
      select: { kind: true, at: true, authorId: true, contactId: true, opportunityId: true, opportunity: { select: { contactId: true } } },
    }),
    prisma.crmStageChange.findMany({ where: { at: range }, select: { opportunityId: true, toStage: true, at: true } }),
    prisma.document.findMany({ where: { kind: 'quote', sentAt: range, worksiteId: { not: null } }, select: { id: true, totalHt: true, createdById: true, worksiteId: true, contactId: true, createdAt: true } }),
    prisma.document.findMany({ where: { kind: 'quote', acceptedOn: range, status: 'accepted', worksiteId: { not: null } }, select: { id: true, totalHt: true, createdById: true, worksiteId: true, contactId: true, acceptedOn: true, createdAt: true, title: true } }),
    prisma.crmProfile.count({ where: { ...profileWhere, nextActionOn: { lte: endOfToday }, status: { notIn: ['do_not_contact', 'not_interested'] } } }),
    prisma.user.findMany({ where: { role: { in: ['admin', 'office', 'sales'] }, active: true }, select: { id: true, email: true, role: true, person: { select: { displayName: true, firstName: true } } } }),
    prisma.crmStageChange.findMany({ where: { at: range, toStage: { in: ['first_job', 'won', 'lost'] } }, select: { opportunityId: true, toStage: true } }),
  ]);

  // les changements d'étape ne valent que pour les affaires du périmètre
  const scopedOppIds = new Set((await prisma.crmOpportunity.findMany({ where: { id: { in: [...new Set([...stageChanges, ...closedInRange].map((c) => c.opportunityId))] }, ...oppWhere }, select: { id: true, ownerId: true } })).map((o) => o.id));
  const oppOwner = new Map((await prisma.crmOpportunity.findMany({ where: { id: { in: [...scopedOppIds] } }, select: { id: true, ownerId: true } })).map((o) => [o.id, o.ownerId]));
  const changes = stageChanges.filter((c) => scopedOppIds.has(c.opportunityId));

  // devis : seulement ceux d'une affaire commerciale (CRM) et faits APRÈS l'ouverture de l'affaire — un ancien devis
  // signé maintenant, ou un devis sans affaire, n'est pas du chiffre d'affaires commercial. Attribués au commercial de l'affaire.
  const wsIds = [...new Set([...quotesSent, ...quotesAccepted].map((q) => q.worksiteId).filter(Boolean) as string[])];
  const wsOpp = new Map((await prisma.crmOpportunity.findMany({ where: { worksiteId: { in: wsIds } }, select: { worksiteId: true, ownerId: true, clientType: true, createdAt: true, contact: { select: { crmProfile: { select: { region: true } } } } } })).map((o) => [o.worksiteId!, o]));
  const quoteOwner = (q: { worksiteId: string | null }) => (q.worksiteId ? wsOpp.get(q.worksiteId)?.ownerId ?? null : null);
  const quoteInScope = (q: { worksiteId: string | null; createdAt: Date }) => {
    const o = q.worksiteId ? wsOpp.get(q.worksiteId) : undefined;
    if (!o) return false;
    if (q.createdAt.getTime() < o.createdAt.getTime() - 36e5) return false; // devis antérieur à l'affaire (tolérance 1 h)
    if (f.ownerId && o.ownerId !== f.ownerId) return false;
    if (f.category && o.clientType !== f.category) return false;
    if (f.region && o.contact?.crmProfile?.region !== f.region) return false;
    return true;
  };
  // CA signé : un devis « facture de solde » sur un chantier qui a déjà son devis principal n'est pas du nouveau chiffre
  // d'affaires (règle commune, lib/figures.ts)
  const soldeWs = [...new Set(quotesAccepted.filter((q) => isSoldeTitle(q.title)).map((q) => q.worksiteId!))];
  const withMain = new Set(soldeWs.length ? (await prisma.document.findMany({ where: { kind: 'quote', status: 'accepted', worksiteId: { in: soldeWs } }, select: { worksiteId: true, title: true } })).filter((q) => !isSoldeTitle(q.title)).map((q) => q.worksiteId!) : []);
  const sent = quotesSent.filter(quoteInScope);
  const accepted = quotesAccepted.filter(quoteInScope).filter((q) => !(isSoldeTitle(q.title) && withMain.has(q.worksiteId!)));

  const contacted = new Set(actsInRange.filter((a) => a.kind !== 'note').map((a) => a.contactId ?? a.opportunity?.contactId ?? a.opportunityId));
  const calls = actsInRange.filter((a) => a.kind === 'call').length;
  const emails = actsInRange.filter((a) => a.kind === 'email').length;
  const meetingsHeld = actsInRange.filter((a) => a.kind === 'meeting' || a.kind === 'visit').length;
  const meetingsObtained = new Set(changes.filter((c) => MEETING_STAGES.includes(c.toStage)).map((c) => c.opportunityId)).size;
  const wonIds = new Set(changes.filter((c) => WON_STAGES.includes(c.toStage)).map((c) => c.opportunityId));
  const closed = closedInRange.filter((c) => scopedOppIds.has(c.opportunityId));
  const lostIds = new Set(closed.filter((c) => c.toStage === 'lost').map((c) => c.opportunityId));
  const wonCount = wonIds.size;
  const revenue = round(accepted.reduce((s, q) => s + q.totalHt, 0));
  const pipelineValue = round(openOpps.reduce((s, o) => s + (o.estimatedValue ?? 0), 0));
  const oppsDue = openOpps.filter((o) => o.nextActionOn && o.nextActionOn <= endOfToday).length;
  const noNextAction = openOpps.filter((o) => !o.nextActionOn).length;

  // par commercial
  const name = (u: (typeof users)[number]) => u.person?.displayName ?? u.person?.firstName ?? u.email;
  const byOwner = users.map((u) => {
    const acts = actsInRange.filter((a) => a.authorId === u.id);
    return {
      id: u.id, name: name(u), role: u.role,
      prospects: 0, // rempli ci-dessous
      calls: acts.filter((a) => a.kind === 'call').length,
      emails: acts.filter((a) => a.kind === 'email').length,
      meetings: acts.filter((a) => a.kind === 'meeting' || a.kind === 'visit').length,
      quotes: sent.filter((q) => quoteOwner(q) === u.id).length,
      won: [...wonIds].filter((id) => oppOwner.get(id) === u.id).length,
      revenue: round(accepted.filter((q) => quoteOwner(q) === u.id).reduce((s, q) => s + q.totalHt, 0)),
      pipeline: round(openOpps.filter((o) => o.ownerId === u.id).reduce((s, o) => s + (o.estimatedValue ?? 0), 0)),
    };
  });
  const perOwnerProspects = await prisma.crmProfile.groupBy({ by: ['ownerId'], where: { ...profileWhere, contact: { type: 'prospect' } }, _count: { _all: true } });
  for (const g of perOwnerProspects) { const row = byOwner.find((r) => r.id === g.ownerId); if (row) row.prospects = g._count._all; }

  // évolution : par semaine si la période fait moins de ~4 mois, sinon par mois
  const days = (f.to.getTime() - f.from.getTime()) / 864e5;
  const bucket = days <= 120 ? weekKey : monthKey;
  const series = new Map<string, { key: string; calls: number; emails: number; meetings: number; quotes: number; won: number; revenue: number }>();
  const get = (k: string) => { let v = series.get(k); if (!v) { v = { key: k, calls: 0, emails: 0, meetings: 0, quotes: 0, won: 0, revenue: 0 }; series.set(k, v); } return v; };
  for (let d = new Date(f.from); d <= f.to; d = new Date(d.getTime() + (days <= 120 ? 7 : 28) * 864e5)) get(bucket(d));
  for (const a of actsInRange) { const v = get(bucket(a.at)); if (a.kind === 'call') v.calls++; else if (a.kind === 'email') v.emails++; else if (a.kind === 'meeting' || a.kind === 'visit') v.meetings++; }
  const sentDates = await prisma.document.findMany({ where: { id: { in: sent.map((q) => q.id) } }, select: { sentAt: true } });
  for (const q of sentDates) if (q.sentAt) get(bucket(q.sentAt)).quotes++;
  for (const c of changes) if (WON_STAGES.includes(c.toStage)) get(bucket(c.at)).won++;
  for (const q of accepted) if (q.acceptedOn) get(bucket(q.acceptedOn)).revenue = round(get(bucket(q.acceptedOn)).revenue + q.totalHt);

  const objectives = ((await prisma.setting.findUnique({ where: { key: 'crmObjectives' } }))?.value ?? null) as CrmObjectives | null;

  return {
    period: { from: f.from, to: f.to, unit: days <= 120 ? 'week' : 'month' },
    kpis: {
      prospects, newProspects, contacted: contacted.size, calls, emails, meetingsHeld, meetingsObtained,
      quotesSent: sent.length, quotesSentValue: round(sent.reduce((s, q) => s + q.totalHt, 0)),
      won: wonCount, lost: lostIds.size, conversionRate: wonCount + lostIds.size ? Math.round((wonCount / (wonCount + lostIds.size)) * 100) : null,
      revenue, pipelineValue, openDeals: openOpps.length,
      followUpsDue: dueProfiles + oppsDue, noNextAction,
      repliesReceived: null as number | null, // suivi des réponses : avec la connexion des boîtes mail (phase 3)
    },
    byOwner: byOwner.filter((r) => r.role === 'sales' || r.prospects || r.calls || r.emails || r.meetings || r.quotes || r.won || r.pipeline),
    series: [...series.values()].sort((a, b) => a.key.localeCompare(b.key)),
    objectives,
    campaigns: null as null, // campagnes e-mail : phase 3
  };
}

/** Objectifs fixés par la direction, par mois (toute l'équipe et/ou par commercial). */
export interface CrmObjectives {
  team?: { newProspects?: number; meetings?: number; quotes?: number; won?: number; revenue?: number };
  perOwner?: Record<string, { meetings?: number; quotes?: number; won?: number; revenue?: number }>;
}

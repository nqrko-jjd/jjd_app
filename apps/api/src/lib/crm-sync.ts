/**
 * Alimente la pipeline commerciale (CRM) à partir des chantiers : un chantier « Devis envoyé » y apparaît tout seul dans la colonne « Devis envoyé »,
 * passe « Gagné » dès que le devis est accepté (chantier à planifier, planifié, en cours…), « Perdu » s'il est refusé ou abandonné,
 * et « Relancé » quand une relance de devis part. Une carte = un chantier (CrmOpportunity.worksiteId est unique).
 * Ne touche JAMAIS une opportunité non reliée à un chantier (saisie à la main) ; best-effort : une erreur ici n'empêche pas l'opération qui l'a déclenchée.
 */
import { prisma } from '../db.js';

import { CRM_LEGACY_STAGE } from '@jjd/shared';

const OPEN_EARLY = ['to_prospect', 'first_contact', 'awaiting_reply', 'interested', 'meeting_planned', 'meeting_done', 'follow_later'];
const OPEN = [...OPEN_EARLY, 'offer_sent', 'first_job'];
// devis accepté, intervention pas encore commencée → « Première intervention à réaliser » ; dès qu'elle démarre → « Client acquis »
const TO_START_STATUSES = ['to_plan', 'scheduled'];
const STARTED_STATUSES = ['in_progress', 'done', 'to_invoice', 'invoiced', 'closed'];

/** Prospect → client (fiche et volet prospection), sans rien perdre : dès qu'une affaire est gagnée. */
export async function convertProspect(contactId: string | null | undefined): Promise<void> {
  if (!contactId) return;
  try {
    await prisma.contact.updateMany({ where: { id: contactId, type: 'prospect' }, data: { type: 'client' } });
    await prisma.crmProfile.updateMany({ where: { contactId, status: { not: 'client' } }, data: { status: 'client' } });
  } catch { /* best-effort */ }
}

/** Montant de la carte : devis envoyés en attente (à défaut acceptés, à défaut devisé du chantier). */
async function pipelineValue(worksiteId: string, quotedHt: number | null): Promise<number | null> {
  const quotes = await prisma.document.findMany({ where: { worksiteId, kind: 'quote', lockedAt: { not: null }, status: { in: ['sent', 'accepted'] } }, select: { status: true, totalHt: true } });
  const sum = (st: string) => Math.round(quotes.filter((q) => q.status === st).reduce((s, q) => s + q.totalHt, 0) * 100) / 100;
  return sum('sent') || sum('accepted') || quotedHt || null;
}

export async function syncCrmFromWorksite(worksiteId: string | null | undefined): Promise<void> {
  if (!worksiteId) return;
  try {
    const ws = await prisma.worksite.findUnique({ where: { id: worksiteId }, select: { id: true, title: true, status: true, kind: true, source: true, clientId: true, acpId: true, quotedHt: true } });
    if (!ws || ws.kind !== 'project' || ws.source === 'demo') return;
    const opp = await prisma.crmOpportunity.findUnique({ where: { worksiteId: ws.id } });

    if (ws.status === 'quote_sent') {
      const value = await pipelineValue(ws.id, ws.quotedHt);
      if (!opp) {
        await prisma.crmOpportunity.create({ data: { title: ws.title, stage: 'offer_sent', contactId: ws.clientId, acpId: ws.acpId, worksiteId: ws.id, estimatedValue: value, source: 'devis envoyé' } });
      } else {
        const stage = OPEN_EARLY.includes(opp.stage) || !OPEN.includes(opp.stage) ? 'offer_sent' : opp.stage;
        await prisma.crmOpportunity.update({ where: { id: opp.id }, data: { stage, estimatedValue: value ?? opp.estimatedValue, ...(stage !== opp.stage ? { lostReason: null } : {}) } });
      }
      return;
    }
    if (!opp || !OPEN.includes(opp.stage)) return;
    if (TO_START_STATUSES.includes(ws.status)) { if (opp.stage !== 'first_job') await prisma.crmOpportunity.update({ where: { id: opp.id }, data: { stage: 'first_job' } }); await convertProspect(opp.contactId ?? ws.clientId); }
    else if (STARTED_STATUSES.includes(ws.status)) { await prisma.crmOpportunity.update({ where: { id: opp.id }, data: { stage: 'won' } }); await convertProspect(opp.contactId ?? ws.clientId); }
    else if (ws.status === 'refused' || ws.status === 'cancelled') await prisma.crmOpportunity.update({ where: { id: opp.id }, data: { stage: 'lost', lostReason: opp.lostReason ?? (ws.status === 'refused' ? 'autre' : 'projet_annule') } });
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[pipeline] synchro impossible :', (e as Error).message);
  }
}

/** Une relance de devis est partie : la carte reste « Offre envoyée », son dernier échange est mis à jour. */
export async function markCrmFollowedUp(worksiteId: string | null | undefined): Promise<void> {
  if (!worksiteId) return;
  await prisma.crmOpportunity.updateMany({ where: { worksiteId, stage: 'offer_sent' }, data: { lastActivityAt: new Date() } }).catch(() => undefined);
}

/** Reprise des anciennes étapes de la pipeline (nouveau lead, devis envoyé, négociation…) vers le cycle en 11 étapes. Sans effet une fois faite. */
export async function migrateCrmStages(): Promise<void> {
  try {
    let n = 0;
    for (const [from, to] of Object.entries(CRM_LEGACY_STAGE)) n += (await prisma.crmOpportunity.updateMany({ where: { stage: from }, data: { stage: to } })).count;
    // affaires gagnées dont l'intervention n'a pas encore commencé : « Première intervention à réaliser »
    const toStart = await prisma.crmOpportunity.updateMany({ where: { stage: 'won', worksite: { status: { in: TO_START_STATUSES } } }, data: { stage: 'first_job' } });
    // eslint-disable-next-line no-console
    if (n + toStart.count) console.log(`[pipeline] étapes reprises : ${n} affaires vers le cycle en 11 étapes, ${toStart.count} « première intervention à réaliser »`);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[pipeline] reprise des étapes impossible :', (e as Error).message);
  }
}

/**
 * Historique des étapes (CrmStageChange) tenu par la base elle-même : un déclencheur Postgres note chaque création
 * d'affaire et chaque changement d'étape, d'où qu'il vienne (pipeline, appli, synchro des devis, portail…).
 * Posé au démarrage, après la reprise des anciennes étapes (qui ne doit pas compter comme des changements).
 */
export async function ensureCrmStageTrigger(): Promise<void> {
  try {
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION crm_stage_log() RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'INSERT' OR NEW.stage IS DISTINCT FROM OLD.stage THEN
          INSERT INTO "CrmStageChange"(id, "opportunityId", "fromStage", "toStage", at)
          VALUES (gen_random_uuid()::text, NEW.id, CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD.stage END, NEW.stage, now());
        END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS crm_stage_log_trg ON "CrmOpportunity"`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER crm_stage_log_trg AFTER INSERT OR UPDATE OF stage ON "CrmOpportunity" FOR EACH ROW EXECUTE FUNCTION crm_stage_log()`);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[pipeline] historique des étapes indisponible :', (e as Error).message);
  }
}

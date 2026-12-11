import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { normalizeName } from '@jjd/shared';
import { storeImage } from '../lib/media.js';
import { crmOpportunityInput, crmActivityInput, crmArchiveInput, CRM_OPEN_STAGES, CRM_STAGES } from '@jjd/shared';
import { crmStageSettings, saveCrmStageSettings } from '../lib/crm-stages.js';
import { convertProspect } from '../lib/crm-sync.js';
import { crmDashboard } from '../lib/crm-dashboard.js';
import { prisma, nextWorksiteRef } from '../db.js';
import { asyncHandler, HttpError } from '../lib/http.js';
import { requireAuth, STAFF, OFFICE, SALES } from '../lib/auth.js';

export const crmRouter = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

/** Client saisi au vol (appli du commercial, sur le terrain) : nom + téléphone / e-mail, la fiche contact est créée. */
const newContactInput = z.object({ name: z.string().trim().min(2).max(160), phone: z.string().trim().max(40).nullish(), email: z.string().trim().email().max(160).or(z.literal('')).nullish() }).nullish();

const cardInclude = {
  contact: { select: { id: true, name: true, phone: true, email: true, kind: true } },
  acp: { select: { id: true, name: true } },
  owner: { select: { id: true, email: true, person: { select: { displayName: true, firstName: true } } } },
  worksite: { select: { id: true, ref: true, status: true } },
  photos: { select: { id: true, url: true, thumbUrl: true }, orderBy: { createdAt: 'asc' as const } },
  activities: { select: { kind: true, at: true, note: true }, orderBy: { at: 'desc' as const }, take: 1 },
};

async function authorName(userId: string) {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, person: { select: { displayName: true, firstName: true } } } });
  return u?.person?.displayName ?? u?.person?.firstName ?? u?.email ?? null;
}

/** Pipeline groupée par étape (vue kanban) + les actions du jour (en retard ou prévues aujourd'hui). `?mine=1` : mes affaires. */
crmRouter.get(
  '/',
  requireAuth(...STAFF, SALES),
  asyncHandler(async (req, res) => {
    const mine = req.query.mine === '1';
    const opps = await prisma.crmOpportunity.findMany({
      where: { stage: { in: [...CRM_OPEN_STAGES] }, ...(mine ? { ownerId: req.user!.id } : {}) },
      orderBy: [{ nextActionOn: 'asc' }, { updatedAt: 'desc' }],
      include: cardInclude,
    });
    const stages = await crmStageSettings();
    const hidden = new Set(stages.filter((x) => x.hidden).map((x) => x.key));
    const columns = CRM_OPEN_STAGES.filter((stage) => !hidden.has(stage) || opps.some((o) => o.stage === stage))
      .map((stage) => ({ stage, label: stages.find((x) => x.key === stage)!.label, items: opps.filter((o) => o.stage === stage) }));
    const endOfToday = new Date(); endOfToday.setHours(23, 59, 59, 999);
    const today = opps.filter((o) => o.nextActionOn && o.nextActionOn <= endOfToday).sort((a, b) => a.nextActionOn!.getTime() - b.nextActionOn!.getTime());
    // sans prochaine action : une affaire oubliée
    const noAction = opps.filter((o) => !o.nextActionOn).length;
    res.json({ columns, today, noAction, stages });
  }),
);

/** Tableau de bord commercial (données réelles). Un commercial ne voit que ses propres chiffres. */
crmRouter.get(
  '/dashboard',
  requireAuth(...OFFICE, SALES),
  asyncHandler(async (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    const to = q.to ? new Date(q.to + 'T23:59:59') : new Date();
    const from = q.from ? new Date(q.from + 'T00:00:00') : new Date(to.getFullYear(), to.getMonth(), 1);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to) throw new HttpError(422, 'Période invalide.');
    const ownerId = req.user!.role === 'sales' ? req.user!.id : q.owner || null;
    res.json(await crmDashboard({ from, to, ownerId, category: q.category || null, region: q.region || null }));
  }),
);

/** Objectifs mensuels (direction). */
crmRouter.put(
  '/objectives',
  requireAuth('admin'),
  asyncHandler(async (req, res) => {
    const n = z.number().nonnegative().max(1e9).optional();
    const goal = z.object({ newProspects: n, meetings: n, quotes: n, won: n, revenue: n });
    const value = z.object({ team: goal.optional(), perOwner: z.record(z.string(), goal.omit({ newProspects: true })).optional() }).parse(req.body);
    await prisma.setting.upsert({ where: { key: 'crmObjectives' }, create: { key: 'crmObjectives', value }, update: { value } });
    res.json({ objectives: value });
  }),
);

/** Étapes de la pipeline (libellés et masquage réglés par la direction). */
crmRouter.get('/stages', requireAuth(...STAFF, SALES), asyncHandler(async (_req, res) => res.json({ stages: await crmStageSettings() })));
crmRouter.put(
  '/stages',
  requireAuth('admin'),
  asyncHandler(async (req, res) => {
    const body = z.object({ stages: z.array(z.object({ key: z.enum(CRM_STAGES), label: z.string().max(60).nullish(), hidden: z.boolean().optional() })) }).parse(req.body);
    const stages = await saveCrmStageSettings(body.stages);
    await prisma.auditLog.create({ data: { actorId: req.user!.id, action: 'crm_stages_updated', entity: 'setting', meta: { stages } } }).catch(() => {});
    res.json({ stages });
  }),
);

/** Affaires clôturées : gagnées, perdues, sans suite. */
crmRouter.get(
  '/closed',
  requireAuth(...STAFF, SALES),
  asyncHandler(async (req, res) => {
    const { stage } = req.query as Record<string, string>;
    const items = await prisma.crmOpportunity.findMany({
      where: { stage: ['won', 'lost', 'archived'].includes(stage ?? '') ? stage : { in: ['won', 'lost', 'archived'] } },
      orderBy: { updatedAt: 'desc' },
      take: 2000,
      include: { contact: { select: { name: true } }, worksite: { select: { ref: true } } },
    });
    res.json({ items });
  }),
);

/** Fiche d'une affaire : client, journal complet, chantier et devis liés. */
crmRouter.get(
  '/:id',
  requireAuth(...STAFF, SALES),
  asyncHandler(async (req, res) => {
    const opp = await prisma.crmOpportunity.findUnique({
      where: { id: req.params.id },
      include: {
        ...cardInclude,
        contact: { select: { id: true, name: true, phone: true, email: true, kind: true, address: true, city: true, postalCode: true } },
        activities: { orderBy: { at: 'desc' }, take: 200 },
      },
    });
    if (!opp) throw new HttpError(404, 'Affaire introuvable');
    const quotes = opp.worksiteId
      ? await prisma.document.findMany({ where: { worksiteId: opp.worksiteId, kind: 'quote' }, select: { id: true, number: true, draftRef: true, status: true, totalHt: true, issuedOn: true }, orderBy: { createdAt: 'desc' } })
      : [];
    res.json({ opportunity: opp, quotes });
  }),
);

crmRouter.post(
  '/',
  requireAuth(...STAFF, SALES),
  asyncHandler(async (req, res) => {
    // les photos d'une demande se déposent uniquement via le parcours portail
    // (POST /api/portal/requests) — jamais recréées/écrasées depuis cette route bureau
    const { photos: _photos, ...data } = crmOpportunityInput.parse(req.body);
    const nc = newContactInput.parse(req.body?.newContact);
    if (!data.contactId && nc) {
      const kind = data.clientType === 'syndic' ? 'syndic' : data.clientType && !['particulier', 'conseil_copro'].includes(data.clientType) ? 'company' : 'individual';
      const c = await prisma.contact.create({ data: { name: nc.name, normalizedName: normalizeName(nc.name), type: 'client', kind, phone: nc.phone || null, email: nc.email || null, source: 'manual' } });
      data.contactId = c.id;
    }
    const opp = await prisma.crmOpportunity.create({
      data: { ...data, ownerId: req.user!.id },
    });
    res.status(201).json({ opportunity: opp });
  }),
);

crmRouter.patch(
  '/:id',
  requireAuth(...STAFF, SALES),
  asyncHandler(async (req, res) => {
    const { photos: _photos, ...data } = crmOpportunityInput.partial().parse(req.body);
    // une carte remise dans la pipeline n'est plus « sans suite »
    const extra = data.stage && data.stage !== 'archived' ? { archivedReason: null, archivedNote: null, archivedAt: null } : {};
    const opp = await prisma.crmOpportunity.update({ where: { id: req.params.id }, data: { ...data, ...extra } });
    if (opp.stage === 'first_job' || opp.stage === 'won') await convertProspect(opp.contactId);
    res.json({ opportunity: opp });
  }),
);

/** Noter un échange au journal (appel, e-mail, visite…) et, dans la foulée, fixer la prochaine action. */
crmRouter.post(
  '/:id/activities',
  requireAuth(...STAFF, SALES),
  asyncHandler(async (req, res) => {
    const d = crmActivityInput.parse(req.body);
    const opp = await prisma.crmOpportunity.findUnique({ where: { id: req.params.id }, select: { id: true, stage: true, ownerId: true, contactId: true } });
    if (!opp) throw new HttpError(404, 'Affaire introuvable');
    const at = d.at ?? new Date();
    // la fiche du client / prospect garde la date du dernier échange (relances, prospects inactifs)
    if (opp.contactId) await prisma.crmProfile.updateMany({ where: { contactId: opp.contactId }, data: { lastInteractionAt: at } }).catch(() => {});
    const activity = await prisma.crmActivity.create({
      data: { opportunityId: opp.id, kind: d.kind, note: d.note || null, at, authorId: req.user!.id, authorName: await authorName(req.user!.id) },
    });
    // une affaire « à prospecter » qu'on vient d'appeler passe « Premier contact effectué » d'elle-même ; un rendez-vous noté
    // sur une affaire qui l'attendait la passe « Rendez-vous effectué » ; la prochaine action remplace l'ancienne
    const stage = d.stage
      ?? (opp.stage === 'to_prospect' && ['call', 'email', 'sms', 'meeting', 'visit'].includes(d.kind) ? 'first_contact'
        : opp.stage === 'meeting_planned' && ['meeting', 'visit'].includes(d.kind) ? 'meeting_done' : undefined);
    await prisma.crmOpportunity.update({
      where: { id: opp.id },
      data: {
        lastActivityAt: at,
        ...(stage ? { stage } : {}),
        ...(d.nextActionOn !== undefined ? { nextActionOn: d.nextActionOn, nextActionNote: d.nextActionNote ?? null } : {}),
        ...(opp.ownerId ? {} : { ownerId: req.user!.id }),
      },
    });
    res.status(201).json({ activity });
  }),
);

crmRouter.delete(
  '/:id/activities/:activityId',
  requireAuth(...STAFF, SALES),
  asyncHandler(async (req, res) => {
    await prisma.crmActivity.deleteMany({ where: { id: req.params.activityId, opportunityId: req.params.id } });
    const last = await prisma.crmActivity.findFirst({ where: { opportunityId: req.params.id }, orderBy: { at: 'desc' }, select: { at: true } });
    await prisma.crmOpportunity.update({ where: { id: req.params.id }, data: { lastActivityAt: last?.at ?? null } });
    res.json({ ok: true });
  }),
);

/** Photo prise en visite (appli du commercial) : rejoint les photos de l'affaire. */
crmRouter.post(
  '/:id/photos',
  requireAuth(...STAFF, SALES),
  upload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) throw new HttpError(422, 'Aucun fichier');
    const opp = await prisma.crmOpportunity.findUnique({ where: { id: req.params.id }, select: { id: true } });
    if (!opp) throw new HttpError(404, 'Affaire introuvable');
    const img = await storeImage(req.file.buffer);
    const photo = await prisma.opportunityPhoto.create({ data: { opportunityId: opp.id, url: img.url, thumbUrl: img.thumbUrl ?? null } });
    await prisma.crmOpportunity.update({ where: { id: opp.id }, data: { updatedAt: new Date() } });
    res.status(201).json({ photo });
  }),
);

/** Classer sans suite (récupérable) : spam, doublon, hors zone… */
crmRouter.post(
  '/:id/archive',
  requireAuth(...STAFF, SALES),
  asyncHandler(async (req, res) => {
    const d = crmArchiveInput.parse(req.body);
    const opp = await prisma.crmOpportunity.update({
      where: { id: req.params.id },
      data: { stage: 'archived', archivedReason: d.reason, archivedNote: d.note || null, archivedAt: new Date(), nextActionOn: null, nextActionNote: null },
    });
    res.json({ opportunity: opp });
  }),
);

/** Remettre une affaire clôturée dans la pipeline. */
crmRouter.post(
  '/:id/restore',
  requireAuth(...STAFF, SALES),
  asyncHandler(async (req, res) => {
    const cur = await prisma.crmOpportunity.findUnique({ where: { id: req.params.id }, select: { worksiteId: true, stage: true } });
    if (!cur) throw new HttpError(404, 'Affaire introuvable');
    if (cur.stage === 'won' && cur.worksiteId) throw new HttpError(409, 'Cette affaire est devenue un chantier : elle se suit maintenant depuis le chantier.');
    const opp = await prisma.crmOpportunity.update({
      where: { id: req.params.id },
      data: { stage: 'first_contact', archivedReason: null, archivedNote: null, archivedAt: null, lostReason: null },
    });
    res.json({ opportunity: opp });
  }),
);

/** Suppression définitive (spam, doublon, erreur de saisie) : photos et journal compris. Une affaire devenue chantier ne se supprime pas. */
crmRouter.delete(
  '/:id',
  requireAuth(...OFFICE, SALES),
  asyncHandler(async (req, res) => {
    const opp = await prisma.crmOpportunity.findUnique({ where: { id: req.params.id }, include: { worksite: { select: { ref: true } } } });
    if (!opp) throw new HttpError(404, 'Affaire introuvable');
    if (opp.worksiteId && opp.stage === 'won') throw new HttpError(409, `Affaire gagnée, liée au chantier ${opp.worksite?.ref ?? ''} : elle ne peut pas être supprimée.`);
    await prisma.crmOpportunity.delete({ where: { id: opp.id } });
    await prisma.auditLog.create({ data: { actorId: req.user!.id, action: 'crm_delete', entity: 'crm_opportunity', entityId: opp.id, meta: { title: opp.title, stage: opp.stage, source: opp.source } } });
    res.json({ ok: true });
  }),
);

/**
 * Préparer le devis : crée le chantier de l'affaire s'il n'existe pas encore (statut « devis à faire »),
 * puis un devis brouillon dessus. L'affaire passe « Devis à faire ».
 */
crmRouter.post(
  '/:id/quote',
  requireAuth(...OFFICE, SALES),
  asyncHandler(async (req, res) => {
    const opp = await prisma.crmOpportunity.findUnique({ where: { id: req.params.id } });
    if (!opp) throw new HttpError(404, 'Affaire introuvable');
    let worksiteId = opp.worksiteId;
    if (!worksiteId) {
      const ref = await nextWorksiteRef();
      const ws = await prisma.worksite.create({
        data: { ref, title: opp.title, status: 'quote_needed', clientId: opp.contactId, acpId: opp.acpId, quotedHt: opp.estimatedValue, source: 'crm' },
      });
      worksiteId = ws.id;
    }
    await prisma.crmOpportunity.update({
      where: { id: opp.id },
      data: { worksiteId, ...(['to_prospect', 'first_contact', 'awaiting_reply', 'interested', 'meeting_planned'].includes(opp.stage) ? { stage: 'meeting_done' } : {}) },
    });
    res.status(201).json({ worksiteId });
  }),
);

/** Transforme une opportunité gagnée en chantier. */
crmRouter.post(
  '/:id/win',
  requireAuth(...OFFICE, SALES),
  asyncHandler(async (req, res) => {
    const opp = await prisma.crmOpportunity.findUnique({ where: { id: req.params.id } });
    if (!opp) throw new HttpError(404, 'Opportunité introuvable');
    if (opp.worksiteId) {
      // chantier déjà créé (devis préparé depuis l'affaire) : on le fait passer « à planifier »
      const ws = await prisma.worksite.update({ where: { id: opp.worksiteId }, data: { status: 'to_plan' } });
      // devis accepté, intervention à planifier : « Première intervention à réaliser » (passe « Client acquis » dès qu'elle démarre)
      await prisma.crmOpportunity.update({ where: { id: opp.id }, data: { stage: 'first_job' } });
      await convertProspect(opp.contactId);
      await prisma.auditLog.create({ data: { actorId: req.user!.id, action: 'crm_win', entity: 'worksite', entityId: ws.id } });
      res.status(201).json({ worksite: ws });
      return;
    }

    const ref = await nextWorksiteRef();
    const ws = await prisma.worksite.create({
      data: {
        ref,
        title: opp.title,
        status: 'to_plan',
        clientId: opp.contactId,
        acpId: opp.acpId,
        quotedHt: opp.estimatedValue,
        source: 'crm',
      },
    });
    await prisma.crmOpportunity.update({
      where: { id: opp.id },
      data: { stage: 'first_job', worksiteId: ws.id },
    });
    await convertProspect(opp.contactId);
    await prisma.auditLog.create({
      data: { actorId: req.user!.id, action: 'crm_win', entity: 'worksite', entityId: ws.id },
    });
    res.status(201).json({ worksite: ws });
  }),
);

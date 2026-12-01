import { Router } from 'express';
import { crmOpportunityInput, CRM_STAGES } from '@jjd/shared';
import { prisma, nextWorksiteRef } from '../db.js';
import { asyncHandler, HttpError } from '../lib/http.js';
import { requireAuth, STAFF, OFFICE, SALES } from '../lib/auth.js';

export const crmRouter = Router();

/** Pipeline groupé par étape (vue kanban). */
crmRouter.get(
  '/',
  requireAuth(...STAFF, SALES),
  asyncHandler(async (_req, res) => {
    const opps = await prisma.crmOpportunity.findMany({
      where: { stage: { notIn: ['won', 'lost'] } },
      orderBy: [{ nextActionOn: 'asc' }, { updatedAt: 'desc' }],
      include: {
        contact: { select: { id: true, name: true } },
        acp: { select: { id: true, name: true } },
        owner: { select: { id: true, email: true } },
        worksite: { select: { id: true, ref: true } },
        photos: { select: { id: true, url: true, thumbUrl: true }, orderBy: { createdAt: 'asc' } },
      },
    });
    const columns = CRM_STAGES.filter((s) => s !== 'won' && s !== 'lost').map((stage) => ({
      stage,
      items: opps.filter((o) => o.stage === stage),
    }));
    res.json({ columns });
  }),
);

crmRouter.get(
  '/closed',
  requireAuth(...STAFF, SALES),
  asyncHandler(async (req, res) => {
    const { stage } = req.query as Record<string, string>;
    const items = await prisma.crmOpportunity.findMany({
      where: { stage: stage === 'won' || stage === 'lost' ? stage : { in: ['won', 'lost'] } },
      orderBy: { updatedAt: 'desc' },
      take: 2000,
      include: { contact: { select: { name: true } }, worksite: { select: { ref: true } } },
    });
    res.json({ items });
  }),
);

crmRouter.post(
  '/',
  requireAuth(...STAFF, SALES),
  asyncHandler(async (req, res) => {
    // les photos d'une demande se déposent uniquement via le parcours portail
    // (POST /api/portal/requests) — jamais recréées/écrasées depuis cette route bureau
    const { photos: _photos, ...data } = crmOpportunityInput.parse(req.body);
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
    const opp = await prisma.crmOpportunity.update({ where: { id: req.params.id }, data });
    res.json({ opportunity: opp });
  }),
);

/** Transforme une opportunité gagnée en chantier. */
crmRouter.post(
  '/:id/win',
  requireAuth(...OFFICE, SALES),
  asyncHandler(async (req, res) => {
    const opp = await prisma.crmOpportunity.findUnique({ where: { id: req.params.id } });
    if (!opp) throw new HttpError(404, 'Opportunité introuvable');
    if (opp.worksiteId) throw new HttpError(409, 'Un chantier existe déjà pour cette opportunité');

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
      data: { stage: 'won', worksiteId: ws.id },
    });
    await prisma.auditLog.create({
      data: { actorId: req.user!.id, action: 'crm_win', entity: 'worksite', entityId: ws.id },
    });
    res.status(201).json({ worksite: ws });
  }),
);

import { Router } from 'express';
import multer from 'multer';
import { worksiteReportInput, reportSignInput, reportReviewInput, normalizeName } from '@jjd/shared';
import { prisma } from '../db.js';
import { asyncHandler, HttpError } from '../lib/http.js';
import { requireAuth, STAFF, FIELD_OFFICE } from '../lib/auth.js';
import { storeImage } from '../lib/media.js';
import { unitDisplay } from '../lib/units.js';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

const reportInclude = {
  photos: { orderBy: { createdAt: 'asc' } },
  worksite: { select: { id: true, ref: true, title: true, address: true, box: true, postalCode: true, city: true, client: { select: { name: true } }, acp: { select: { name: true } } } },
  author: { select: { email: true } },
  unit: { select: { id: true, label: true, floor: true, door: true, occupantName: true, contact: { select: { name: true } } } },
} as const;

/** Lot choisi pour un rapport : doit appartenir à l'immeuble du chantier ; sinon un libellé libre (« 3e étage »). */
async function resolveUnit(worksiteId: string, unitId: string | null | undefined, unitLabel: string | null | undefined) {
  if (unitId === undefined && unitLabel === undefined) return {};
  if (unitId) {
    const ws = await prisma.worksite.findUnique({ where: { id: worksiteId }, select: { acpId: true } });
    const unit = await prisma.buildingUnit.findUnique({ where: { id: unitId }, include: { contact: { select: { name: true } } } });
    if (!unit || !ws?.acpId || unit.acpId !== ws.acpId) throw new HttpError(422, 'Ce lot n’appartient pas à l’immeuble du chantier');
    return { unitId, unitLabel: unitDisplay(unit) };
  }
  return { unitId: null, unitLabel: unitLabel?.trim() || null };
}

interface ReportWithWorksite { worksite: { acp: { name: string } | null } & Record<string, unknown> }
function shapeReport<T extends ReportWithWorksite>(r: T) {
  const { acp, ...worksiteRest } = r.worksite;
  return { ...r, worksite: { ...worksiteRest, building: acp } };
}

async function authorName(userId: string | undefined): Promise<string> {
  if (!userId) return 'Terrain';
  const u = await prisma.user.findUnique({ where: { id: userId }, include: { person: true } });
  return u?.person?.displayName || u?.person?.firstName || u?.email || 'Terrain';
}

/* ------------------------------------------ sous /api/worksites/:worksiteId/reports */

export const worksiteReportsRouter = Router({ mergeParams: true });

worksiteReportsRouter.get(
  '/',
  requireAuth(...STAFF),
  asyncHandler(async (req, res) => {
    const items = await prisma.worksiteReport.findMany({
      where: { worksiteId: req.params.worksiteId },
      orderBy: { date: 'desc' },
      include: reportInclude,
    });
    res.json({ items: items.map(shapeReport) });
  }),
);

/** Étages / lots de l'immeuble du chantier, avec l'état de leurs rapports (brouillon en cours, signés) — choix au début du rapport. */
worksiteReportsRouter.get(
  '/units',
  requireAuth(...STAFF),
  asyncHandler(async (req, res) => {
    const ws = await prisma.worksite.findUnique({ where: { id: req.params.worksiteId }, select: { acpId: true } });
    if (!ws) throw new HttpError(404, 'Chantier introuvable');
    const [units, reports] = await Promise.all([
      ws.acpId ? prisma.buildingUnit.findMany({ where: { acpId: ws.acpId }, orderBy: [{ position: 'asc' }, { label: 'asc' }], include: { contact: { select: { name: true, phone: true, email: true } } } }) : [],
      prisma.worksiteReport.findMany({ where: { worksiteId: req.params.worksiteId, kind: { not: 'reception' } }, select: { id: true, status: true, unitId: true, unitLabel: true, signedAt: true } }),
    ]);
    const stats = (match: (r: (typeof reports)[number]) => boolean) => {
      const mine = reports.filter(match);
      return { draftId: mine.find((r) => r.status === 'draft')?.id ?? null, signed: mine.filter((r) => r.status === 'signed').length };
    };
    // étages saisis à la main sur ce chantier (immeuble sans fiches de lots) : on les repropose
    const free = [...new Set(reports.filter((r) => !r.unitId && r.unitLabel).map((r) => r.unitLabel!))];
    res.json({
      units: units.map((u) => ({ id: u.id, label: u.label, floor: u.floor, door: u.door, occupant: u.contact?.name ?? u.occupantName, display: unitDisplay(u), ...stats((r) => r.unitId === u.id) })),
      freeLabels: free.map((label) => ({ label, ...stats((r) => !r.unitId && r.unitLabel === label) })),
      whole: stats((r) => !r.unitId && !r.unitLabel),
    });
  }),
);

worksiteReportsRouter.post(
  '/',
  requireAuth(...STAFF),
  asyncHandler(async (req, res) => {
    const worksiteId = req.params.worksiteId as string;
    const ws = await prisma.worksite.findUnique({ where: { id: worksiteId } });
    if (!ws) throw new HttpError(404, 'Chantier introuvable');
    const data = worksiteReportInput.parse(req.body);
    const report = await prisma.worksiteReport.create({
      data: {
        worksiteId,
        eventId: data.eventId ?? null,
        ...(await resolveUnit(worksiteId, data.unitId, data.unitLabel)),
        authorId: req.user!.id,
        authorName: await authorName(req.user!.id),
        date: data.date ?? new Date(),
        workDone: data.workDone ?? null,
        notes: data.notes ?? null,
      },
      include: reportInclude,
    });
    res.status(201).json({ report: shapeReport(report) });
  }),
);

/* ------------------------------------------------------ sous /api/reports/:id */

export const reportsRouter = Router();

/** File de relecture des rapports signés (bureau/chef de chantier) — tous statuts, filtrables côté client (onglets). */
reportsRouter.get(
  '/review-queue',
  requireAuth(...FIELD_OFFICE),
  asyncHandler(async (req, res) => {
    const where: Record<string, unknown> = { status: 'signed' };
    if (req.user!.role === 'foreman') {
      if (!req.user!.personId) return res.json({ items: [] });
      where.worksite = { managerId: req.user!.personId };
    }
    const items = await prisma.worksiteReport.findMany({
      where,
      orderBy: { signedAt: 'desc' },
      include: reportInclude,
      take: 200,
    });
    res.json({ items: items.map(shapeReport) });
  }),
);

reportsRouter.get(
  '/:id',
  requireAuth(...STAFF),
  asyncHandler(async (req, res) => {
    const report = await prisma.worksiteReport.findUnique({ where: { id: req.params.id }, include: reportInclude });
    if (!report) throw new HttpError(404, 'Rapport introuvable');
    res.json({ report: shapeReport(report) });
  }),
);

reportsRouter.patch(
  '/:id',
  requireAuth(...STAFF),
  asyncHandler(async (req, res) => {
    const existing = await prisma.worksiteReport.findUnique({ where: { id: req.params.id } });
    if (!existing) throw new HttpError(404, 'Rapport introuvable');
    if (existing.status === 'signed') throw new HttpError(409, 'Rapport déjà signé');
    const data = worksiteReportInput.partial().parse(req.body);
    const report = await prisma.worksiteReport.update({
      where: { id: existing.id },
      data: {
        workDone: data.workDone ?? undefined,
        notes: data.notes ?? undefined,
        date: data.date ?? undefined,
        eventId: data.eventId === undefined ? undefined : data.eventId,
        ...(await resolveUnit(existing.worksiteId, data.unitId, data.unitLabel)),
      },
      include: reportInclude,
    });
    res.json({ report: shapeReport(report) });
  }),
);

reportsRouter.post(
  '/:id/photos',
  requireAuth(...STAFF),
  upload.single('file'),
  asyncHandler(async (req, res) => {
    const report = await prisma.worksiteReport.findUnique({ where: { id: req.params.id } });
    if (!report) throw new HttpError(404, 'Rapport introuvable');
    if (!req.file) throw new HttpError(422, 'Aucun fichier');
    const img = await storeImage(req.file.buffer);
    const photo = await prisma.reportPhoto.create({
      data: { reportId: report.id, url: img.url, thumbUrl: img.thumbUrl, caption: String(req.body.caption ?? '').trim() || null },
    });
    res.status(201).json({ photo });
  }),
);

reportsRouter.delete(
  '/:id/photos/:photoId',
  requireAuth(...STAFF),
  asyncHandler(async (req, res) => {
    await prisma.reportPhoto.deleteMany({ where: { id: req.params.photoId, reportId: req.params.id } });
    res.json({ ok: true });
  }),
);

/** Signature du client (data URL PNG, capturée au doigt sur l'appareil). */
reportsRouter.post(
  '/:id/sign',
  requireAuth(...STAFF),
  asyncHandler(async (req, res) => {
    const report = await prisma.worksiteReport.findUnique({ where: { id: req.params.id } });
    if (!report) throw new HttpError(404, 'Rapport introuvable');
    if (report.status === 'signed') throw new HttpError(409, 'Déjà signé');
    const { clientName, signature, occupantPhone, occupantEmail } = reportSignInput.parse(req.body);

    const m = /^data:image\/\w+;base64,(.+)$/.exec(signature.trim());
    if (!m) throw new HttpError(422, 'Signature illisible');
    const img = await storeImage(Buffer.from(m[1]!, 'base64'));

    // Lot sans occupant connu : la personne qui signe sur place devient l'occupant de la fiche du lot
    // (fiche contact créée avec le téléphone / l'e-mail relevés) — la prochaine fois, son nom est proposé d'office.
    let unitLabel: string | undefined;
    if (report.unitId) {
      const unit = await prisma.buildingUnit.findUnique({ where: { id: report.unitId }, include: { contact: true } });
      if (unit && !unit.contactId) {
        const contact = await prisma.contact.create({
          data: {
            name: clientName, normalizedName: normalizeName(clientName), kind: 'individual',
            phone: occupantPhone || null, email: occupantEmail || null, linkedAcpId: unit.acpId, source: 'manual',
          },
        });
        const linked = await prisma.buildingUnit.update({ where: { id: unit.id }, data: { contactId: contact.id }, include: { contact: { select: { name: true } } } });
        unitLabel = unitDisplay(linked);
      } else if (unit?.contact && ((occupantPhone && !unit.contact.phone) || (occupantEmail && !unit.contact.email))) {
        await prisma.contact.update({ where: { id: unit.contact.id }, data: { phone: unit.contact.phone || occupantPhone || null, email: unit.contact.email || occupantEmail || null } });
      }
    }

    const updated = await prisma.worksiteReport.update({
      where: { id: report.id },
      data: { clientName, signatureUrl: img.url, signedAt: new Date(), status: 'signed', ...(unitLabel ? { unitLabel } : {}) },
      include: reportInclude,
    });
    await prisma.auditLog.create({
      data: { actorId: req.user!.id, action: 'report_signed', entity: 'worksite_report', entityId: report.id, meta: { clientName } },
    });

    // trace dans le fil de chantier
    const thread = await prisma.thread.upsert({
      where: { worksiteId: report.worksiteId },
      create: { worksiteId: report.worksiteId },
      update: {},
    });
    await prisma.message.create({
      data: { threadId: thread.id, authorName: updated.authorName, kind: 'status', body: `Rapport d'intervention${updated.unitLabel ? ` (${updated.unitLabel})` : ''} signé par ${clientName}` },
    });

    res.json({ report: shapeReport(updated) });
  }),
);

/** Relecture interne (valider / demander un complément) — jamais visible du client, ne touche pas à la signature. */
reportsRouter.post(
  '/:id/review',
  requireAuth(...FIELD_OFFICE),
  asyncHandler(async (req, res) => {
    const report = await prisma.worksiteReport.findUnique({ where: { id: req.params.id }, select: { id: true, status: true, worksiteId: true, worksite: { select: { managerId: true } } } });
    if (!report) throw new HttpError(404, 'Rapport introuvable');
    if (report.status !== 'signed') throw new HttpError(409, 'Le rapport doit être signé avant relecture');
    if (req.user!.role === 'foreman' && report.worksite.managerId !== req.user!.personId) {
      throw new HttpError(403, 'Ce rapport ne concerne pas vos chantiers');
    }
    const { decision, note } = reportReviewInput.parse(req.body);
    if (decision === 'needs_info' && !note?.trim()) throw new HttpError(422, 'Précise ce qui manque.');

    const updated = await prisma.worksiteReport.update({
      where: { id: report.id },
      data: { reviewStatus: decision, reviewNote: note?.trim() || null, reviewedAt: new Date(), reviewedById: req.user!.id },
      include: reportInclude,
    });

    if (decision === 'needs_info') {
      const thread = await prisma.thread.upsert({ where: { worksiteId: report.worksiteId }, create: { worksiteId: report.worksiteId }, update: {} });
      await prisma.message.create({
        data: { threadId: thread.id, authorName: await authorName(req.user!.id), kind: 'status', body: `Rapport à compléter : ${note!.trim()}` },
      });
    }

    res.json({ report: shapeReport(updated) });
  }),
);

reportsRouter.delete(
  '/:id',
  requireAuth(...STAFF),
  asyncHandler(async (req, res) => {
    const r = await prisma.worksiteReport.findUnique({ where: { id: req.params.id } });
    if (!r) throw new HttpError(404, 'Rapport introuvable');
    if (r.status === 'signed') throw new HttpError(409, 'Un rapport signé ne peut pas être supprimé');
    await prisma.worksiteReport.delete({ where: { id: r.id } });
    res.json({ ok: true });
  }),
);

import { notifyPlanning } from '../lib/native-push.js';
import { Router } from 'express';
import path from 'node:path';
import { createReadStream, existsSync } from 'node:fs';
import multer from 'multer';
import { z } from 'zod';
import { planningEventInput, teamInput, consumableInput, vehicleInput, vehicleDocInput, vehicleRepairInput, vehicleCostPerKm, absenceInput, ABSENCE_PARTS, ABSENCE_NOON_MINUTES } from '@jjd/shared';
import { prisma } from '../db.js';
import { insensitive } from '../lib/search.js';
import { asyncHandler, HttpError } from '../lib/http.js';
import { requireAuth, STAFF, OFFICE, FIELD_OFFICE, SALES } from '../lib/auth.js';
import { salesView } from '../lib/sales-view.js';
// commercial(e) : gère le planning (voir, créer, déplacer, supprimer des interventions et rendez-vous) ;
// véhicules, matériel et absences en lecture seule, sans coûts
import { upsertEvent, deleteEvent, gcalEnabled } from '../lib/gcal.js';
import { composeGcalEvent, composeGcalGroup, composeGcalAbsence } from '../lib/gcal-format.js';
import { refreshWorksiteStatus } from '../lib/worksite-status.js';
import { attachPhotoRoutes } from '../lib/photo-upload.js';
import { vehicleCostBreakdown } from '../lib/vehicle-cost.js';
import { storeFile, UPLOADS_DIR } from '../lib/media.js';
import { syncFineDebt, dropFineDebt } from '../lib/fine-debt.js';
import { extractFine } from '../lib/fine-extract.js';
import { planningWeather } from '../lib/weather.js';

const docUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

/** Résout le chemin disque d'un fichier « /uploads/… » stocké par storeFile. */
function resolveUpload(rel: string): string {
  const clean = rel.replace(/^\/?uploads\//, '').replace(/\\/g, '/');
  return path.join(UPLOADS_DIR, path.normalize(clean));
}

export const planningRouter = Router();

const SLOT_INCLUDE = {
  worksite: {
    select: {
      ref: true, title: true, address: true, box: true, postalCode: true, city: true,
      manager: { select: { displayName: true, firstName: true } },
      acp: { select: { digicode: true, accessNote: true } },
      contacts: { orderBy: { position: 'asc' as const }, select: { role: true, name: true, phone: true } },
    },
  },
  team: { select: { name: true } },
  vehicles: { include: { vehicle: { select: { plate: true, model: true, brand: true, code: true } }, driver: { select: { displayName: true, firstName: true } } } },
  assignments: { include: { person: { select: { displayName: true, firstName: true } } } },
  equipment: { include: { equipment: { select: { name: true } } } },
  consumables: { include: { consumable: { select: { name: true, unit: true } } } },
};

/** jour calendaire (AAAA-MM-JJ) à Bruxelles */
const brusselsDay = (d: Date) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Brussels' }).format(d);

/**
 * Pousse un créneau vers Google Agenda. Les interventions d'un même chantier le même jour (matin / après-midi, plusieurs équipes…)
 * ne forment qu'UNE fiche Google (voir syncGroup) ; les rendez-vous et les fiches importées de Google gardent la leur.
 * Renvoie l'id de la fiche Google qui représente ce créneau.
 */
export async function syncToGoogle(eventId: string): Promise<string | null> {
  const head = await prisma.planningEvent.findUnique({ where: { id: eventId }, select: { worksiteId: true, startAt: true, kind: true, source: true } });
  if (!head) return null;
  if (head.kind !== 'intervention' || head.source) return syncSingle(eventId);
  return syncGroup(head.worksiteId, brusselsDay(head.startAt));
}

async function syncSingle(eventId: string): Promise<string | null> {
  const ev = await prisma.planningEvent.findUnique({ where: { id: eventId }, include: SLOT_INCLUDE });
  if (!ev) return null;
  // même présentation que les anciennes fiches Google Agenda (titre complet, blocs avec icônes) : voir lib/gcal-format.ts
  const { summary, description, location, colorId } = composeGcalEvent(ev);
  const gid = await upsertEvent(ev.googleEventId, { summary, description, location, colorId, start: ev.startAt, end: ev.endAt, allDay: ev.allDay });
  if (gid && gid !== ev.googleEventId) await prisma.planningEvent.update({ where: { id: ev.id }, data: { googleEventId: gid } });
  return gid;
}

/** Une fiche Google pour tous les créneaux d'intervention d'un chantier un jour donné ; les anciennes fiches en double sont supprimées. */
async function syncGroup(worksiteId: string, day: string): Promise<string | null> {
  const d0 = new Date(`${day}T00:00:00Z`).getTime();
  const near = await prisma.planningEvent.findMany({
    where: { worksiteId, kind: 'intervention', source: null, startAt: { gte: new Date(d0 - 86400000), lt: new Date(d0 + 2 * 86400000) } },
    include: SLOT_INCLUDE,
    orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
  });
  const slots = near.filter((s) => brusselsDay(s.startAt) === day);
  if (slots.length === 0) return null;
  // la fiche Google déjà existante est conservée (le premier créneau qui en a une), sinon on en crée une
  const primary = slots.find((s) => s.googleEventId) ?? slots[0]!;
  const merged = composeGcalGroup(slots);
  const gid = await upsertEvent(primary.googleEventId, {
    summary: merged.summary, description: merged.description, location: merged.location, colorId: merged.colorId,
    start: merged.start, end: merged.end, allDay: merged.allDay,
  });
  for (const s of slots) {
    if (s.id === primary.id || !s.googleEventId) continue;
    await deleteEvent(s.googleEventId);
    await prisma.planningEvent.update({ where: { id: s.id }, data: { googleEventId: null } });
  }
  if (gid && gid !== primary.googleEventId) await prisma.planningEvent.update({ where: { id: primary.id }, data: { googleEventId: gid } });
  return gid;
}

/** Météo jour par jour pour l'en-tête du planning (zone Bruxelles / Brabant wallon). */
planningRouter.get(
  '/weather',
  requireAuth(...STAFF, SALES),
  asyncHandler(async (_req, res) => {
    res.json({ days: await planningWeather() });
  }),
);

planningRouter.get(
  '/',
  requireAuth(...STAFF, SALES),
  asyncHandler(async (req, res) => {
    const { from, to, worksiteId, personId } = req.query as Record<string, string>;
    const where: Record<string, unknown> = {};
    if (from || to) where.startAt = { ...(from ? { gte: new Date(from) } : {}), ...(to ? { lte: new Date(to) } : {}) };
    if (worksiteId) where.worksiteId = worksiteId;
    if (personId) where.assignments = { some: { personId } };
    const items = await prisma.planningEvent.findMany({
      where,
      orderBy: { startAt: 'asc' },
      include: {
        worksite: { select: { id: true, ref: true, title: true, city: true, address: true, box: true, postalCode: true, outdoor: true, acp: { select: { photoThumbUrl: true } } } },
        team: { select: { id: true, name: true, color: true } },
        vehicles: {
          include: {
            vehicle: { select: { id: true, plate: true, model: true, brand: true, code: true, seats: true } },
            driver: { select: { id: true, displayName: true, firstName: true } },
          },
        },
        assignments: { include: { person: { select: { id: true, displayName: true, firstName: true, phone: true } } } },
        equipment: { include: { equipment: { select: { id: true, name: true } } } },
        consumables: { include: { consumable: { select: { id: true, name: true, unit: true } } } },
        leadPerson: { select: { id: true, displayName: true, firstName: true } },
        driverPerson: { select: { id: true, displayName: true, firstName: true } },
      },
    });
    res.json({ items, googleSync: gcalEnabled() });
  }),
);

/**
 * Rattrapage historique : pousse vers Google Agenda les événements jamais synchronisés
 * (googleEventId encore vide) — typiquement tout ce qui a été créé avant l'activation de la
 * synchro. Ne touche JAMAIS un événement déjà synchronisé (googleEventId déjà posé) : si
 * quelqu'un a corrigé l'horaire ou ajouté un invité directement dans Google Agenda, ce
 * rattrapage ne l'écrase pas — seule une modification faite depuis l'appli le fait (voir
 * syncToGoogle, appelé sur chaque création/modification normale).
 */
planningRouter.post(
  '/gcal-backfill',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    if (!gcalEnabled()) throw new HttpError(422, 'Synchro Google Agenda non configurée');
    // ?reformat=1 : réécrit dans la nouvelle présentation les événements À VENIR déjà envoyés depuis l'appli. Jamais les événements
    // importés de Google (source « agenda-import » : fiches faites à la main) ni ceux du passé.
    const reformat = (req.query as Record<string, string>).reformat === '1';
    const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0);
    const missing = await prisma.planningEvent.findMany({
      where: reformat ? { googleEventId: { not: null }, source: null, startAt: { gte: startOfToday } } : { googleEventId: null },
      select: { id: true, worksiteId: true, startAt: true, kind: true, source: true },
    });
    let synced = 0;
    const errors: string[] = [];
    // les interventions d'un même chantier le même jour partagent une seule fiche Google : on ne la traite qu'une fois
    const done = new Set<string>();
    for (const ev of missing) {
      const key = ev.kind === 'intervention' && !ev.source ? `${ev.worksiteId}|${brusselsDay(ev.startAt)}` : ev.id;
      if (done.has(key)) { synced++; continue; }
      done.add(key);
      try {
        if (await syncToGoogle(ev.id)) synced++;
        else errors.push(`${ev.id} : échec silencieux (voir logs serveur)`);
      } catch (e) {
        errors.push(`${ev.id} : ${(e as Error).message}`);
      }
    }
    res.json({ total: missing.length, synced, errors });
  }),
);

planningRouter.get(
  '/:id',
  requireAuth(...STAFF, SALES),
  asyncHandler(async (req, res) => {
    const ev = await withIncludes(req.params.id!);
    if (!ev) throw new HttpError(404, 'Affectation introuvable');
    res.json({ event: ev });
  }),
);

/**
 * Un rendez-vous n'a pas toujours de chantier (fournisseur, prospect, banque…). Plutôt que de l'imputer à un chantier ou à un
 * poste au hasard, on le range sous un poste de frais dédié « E-RDV · Rendez-vous sans chantier », créé au premier besoin.
 */
const MEETING_FALLBACK_REF = 'E-RDV';
async function meetingFallbackWorksiteId(): Promise<string> {
  const found = await prisma.worksite.findUnique({ where: { ref: MEETING_FALLBACK_REF }, select: { id: true } });
  if (found) return found.id;
  const created = await prisma.worksite.upsert({
    where: { ref: MEETING_FALLBACK_REF },
    update: {},
    create: { ref: MEETING_FALLBACK_REF, title: 'Rendez-vous sans chantier', kind: 'overhead' },
    select: { id: true },
  });
  return created.id;
}
async function resolveEventWorksiteId(kind: string, worksiteId: string | null | undefined): Promise<string> {
  if (worksiteId) return worksiteId;
  if (kind === 'meeting') return meetingFallbackWorksiteId();
  throw new HttpError(422, 'Choisissez le chantier de l’intervention.');
}

planningRouter.post(
  '/',
  requireAuth(...FIELD_OFFICE, SALES),
  asyncHandler(async (req, res) => {
    const d = planningEventInput.parse(req.body);
    if (d.kind === 'meeting' && !d.worksiteId && !d.title?.trim()) throw new HttpError(422, 'Indiquez l’objet du rendez-vous.');
    const ev = await prisma.planningEvent.create({
      data: {
        worksiteId: await resolveEventWorksiteId(d.kind, d.worksiteId),
        title: d.title ?? null,
        startAt: d.startAt,
        endAt: d.endAt,
        allDay: d.allDay,
        status: d.status,
        kind: d.kind,
        teamId: d.teamId ?? null,
        leadPersonId: d.leadPersonId ?? null,
        driverPersonId: d.driverPersonId ?? null,
        departureAt: d.departureAt ?? null,
        departureFrom: d.departureFrom ?? null,
        meetingOnSite: d.meetingOnSite,
        meetingAddress: d.meetingAddress ?? null,
        meetingBox: d.meetingBox ?? null,
        meetingPostalCode: d.meetingPostalCode ?? null,
        meetingCity: d.meetingCity ?? null,
        tasksNote: d.tasksNote ?? null,
        accessNote: d.accessNote ?? null,
        materialsNote: d.materialsNote ?? null,
        note: d.note ?? null,
        createdById: req.user!.id,
        assignments: { create: d.personIds.map((personId) => ({ personId })) },
        equipment: { create: d.equipmentIds.map((equipmentId) => ({ equipmentId })) },
        consumables: { create: d.consumables.map((c) => ({ consumableId: c.consumableId, qty: c.qty })) },
        vehicles: { create: d.vehicles.map((v) => ({ vehicleId: v.vehicleId, driverPersonId: v.driverPersonId ?? null })) },
      },
    });
    await syncToGoogle(ev.id);
    await refreshWorksiteStatus(ev.worksiteId, 'event'); // intervention planifiée : le chantier passe « Planifié » / reprend
    void notifyPlanning(ev.id, req.user!.id).catch(() => {});
    res.status(201).json({ event: await withIncludes(ev.id) });
  }),
);

planningRouter.patch(
  '/:id',
  requireAuth(...FIELD_OFFICE, SALES),
  asyncHandler(async (req, res) => {
    const d = planningEventInput.partial().parse(req.body);
    const before = await prisma.planningEvent.findUnique({ where: { id: req.params.id }, select: { worksiteId: true, startAt: true, kind: true, source: true } });
    // chantier retiré d'un rendez-vous (null explicite) → poste « Rendez-vous sans chantier »
    const nextWorksiteId = d.worksiteId === undefined ? undefined
      : await resolveEventWorksiteId(d.kind ?? before?.kind ?? 'intervention', d.worksiteId);
    await prisma.planningEvent.update({
      where: { id: req.params.id },
      data: {
        worksiteId: nextWorksiteId,
        title: d.title,
        startAt: d.startAt ?? undefined,
        endAt: d.endAt ?? undefined,
        allDay: d.allDay ?? undefined,
        status: d.status ?? undefined,
        kind: d.kind ?? undefined,
        teamId: d.teamId,
        leadPersonId: d.leadPersonId,
        driverPersonId: d.driverPersonId,
        departureAt: d.departureAt,
        departureFrom: d.departureFrom,
        meetingOnSite: d.meetingOnSite ?? undefined,
        meetingAddress: d.meetingAddress,
        meetingBox: d.meetingBox,
        meetingPostalCode: d.meetingPostalCode,
        meetingCity: d.meetingCity,
        tasksNote: d.tasksNote,
        accessNote: d.accessNote,
        materialsNote: d.materialsNote,
        note: d.note,
        ...(d.personIds
          ? { assignments: { deleteMany: {}, create: d.personIds.map((personId) => ({ personId })) } }
          : {}),
        ...(d.equipmentIds
          ? { equipment: { deleteMany: {}, create: d.equipmentIds.map((equipmentId) => ({ equipmentId })) } }
          : {}),
        ...(d.consumables
          ? { consumables: { deleteMany: {}, create: d.consumables.map((c) => ({ consumableId: c.consumableId, qty: c.qty })) } }
          : {}),
        ...(d.vehicles
          ? { vehicles: { deleteMany: {}, create: d.vehicles.map((v) => ({ vehicleId: v.vehicleId, driverPersonId: v.driverPersonId ?? null })) } }
          : {}),
      },
    });
    await syncToGoogle(req.params.id!);
    const afterEv = await prisma.planningEvent.findUnique({ where: { id: req.params.id }, select: { worksiteId: true } });
    await refreshWorksiteStatus(afterEv?.worksiteId, 'event');
    if (before && afterEv && before.worksiteId !== afterEv.worksiteId) await refreshWorksiteStatus(before.worksiteId, 'event');
    // créneau déplacé vers un autre jour / chantier, ou changé de nature : la fiche Google qu'il quitte doit être recalculée
    if (before && before.kind === 'intervention' && !before.source) {
      const after = await prisma.planningEvent.findUnique({ where: { id: req.params.id }, select: { worksiteId: true, startAt: true, kind: true } });
      if (after && (after.worksiteId !== before.worksiteId || after.kind !== before.kind || brusselsDay(after.startAt) !== brusselsDay(before.startAt))) {
        await syncGroup(before.worksiteId, brusselsDay(before.startAt));
      }
    }
    void notifyPlanning(req.params.id!, req.user!.id).catch(() => {});
    res.json({ event: await withIncludes(req.params.id!) });
  }),
);

planningRouter.delete(
  '/:id',
  requireAuth(...OFFICE, SALES),
  asyncHandler(async (req, res) => {
    const ev = await prisma.planningEvent.findUnique({ where: { id: req.params.id } });
    if (!ev) throw new HttpError(404, 'Événement introuvable');
    if (ev.googleEventId) await deleteEvent(ev.googleEventId);
    await prisma.planningEvent.delete({ where: { id: req.params.id } });
    // il reste peut-être d'autres créneaux ce jour-là sur ce chantier : la fiche Google commune est recalculée
    if (ev.kind === 'intervention' && !ev.source) await syncGroup(ev.worksiteId, brusselsDay(ev.startAt));
    await refreshWorksiteStatus(ev.worksiteId, 'event'); // dernière intervention supprimée : retour « À planifier »
    res.status(204).end();
  }),
);

/** Fiche de chantier imprimable : tout ce qu'il faut donner à l'équipe. */
planningRouter.get(
  '/:id/fiche',
  requireAuth(...STAFF, SALES),
  asyncHandler(async (req, res) => {
    const ev = await prisma.planningEvent.findUnique({
      where: { id: req.params.id },
      include: {
        worksite: {
          select: {
            id: true,
            ref: true,
            title: true,
            description: true,
            address: true,
            postalCode: true,
            city: true,
            client: { select: { name: true, phone: true } },
            acp: {
              select: {
                name: true,
                digicode: true,
                accessNote: true,
                acpKeyContacts: { orderBy: { position: 'asc' }, select: { role: true, name: true, phone: true } },
              },
            },
            manager: { select: { displayName: true, firstName: true, phone: true } },
            tasks: {
              where: { status: { not: 'done' } },
              orderBy: { position: 'asc' },
              select: {
                id: true, title: true, dueOn: true,
                assignee: { select: { displayName: true, firstName: true } }, // ancien champ (une seule personne)
                assignees: { select: { person: { select: { displayName: true, firstName: true } } } }, // responsables (plusieurs)
              },
            },
          },
        },
        team: { select: { name: true } },
        vehicles: { include: { vehicle: { select: { code: true, brand: true, model: true, plate: true } } } },
        assignments: {
          include: { person: { select: { displayName: true, firstName: true, role: true, phone: true } } },
        },
        equipment: { include: { equipment: { select: { name: true, reference: true } } } },
        consumables: { include: { consumable: { select: { name: true, unit: true } } } },
        createdBy: { select: { email: true } },
      },
    });
    if (!ev) throw new HttpError(404, 'Affectation introuvable');

    const w = ev.worksite;
    const address = [w.address, [w.postalCode, w.city].filter(Boolean).join(' ')].filter(Boolean).join(', ');

    res.json({
      fiche: {
        id: ev.id,
        title: ev.title,
        startAt: ev.startAt,
        endAt: ev.endAt,
        allDay: ev.allDay,
        instructions: ev.note,
        // ce qui est saisi sur le créneau lui-même (formulaire d'affectation) : jusqu'ici absent de la fiche imprimée
        tasksNote: ev.tasksNote,
        accessNote: ev.accessNote,
        materialsNote: ev.materialsNote,
        departure: ev.departureAt || ev.departureFrom ? { at: ev.departureAt, from: ev.departureFrom } : null,
        worksite: { id: w.id, ref: w.ref, title: w.title, description: w.description, address },
        client: w.client,
        building: w.acp
          ? { name: w.acp.name, digicode: w.acp.digicode, accessNote: w.acp.accessNote, contacts: w.acp.acpKeyContacts }
          : null,
        manager: w.manager ? { name: w.manager.displayName || w.manager.firstName, phone: w.manager.phone } : null,
        team: ev.team?.name ?? null,
        vehicles: ev.vehicles.map((v) => ({
          label: v.vehicle.model || v.vehicle.brand || v.vehicle.plate || v.vehicle.code || 'Véhicule', plate: v.vehicle.plate,
        })),
        people: ev.assignments.map((a) => ({
          name: a.person.displayName || a.person.firstName,
          role: a.person.role,
          phone: a.person.phone,
        })),
        equipment: ev.equipment.map((e) => ({ name: e.equipment.name, reference: e.equipment.reference })),
        consumables: ev.consumables.map((c) => ({ name: c.consumable.name, qty: c.qty, unit: c.consumable.unit })),
        tasks: w.tasks.map((t) => {
          const names = t.assignees.map((a) => a.person.displayName || a.person.firstName);
          if (!names.length && t.assignee) names.push(t.assignee.displayName || t.assignee.firstName);
          return { title: t.title, assignee: names.length ? names.join(', ') : null, dueOn: t.dueOn };
        }),
      },
    });
  }),
);

async function withIncludes(id: string) {
  return prisma.planningEvent.findUnique({
    where: { id },
    include: {
      worksite: { select: { id: true, ref: true, title: true, city: true, address: true, box: true, postalCode: true, outdoor: true } },
      team: true,
      vehicles: { include: { vehicle: true, driver: { select: { id: true, displayName: true, firstName: true } } } },
      assignments: { include: { person: { select: { id: true, displayName: true, firstName: true, phone: true } } } },
      equipment: { include: { equipment: { select: { id: true, name: true } } } },
      consumables: { include: { consumable: { select: { id: true, name: true, unit: true } } } },
      leadPerson: { select: { id: true, displayName: true, firstName: true } },
      driverPerson: { select: { id: true, displayName: true, firstName: true } },
    },
  });
}

// ── Équipes

export const teamsRouter = Router();

teamsRouter.get(
  '/',
  requireAuth(...STAFF),
  asyncHandler(async (_req, res) => {
    const items = await prisma.team.findMany({
      where: { active: true },
      orderBy: { name: 'asc' },
      include: { members: { include: { person: { select: { id: true, displayName: true, firstName: true } } } } },
    });
    res.json({ items });
  }),
);

teamsRouter.post(
  '/',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const d = teamInput.parse(req.body);
    const team = await prisma.team.create({
      data: { name: d.name, color: d.color ?? null, members: { create: d.memberIds.map((personId) => ({ personId })) } },
    });
    res.status(201).json({ team });
  }),
);

teamsRouter.patch(
  '/:id',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const d = teamInput.partial().parse(req.body);
    const team = await prisma.team.update({
      where: { id: req.params.id },
      data: {
        name: d.name ?? undefined,
        color: d.color,
        ...(d.memberIds ? { members: { deleteMany: {}, create: d.memberIds.map((personId) => ({ personId })) } } : {}),
      },
    });
    res.json({ team });
  }),
);

// ── Véhicules (lecture — import Excel)

export const vehiclesRouter = Router();
attachPhotoRoutes(vehiclesRouter, (id, data) => prisma.vehicle.update({ where: { id }, data }));

vehiclesRouter.get(
  '/',
  requireAuth(...STAFF, SALES), salesView,
  asyncHandler(async (_req, res) => {
    const rows = await prisma.vehicle.findMany({
      orderBy: [{ status: 'asc' }, { brand: 'asc' }],
      include: {
        insurances: { take: 1 },
        _count: { select: { fines: true, payments: true } },
      },
    });
    res.json({ items: rows.map((v) => ({ ...v, costPerKm: vehicleCostPerKm(v) })) });
  }),
);

vehiclesRouter.post(
  '/',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const d = vehicleInput.parse(req.body);
    if (d.code && (await prisma.vehicle.findUnique({ where: { code: d.code } }))) {
      throw new HttpError(409, `Le code "${d.code}" est déjà utilisé par un autre véhicule.`);
    }
    const vehicle = await prisma.vehicle.create({
      data: { ...d, status: d.status ?? 'active', excludedFromPlanning: !!d.excludedFromPlanning, source: 'manual' },
    });
    res.status(201).json({ vehicle: await withCost(vehicle.id) });
  }),
);

vehiclesRouter.patch(
  '/:id',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const d = vehicleInput.partial().parse(req.body);
    const keys = [
      'code', 'brand', 'model', 'plate', 'type', 'seats', 'fuel', 'vin', 'km', 'firstRegistration', 'nextInspection',
      'circulationTax', 'biv', 'driver', 'equipment', 'depot', 'status', 'excludedFromPlanning', 'note',
      'fuelConsoL100', 'fuelPricePerL', 'costPerKmExtra', 'parkingMonthly', 'otherMonthly',
      'acquisitionMode', 'purchaseDate', 'purchasePriceHt', 'financedAmount', 'monthlyPayment', 'downPayment',
      'residualValue', 'financeMonths', 'financeEndOn', 'financeCompany', 'financeContract',
    ] as const;
    const data: Record<string, unknown> = {};
    for (const k of keys) {
      if (!(k in d)) continue;
      if (k === 'status') { if (d.status) data.status = d.status; continue; } // colonne non nullable
      if (k === 'excludedFromPlanning') { data.excludedFromPlanning = !!d.excludedFromPlanning; continue; } // colonne non nullable
      data[k] = d[k] ?? null;
    }
    await prisma.vehicle.update({ where: { id: req.params.id }, data });
    // assurance (1re ligne du véhicule) : assureur + prime mensuelle ou annuelle, saisies depuis la fiche
    const b = req.body ?? {};
    if (['insuranceProvider', 'insuranceMonthly', 'insuranceAnnual'].some((k) => k in b)) {
      const ins = z.object({
        insuranceProvider: z.string().trim().max(120).nullish(),
        insuranceMonthly: z.coerce.number().min(0).max(100000).nullish(),
        insuranceAnnual: z.coerce.number().min(0).max(1000000).nullish(),
      }).parse(Object.fromEntries(Object.entries(b).map(([k, x]) => [k, x === '' ? null : x])));
      const cur = await prisma.insurance.findFirst({ where: { vehicleId: req.params.id }, orderBy: { createdAt: 'asc' } });
      const row = { provider: ins.insuranceProvider || null, monthlyAmount: ins.insuranceMonthly ?? null, annualAmount: ins.insuranceAnnual ?? null };
      if (cur) await prisma.insurance.update({ where: { id: cur.id }, data: row });
      else if (row.provider || row.monthlyAmount != null || row.annualAmount != null) await prisma.insurance.create({ data: { ...row, vehicleId: req.params.id } });
    }
    res.json({ vehicle: await withCost(req.params.id!) });
  }),
);

vehiclesRouter.get(
  '/fines',
  requireAuth(...STAFF),
  asyncHandler(async (req, res) => {
    const unpaidOnly = req.query.unpaid === '1';
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const vehicleId = typeof req.query.vehicleId === 'string' && req.query.vehicleId ? req.query.vehicleId : null;
    const and: Record<string, unknown>[] = [];
    if (unpaidOnly) and.push({ OR: [{ status: null }, { status: { not: 'Payé' } }] });
    if (vehicleId) and.push({ vehicleId });
    if (q) and.push({ OR: [{ reference: { contains: q, ...insensitive } }, { type: { contains: q, ...insensitive } }, { payTo: { contains: q, ...insensitive } }, { plateRaw: { contains: q, ...insensitive } }, { street: { contains: q, ...insensitive } }, { vehicle: { plate: { contains: q, ...insensitive } } }] });
    const items = await prisma.fine.findMany({
      where: { AND: and },
      orderBy: { date: 'desc' },
      take: 500,
      include: { vehicle: { select: { id: true, brand: true, model: true, plate: true, photoThumbUrl: true } } },
    });
    // qui conduisait ? d'après le planning : véhicule réservé ce jour-là, conducteur et équipe de l'intervention
    const dated = items.filter((f) => f.vehicleId && f.date);
    const planned = new Map<string, { drivers: string[]; team: string[] }>();
    if (dated.length) {
      const ts = dated.map((f) => f.date!.getTime());
      const events = await prisma.planningEvent.findMany({
        where: { startAt: { gte: new Date(Math.min(...ts) - 86_400_000), lte: new Date(Math.max(...ts) + 2 * 86_400_000) }, vehicles: { some: { vehicleId: { in: [...new Set(dated.map((f) => f.vehicleId!))] } } } },
        select: { startAt: true, vehicles: { select: { vehicleId: true, driver: { select: { displayName: true, firstName: true } } } }, assignments: { select: { person: { select: { displayName: true, firstName: true } } } } },
      });
      const day = (d: Date) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Brussels' }).format(d);
      const name = (p: { displayName: string | null; firstName: string }) => p.displayName || p.firstName;
      for (const f of dated) {
        const key = day(f.date!);
        const same = events.filter((e) => day(e.startAt) === key && e.vehicles.some((v) => v.vehicleId === f.vehicleId));
        planned.set(f.id, {
          drivers: [...new Set(same.flatMap((e) => e.vehicles.filter((v) => v.vehicleId === f.vehicleId && v.driver).map((v) => name(v.driver!))))],
          team: [...new Set(same.flatMap((e) => e.assignments.map((a) => name(a.person))))],
        });
      }
    }
    const people = await prisma.person.findMany({ where: { id: { in: items.map((f) => f.driverPersonId).filter((x): x is string => !!x) } }, select: { id: true, displayName: true, firstName: true } });
    res.json({
      items: items.map((f) => ({ ...f, hasPdf: !!f.pdfPath, driverName: people.find((p) => p.id === f.driverPersonId)?.displayName ?? people.find((p) => p.id === f.driverPersonId)?.firstName ?? null, planned: planned.get(f.id) ?? { drivers: [], team: [] } })),
    });
  }),
);

const fineInput = z.object({
  vehicleId: z.string().max(60).nullish(), plateRaw: z.string().trim().max(20).nullish(),
  date: z.coerce.date().nullish(), time: z.string().trim().regex(/^\d{1,2}:\d{2}$/).nullish(),
  reference: z.string().trim().max(120).nullish(), payTo: z.string().trim().max(160).nullish(), street: z.string().trim().max(200).nullish(), postalCode: z.string().trim().max(60).nullish(), // « 7100 » ou « 7100 La Louvière »
  type: z.string().trim().max(120).nullish(), amount: z.coerce.number().min(0).max(100000).nullish(),
  dueOn: z.coerce.date().nullish(),
  reminder1On: z.coerce.date().nullish(), reminder2On: z.coerce.date().nullish(),
  status: z.enum(['Payé']).nullish(), paidOn: z.coerce.date().nullish(), driverPersonId: z.string().max(60).nullish(), note: z.string().trim().max(2000).nullish(),
});
const plateKey = (s: string | null | undefined) => (s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
/** Plaque saisie → véhicule de la flotte (comparaison sans tirets ni espaces). */
async function vehicleByPlate(plate: string | null | undefined): Promise<string | null> {
  const key = plateKey(plate);
  if (!key) return null;
  const all = await prisma.vehicle.findMany({ where: { plate: { not: null } }, select: { id: true, plate: true } });
  return all.find((v) => plateKey(v.plate) === key)?.id ?? null;
}

/** Lit un PV déposé (PDF ou photo) et renvoie les champs reconnus, à relire dans le formulaire (rien n'est enregistré). */
vehiclesRouter.post(
  '/fines/extract',
  requireAuth(...OFFICE),
  docUpload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) throw new HttpError(422, 'Aucun fichier');
    const found = await extractFine(req.file.buffer, req.file.mimetype);
    res.json({ found, vehicleId: found?.plate ? await vehicleByPlate(found.plate) : null });
  }),
);

/** Nouveau PV / amende. Sans véhicule choisi, la plaque saisie le retrouve dans la flotte. */
vehiclesRouter.post(
  '/fines',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const d = fineInput.parse(req.body);
    const vehicleId = d.vehicleId || (await vehicleByPlate(d.plateRaw));
    if (!vehicleId && !d.plateRaw) throw new HttpError(422, 'Indiquez le véhicule ou sa plaque.');
    const fine = await prisma.fine.create({ data: { ...d, vehicleId: vehicleId ?? null, paidOn: d.status === 'Payé' ? (d.paidOn ?? new Date()) : null } });
    await syncFineDebt(fine.id);
    await prisma.auditLog.create({ data: { actorId: req.user!.id, action: 'fine.create', entity: 'Fine', entityId: fine.id, meta: { reference: d.reference ?? null, amount: d.amount ?? null } } });
    res.status(201).json({ fine });
  }),
);

vehiclesRouter.patch(
  '/fines/:fineId',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const cur = await prisma.fine.findUnique({ where: { id: req.params.fineId } });
    if (!cur) throw new HttpError(404, 'PV introuvable');
    const d = fineInput.partial().parse(req.body);
    const data: Record<string, unknown> = { ...d };
    if ('vehicleId' in d || 'plateRaw' in d) {
      const vehicleId = d.vehicleId || (await vehicleByPlate(d.plateRaw ?? cur.plateRaw));
      data.vehicleId = vehicleId ?? (d.vehicleId === null ? null : cur.vehicleId);
    }
    if ('status' in d) data.paidOn = d.status === 'Payé' ? (d.paidOn ?? cur.paidOn ?? new Date()) : null;
    const fine = await prisma.fine.update({ where: { id: cur.id }, data });
    await syncFineDebt(fine.id);
    res.json({ fine });
  }),
);

vehiclesRouter.delete(
  '/fines/:fineId',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const cur = await prisma.fine.findUnique({ where: { id: req.params.fineId } });
    if (!cur) throw new HttpError(404, 'PV introuvable');
    await dropFineDebt(cur.id);
    await prisma.fine.delete({ where: { id: cur.id } });
    await prisma.auditLog.create({ data: { actorId: req.user!.id, action: 'fine.delete', entity: 'Fine', entityId: cur.id, meta: { reference: cur.reference, amount: cur.amount } } });
    res.json({ ok: true });
  }),
);

/** Joint le scan / la photo du PV (PDF ou image). */
vehiclesRouter.post(
  '/fines/:fineId/file',
  requireAuth(...OFFICE),
  docUpload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) throw new HttpError(422, 'Aucun fichier');
    const okType = req.file.mimetype === 'application/pdf' || /^image\/(jpe?g|png|webp|heic)$/.test(req.file.mimetype);
    if (!okType) throw new HttpError(422, 'Format accepté : PDF ou image.');
    const cur = await prisma.fine.findUnique({ where: { id: req.params.fineId } });
    if (!cur) throw new HttpError(404, 'PV introuvable');
    const rel = storeFile(req.file.buffer, req.file.originalname || 'pv.pdf', 'vehicle-docs');
    res.status(201).json({ fine: await prisma.fine.update({ where: { id: cur.id }, data: { pdfPath: rel } }) });
  }),
);

vehiclesRouter.get(
  '/fines/:fineId/file',
  requireAuth(...STAFF),
  asyncHandler(async (req, res) => {
    const cur = await prisma.fine.findUnique({ where: { id: req.params.fineId } });
    if (!cur?.pdfPath) throw new HttpError(404, 'Aucune pièce jointe');
    const file = resolveUpload(cur.pdfPath);
    if (!existsSync(file)) throw new HttpError(404, 'Fichier introuvable sur le serveur');
    const ext = path.extname(file).toLowerCase();
    res.setHeader('Content-Type', ext === '.pdf' ? 'application/pdf' : ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg');
    res.setHeader('Content-Disposition', `inline; filename="pv-${(cur.reference ?? cur.id).replace(/[^\w.-]/g, '_')}${ext}"`);
    createReadStream(file).pipe(res);
  }),
);

async function withCost(id: string) {
  const v = await prisma.vehicle.findUnique({ where: { id }, include: { insurances: true } });
  if (!v) throw new HttpError(404, 'Véhicule introuvable');
  return { ...v, costPerKm: vehicleCostPerKm(v), costBreakdown: await vehicleCostBreakdown(id) };
}

vehiclesRouter.get(
  '/:id',
  requireAuth(...STAFF),
  asyncHandler(async (req, res) => {
    const v = await prisma.vehicle.findUnique({
      where: { id: req.params.id },
      include: {
        insurances: true,
        fines: { orderBy: { date: 'desc' }, take: 50 },
        payments: { orderBy: { dueOn: 'asc' } },
        docs: { orderBy: [{ expiresOn: 'asc' }, { createdAt: 'desc' }] },
        repairs: { include: { ledgerEntry: true }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }] },
        // factures/dépenses liées (réparations facturées par un garage, pièces…) — la preuve
        // (PDF) et l'extraction automatique vivent déjà côté Achats, pas dupliquées ici.
        ledgerEntries: {
          where: { direction: { in: ['purchase', 'credit_note'] } },
          orderBy: { date: 'desc' },
          select: { id: true, date: true, docNumber: true, supplierName: true, ht: true, ttc: true, pdfPath: true, categoryRaw: true },
        },
      },
    });
    if (!v) throw new HttpError(404, 'Véhicule introuvable');
    res.json({ vehicle: { ...v, ledgerEntries: [...new Map([...v.ledgerEntries, ...v.repairs.flatMap(r => r.ledgerEntry ? [r.ledgerEntry] : [])].map(e => [e.id, e])).values()], costPerKm: vehicleCostPerKm(v), costBreakdown: await vehicleCostBreakdown(v.id) } });
  }),
);

/* ---------------------------------------------------- échéancier de financement */

/** Remplace tout l'échéancier du véhicule (lignes du tableau d'amortissement de la banque / du leasing). */
vehiclesRouter.put(
  '/:id/payments',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const { rows } = z.object({
      rows: z.array(z.object({
        dueOn: z.coerce.date(),
        amount: z.coerce.number().nonnegative(),
        principal: z.coerce.number().nonnegative().nullish(),
        interest: z.coerce.number().nonnegative().nullish(),
        balance: z.coerce.number().nonnegative().nullish(),
      })).max(600),
    }).parse(req.body);
    const v = await prisma.vehicle.findUnique({ where: { id: req.params.id }, select: { id: true } });
    if (!v) throw new HttpError(404, 'Véhicule introuvable');
    await prisma.$transaction([
      prisma.vehiclePayment.deleteMany({ where: { vehicleId: v.id } }),
      prisma.vehiclePayment.createMany({ data: rows.map((r) => ({ vehicleId: v.id, dueOn: r.dueOn, amount: r.amount, principal: r.principal ?? null, interest: r.interest ?? null, balance: r.balance ?? null })) }),
    ]);
    await prisma.auditLog.create({ data: { actorId: req.user!.id, action: 'vehicle.payments.replace', entity: 'vehicle', entityId: v.id, meta: { count: rows.length } } }).catch(() => undefined);
    res.json({ ok: true, count: rows.length });
  }),
);

/* ---------------------------------------------------- documents véhicule */

vehiclesRouter.post(
  '/:id/docs',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const data = vehicleDocInput.parse({ ...req.body, vehicleId: req.params.id });
    const doc = await prisma.vehicleDoc.create({ data });
    res.status(201).json({ doc });
  }),
);

vehiclesRouter.delete(
  '/:id/docs/:docId',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    await prisma.vehicleDoc.delete({ where: { id: req.params.docId } });
    res.status(204).end();
  }),
);

/** Joint le scan/photo du document (PDF ou image). */
vehiclesRouter.post(
  '/:id/docs/:docId/file',
  requireAuth(...OFFICE),
  docUpload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) throw new HttpError(422, 'Aucun fichier');
    const okType = req.file.mimetype === 'application/pdf' || /^image\/(jpe?g|png|webp|heic)$/.test(req.file.mimetype);
    if (!okType) throw new HttpError(422, 'Format accepté : PDF ou image.');
    const doc = await prisma.vehicleDoc.findFirst({ where: { id: req.params.docId, vehicleId: req.params.id } });
    if (!doc) throw new HttpError(404, 'Document introuvable');
    const rel = storeFile(req.file.buffer, req.file.originalname || 'document.pdf', 'vehicle-docs');
    const updated = await prisma.vehicleDoc.update({ where: { id: doc.id }, data: { fileUrl: rel } });
    res.status(201).json({ doc: updated });
  }),
);

vehiclesRouter.get(
  '/:id/docs/:docId/file',
  requireAuth(...STAFF),
  asyncHandler(async (req, res) => {
    const doc = await prisma.vehicleDoc.findFirst({ where: { id: req.params.docId, vehicleId: req.params.id } });
    if (!doc?.fileUrl) throw new HttpError(404, 'Aucune pièce jointe');
    const file = resolveUpload(doc.fileUrl);
    if (!existsSync(file)) throw new HttpError(404, 'Fichier introuvable sur le serveur');
    const ext = path.extname(file).toLowerCase();
    const type = ext === '.pdf' ? 'application/pdf'
      : ext === '.png' ? 'image/png'
      : ext === '.webp' ? 'image/webp'
      : 'image/jpeg';
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Disposition', `inline; filename="${(doc.label ?? doc.type).replace(/[^\w.-]/g, '_')}${ext}"`);
    createReadStream(file).pipe(res);
  }),
);

/* ---------------------------------------------------- réparations véhicule (garage, hors coûts fixes) */

async function validateRepairInvoice(ledgerEntryId: string | null | undefined, vehicleId: string) {
  if (!ledgerEntryId) return;
  const entry = await prisma.ledgerEntry.findUnique({ where: { id: ledgerEntryId } });
  if (!entry || entry.direction !== 'purchase') throw new HttpError(400, 'Sélectionnez une facture d’achat valide.');
  if (entry.vehicleId && entry.vehicleId !== vehicleId) throw new HttpError(400, 'Cette facture est affectée à un autre véhicule.');
}

vehiclesRouter.post(
  '/:id/repairs',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const data = vehicleRepairInput.parse({ ...req.body, vehicleId: req.params.id });
    await validateRepairInvoice(data.ledgerEntryId, req.params.id!);
    const repair = await prisma.vehicleRepair.create({ data });
    res.status(201).json({ repair });
  }),
);

vehiclesRouter.patch(
  '/:id/repairs/:repairId',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const data = vehicleRepairInput.omit({ vehicleId: true }).partial().parse(req.body);
    await validateRepairInvoice(data.ledgerEntryId, req.params.id!);
    const repair = await prisma.vehicleRepair.update({
      where: { id: req.params.repairId, vehicleId: req.params.id },
      data,
    });
    res.json({ repair });
  }),
);

vehiclesRouter.delete(
  '/:id/repairs/:repairId',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    await prisma.vehicleRepair.delete({ where: { id: req.params.repairId } });
    res.status(204).end();
  }),
);

// ── Matériel (outillage réservable pour une affectation)

export const equipmentRouter = Router();

equipmentRouter.get(
  '/',
  requireAuth(...STAFF, SALES), salesView,
  asyncHandler(async (_req, res) => {
    const items = await prisma.equipment.findMany({ orderBy: { name: 'asc' } });
    res.json({ items });
  }),
);

equipmentRouter.post(
  '/',
  requireAuth(...STAFF),
  asyncHandler(async (req, res) => {
    const name = String(req.body?.name ?? '').trim();
    if (!name) throw new HttpError(400, 'Nom requis');
    const reference = req.body?.reference?.trim() || null;
    // dédoublonne par nom (le même outil Bricoloc peut être re-sélectionné)
    const existing = await prisma.equipment.findFirst({ where: { name: { equals: name } } });
    const item = existing
      ? (reference && !existing.reference
          ? await prisma.equipment.update({ where: { id: existing.id }, data: { reference } })
          : existing)
      : await prisma.equipment.create({ data: { name, reference } });
    res.status(existing ? 200 : 201).json({ item });
  }),
);

// ── Consommables (catalogue + quantités par affectation)

export const consumablesRouter = Router();

consumablesRouter.get(
  '/',
  requireAuth(...STAFF, SALES), salesView,
  asyncHandler(async (_req, res) => {
    const items = await prisma.consumable.findMany({ orderBy: { name: 'asc' } });
    res.json({ items });
  }),
);

consumablesRouter.post(
  '/',
  requireAuth(...STAFF),
  asyncHandler(async (req, res) => {
    const d = consumableInput.parse(req.body);
    const existing = await prisma.consumable.findFirst({ where: { name: { equals: d.name } } });
    const item = existing ?? await prisma.consumable.create({ data: { name: d.name, unit: d.unit, note: d.note ?? null } });
    res.status(existing ? 200 : 201).json({ item });
  }),
);

// ── Absences (congés, formations…) — bloquent l'affectation de la personne sur la période

export const absencesRouter = Router();

/**
 * Créneaux où la personne est prévue (équipe, chef d'équipe ou conducteur) pendant une absence.
 * Seulement à partir d'aujourd'hui : on ne réécrit pas les journées passées (pointages, décomptes).
 */
async function planningClashes(personId: string, startsOn: Date, endsOn: Date, part: string = 'full') {
  const from = startsOn.toISOString().slice(0, 10);
  const to = endsOn.toISOString().slice(0, 10);
  const today = brusselsDay(new Date());
  const lo = from > today ? from : today;
  if (lo > to) return [];
  const evs = await prisma.planningEvent.findMany({
    where: {
      startAt: { gte: new Date(new Date(`${lo}T00:00:00Z`).getTime() - 86400000), lt: new Date(new Date(`${to}T00:00:00Z`).getTime() + 2 * 86400000) },
      OR: [{ assignments: { some: { personId } } }, { leadPersonId: personId }, { driverPersonId: personId }, { vehicles: { some: { driverPersonId: personId } } }],
    },
    select: { id: true, startAt: true, endAt: true, title: true, worksite: { select: { ref: true, title: true } } },
    orderBy: { startAt: 'asc' },
  });
  // demi-journée : on ne retire la personne que des créneaux entièrement dans la moitié où elle est absente ;
  // une journée complète (07h30–17h) reste à elle — elle y travaille l'autre moitié, le bureau ajuste s'il le faut
  const mins = (d: Date) => { const [h, m] = new Intl.DateTimeFormat('fr-BE', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Brussels' }).format(d).split(':').map(Number); return h! * 60 + m!; };
  const inHalf = (e: { startAt: Date; endAt: Date }) => part === 'am' ? mins(e.endAt) <= ABSENCE_NOON_MINUTES + 60 : part === 'pm' ? mins(e.startAt) >= ABSENCE_NOON_MINUTES : true;
  return evs
    .filter((e) => { const d = brusselsDay(e.startAt); return d >= lo && d <= to && inHalf(e); })
    .map((e) => ({ eventId: e.id, day: brusselsDay(e.startAt), startAt: e.startAt, ref: e.worksite.ref, title: e.title || e.worksite.title }));
}

/** Met la personne en congé pour de vrai : elle quitte les créneaux de ces jours-là (équipe, chef, conducteur), Google Agenda suit. */
async function releaseFromPlanning(personId: string, startsOn: Date, endsOn: Date, part: string = 'full') {
  const clashes = await planningClashes(personId, startsOn, endsOn, part);
  for (const c of clashes) {
    await prisma.$transaction([
      prisma.eventAssignment.deleteMany({ where: { eventId: c.eventId, personId } }),
      prisma.eventVehicle.updateMany({ where: { eventId: c.eventId, driverPersonId: personId }, data: { driverPersonId: null } }),
      prisma.planningEvent.updateMany({ where: { id: c.eventId, leadPersonId: personId }, data: { leadPersonId: null } }),
      prisma.planningEvent.updateMany({ where: { id: c.eventId, driverPersonId: personId }, data: { driverPersonId: null } }),
    ]);
    await syncToGoogle(c.eventId).catch(() => {});
  }
  return clashes;
}

/** Aperçu avant d'enregistrer : où la personne est prévue pendant l'absence (et sera retirée). */
absencesRouter.get(
  '/clashes',
  requireAuth(...STAFF, SALES), salesView,
  asyncHandler(async (req, res) => {
    const q = z.object({ personId: z.string().min(1), startsOn: z.coerce.date(), endsOn: z.coerce.date(), part: z.enum(ABSENCE_PARTS).default('full') }).parse(req.query);
    res.json({ items: q.endsOn < q.startsOn ? [] : await planningClashes(q.personId, q.startsOn, q.part === 'full' ? q.endsOn : q.startsOn, q.part) });
  }),
);

/** Envoie (ou met à jour) l'absence dans Google Agenda : journée entière, grise, « Congé Prénom ». Sans effet si la synchro est coupée. */
async function syncAbsenceToGoogle(id: string): Promise<boolean> {
  if (!gcalEnabled()) return false;
  const a = await prisma.absence.findUnique({ where: { id }, include: { person: { select: { firstName: true, displayName: true } } } });
  if (!a) return false;
  const gid = await upsertEvent(a.googleEventId, composeGcalAbsence(a));
  if (gid && gid !== a.googleEventId) await prisma.absence.update({ where: { id }, data: { googleEventId: gid } });
  return !!gid;
}

/** Rattrapage : envoie dans Google les absences pas encore synchronisées, du mois passé à l'avenir. */
absencesRouter.post(
  '/gcal-backfill',
  requireAuth(...OFFICE),
  asyncHandler(async (_req, res) => {
    if (!gcalEnabled()) throw new HttpError(422, 'Synchro Google Agenda non configurée');
    const since = new Date(); since.setMonth(since.getMonth() - 1);
    const missing = await prisma.absence.findMany({ where: { googleEventId: null, endsOn: { gte: since } }, select: { id: true } });
    let synced = 0;
    for (const a of missing) if (await syncAbsenceToGoogle(a.id).catch(() => false)) synced++;
    res.json({ total: missing.length, synced });
  }),
);

absencesRouter.get(
  '/',
  requireAuth(...STAFF, SALES), salesView,
  asyncHandler(async (req, res) => {
    const { from, to } = req.query as Record<string, string>;
    const where: Record<string, unknown> = {};
    if (from || to) {
      where.AND = [
        from ? { endsOn: { gte: new Date(from) } } : {},
        to ? { startsOn: { lte: new Date(to) } } : {},
      ];
    }
    const items = await prisma.absence.findMany({
      where,
      orderBy: { startsOn: 'asc' },
      include: { person: { select: { id: true, displayName: true, firstName: true } } },
    });
    res.json({ items });
  }),
);

absencesRouter.post(
  '/',
  requireAuth(...STAFF),
  asyncHandler(async (req, res) => {
    const d = absenceInput.parse(req.body);
    if (d.endsOn < d.startsOn) { res.status(400).json({ error: 'La date de fin est avant la date de début.' }); return; }
    const absence = await prisma.absence.create({
      // demi-journée → un seul jour
      data: { personId: d.personId, kind: d.kind, startsOn: d.startsOn, endsOn: d.part === 'full' ? d.endsOn : d.startsOn, part: d.part, note: d.note ?? null },
    });
    const released = await releaseFromPlanning(absence.personId, absence.startsOn, absence.endsOn, absence.part);
    await syncAbsenceToGoogle(absence.id).catch(() => {});
    res.status(201).json({ absence, released });
  }),
);

absencesRouter.patch(
  '/:id',
  requireAuth(...STAFF),
  asyncHandler(async (req, res) => {
    const d = absenceInput.partial().parse(req.body);
    if (d.startsOn && d.endsOn && d.endsOn < d.startsOn) { res.status(400).json({ error: 'La date de fin est avant la date de début.' }); return; }
    const absence = await prisma.absence.update({
      where: { id: req.params.id },
      data: {
        personId: d.personId ?? undefined,
        kind: d.kind ?? undefined,
        startsOn: d.startsOn ?? undefined,
        endsOn: d.part && d.part !== 'full' ? (d.startsOn ?? undefined) : (d.endsOn ?? undefined),
        part: d.part ?? undefined,
        note: d.note,
      },
    });
    // demi-journée sur un congé de plusieurs jours : ramené au premier jour
    if (absence.part !== 'full' && absence.endsOn.getTime() !== absence.startsOn.getTime()) await prisma.absence.update({ where: { id: absence.id }, data: { endsOn: absence.startsOn } });
    const released = await releaseFromPlanning(absence.personId, absence.startsOn, absence.part === 'full' ? absence.endsOn : absence.startsOn, absence.part);
    await syncAbsenceToGoogle(absence.id).catch(() => {});
    res.json({ absence, released });
  }),
);

absencesRouter.delete(
  '/:id',
  requireAuth(...STAFF),
  asyncHandler(async (req, res) => {
    const gone = await prisma.absence.delete({ where: { id: req.params.id } });
    if (gone.googleEventId) await deleteEvent(gone.googleEventId);
    res.status(204).end();
  }),
);

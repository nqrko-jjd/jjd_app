import { refreshWorksiteStatus } from '../lib/worksite-status.js';
import { Router } from 'express';
import type { Prisma } from '@prisma/client';
import multer from 'multer';
import { timeEntryInput, timerStartInput, timerStopInput, round2, distanceMeters, DEFAULT_GEO_RADIUS, parseAmount, parseLooseDate } from '@jjd/shared';
import { prisma } from '../db.js';
import { asyncHandler, HttpError } from '../lib/http.js';
import { requireAuth, STAFF, OFFICE, SALES } from '../lib/auth.js';
import { monthlyStatement, teamMonthlyStatement, workerStatementView, workerPayConfig, dayAmountByEntry } from '../lib/statement.js';
import { plannedProposals, dayDate, brusselsDay, type Proposal } from '../lib/planned-time.js';
import { toCsv, readTableBuffer, pick } from '../lib/table-io.js';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

export const timesheetRouter = Router();

/** Qui suis-je côté "personne" (compte ouvrier lié à une fiche). */
function myPersonId(req: { user?: { personId: string | null } }): string {
  const id = req.user?.personId;
  if (!id) throw new HttpError(403, 'Ton compte n’est pas encore lié à une fiche personne. Demande au bureau.');
  return id;
}

/** Le compteur en cours de l'ouvrier connecté (null si pas de fiche liée). */
timesheetRouter.get(
  '/timer',
  requireAuth(...STAFF, SALES),
  asyncHandler(async (req, res) => {
    if (!req.user?.personId) {
      res.json({ running: null, linked: false });
      return;
    }
    const running = await prisma.timeEntry.findFirst({
      where: { personId: req.user.personId, status: 'running' },
      include: { worksite: { select: { ref: true, title: true } } },
    });
    res.json({ running, linked: true });
  }),
);

timesheetRouter.post(
  '/timer/start',
  requireAuth(...STAFF, SALES),
  asyncHandler(async (req, res) => {
    // la commerciale pointe sa journée sans chantier (bureau, prospection, rendez-vous) ; un chantier reste possible
    const d = (req.user!.role === 'sales' ? timerStartInput.partial({ worksiteId: true }) : timerStartInput).parse(req.body);
    const personId = myPersonId(req);
    // The existing primary key enforces idempotency, including concurrent
    // retries, without adding unique constraints to populated legacy rows.
    const requestEntryId = d.operationId ? `timer:${personId}:${d.operationId}` : undefined;
    if (d.operationId) {
      const previous = await prisma.timeEntry.findUnique({ where: { id: requestEntryId } });
      if (previous) { res.json({ entry: previous, geoFlag: previous.geoFlag, geoDistance: previous.geoDistance }); return; }
    }
    const existing = await prisma.timeEntry.findFirst({ where: { personId, status: 'running' } });
    if (existing) throw new HttpError(409, 'Un compteur tourne déjà');
    const person = await prisma.person.findUnique({ where: { id: personId } });
    const worksite = d.worksiteId ? await prisma.worksite.findUnique({ where: { id: d.worksiteId }, select: { id: true, lat: true, lng: true } }) : null;

    // géolocalisation (mode souple : jamais bloquant, juste signalé)
    let geoDistance: number | null = null;
    let geoFlag = false;
    let geoInit = false;
    const hasPos = typeof d.lat === 'number' && typeof d.lng === 'number';
    if (hasPos && worksite) {
      if (worksite.lat == null || worksite.lng == null) {
        // 1er pointage sur place -> devient le point de référence du chantier
        await prisma.worksite.update({ where: { id: worksite.id }, data: { lat: d.lat!, lng: d.lng!, geoSetAt: new Date() } });
        geoInit = true;
      } else {
        geoDistance = distanceMeters(worksite.lat, worksite.lng, d.lat!, d.lng!);
        const row = await prisma.setting.findUnique({ where: { key: 'geoRadius' } });
        const radius = Number((row?.value as { m?: number })?.m) || DEFAULT_GEO_RADIUS;
        geoFlag = geoDistance > radius;
      }
    }

    const entry = await prisma.timeEntry.create({
      data: {
        id: requestEntryId,
        personId,
        startRequestId: d.operationId,
        worksiteId: d.worksiteId || null,
        startedAt: d.startedAt ?? new Date(),
        date: d.startedAt ?? new Date(),
        task: d.task ?? null,
        rateUsed: person?.hourlyRate ?? null,
        startLat: hasPos ? d.lat : null,
        startLng: hasPos ? d.lng : null,
        geoDistance,
        geoFlag,
        status: 'running',
        source: 'timer',
      },
    });
    if (entry.worksiteId) await refreshWorksiteStatus(entry.worksiteId, 'timesheet'); // premier pointage : le chantier passe « En cours »
    res.status(201).json({ entry, geoFlag, geoDistance, geoInit });
  }),
);

timesheetRouter.post(
  '/timer/stop',
  requireAuth(...STAFF, SALES),
  asyncHandler(async (req, res) => {
    const d = timerStopInput.parse(req.body);
    const personId = myPersonId(req);
    if (d.operationId) {
      const previous = await prisma.timeEntry.findFirst({ where: { personId, stopRequestId: d.operationId } });
      if (previous) { res.json({ entry: previous }); return; }
    }
    const running = await prisma.timeEntry.findFirst({ where: { personId, status: 'running' } });
    if (!running) throw new HttpError(404, 'Aucun compteur en cours');
    const end = d.endedAt ?? new Date();
    const started = running.startedAt ?? end;
    if (d.startedAt && d.startedAt.getTime() !== started.getTime()) throw new HttpError(409, 'Ce pointage ne correspond pas au compteur en cours. Contacte le bureau.');
    if (end < started) throw new HttpError(400, 'La fin du pointage précède son début.');
    const hours = round2(Math.max(0, (end.getTime() - started.getTime()) / 3_600_000));
    const rate = running.rateUsed ?? 0;
    const entry = await prisma.timeEntry.update({
      where: { id: running.id },
      data: {
        endedAt: end,
        stopRequestId: d.operationId,
        hours,
        amount: rate ? round2(hours * rate) : null,
        note: d.note ?? running.note,
        status: 'submitted',
      },
    });
    if (hours >= 1 && hours <= 14) await supersedePlanning(entry.personId, started);
    res.json({ entry });
  }),
);

/** Mes pointages (ouvrier) — sur une période. */
timesheetRouter.get(
  '/mine',
  requireAuth(...STAFF, SALES),
  asyncHandler(async (req, res) => {
    if (!req.user?.personId) {
      res.json({ items: [], linked: false });
      return;
    }
    const { from, to } = req.query as Record<string, string>;
    const items = await prisma.timeEntry.findMany({
      where: {
        personId: req.user.personId,
        date: { ...(from ? { gte: new Date(from) } : {}), ...(to ? { lte: new Date(to) } : {}) },
      },
      orderBy: { date: 'desc' },
      include: { worksite: { select: { ref: true, title: true } } },
      take: 200,
    });
    // ouvrier / chef d'équipe : ni taux horaire ni montant « heures × taux » — le montant d'un jour presté est son tarif en main par jour
    if (req.user.role === 'worker' || req.user.role === 'foreman' || req.user.role === 'sales') {
      const { dayAmount } = await workerPayConfig(req.user.personId);
      const perEntry = dayAmountByEntry(items, dayAmount);
      res.json({ items: items.map(({ rateUsed: _rate, ...e }) => ({ ...e, amount: perEntry.get(e.id) ?? null })) });
      return;
    }
    res.json({ items });
  }),
);

/** Saisie / correction manuelle (bureau, chef). */
timesheetRouter.post(
  '/entries',
  requireAuth(...STAFF, SALES),
  asyncHandler(async (req, res) => {
    const d = timeEntryInput.parse(req.body);
    if (!['admin', 'office', 'foreman'].includes(req.user!.role)) {
      if (!req.user!.personId || d.personId !== req.user!.personId) throw new HttpError(403, 'Vous ne pouvez saisir que vos propres heures.');
      delete (d as { amount?: unknown }).amount; // le montant se calcule (heures × taux), jamais saisi par l'ouvrier
    }
    const person = await prisma.person.findUnique({ where: { id: d.personId } });
    const rate = person?.hourlyRate ?? null;
    // bureau / chef de chantier : peut valider d'emblée ce qu'il saisit (sinon « à valider », même file qu'un pointage terrain)
    const approveNow = req.body?.approve === true && ['admin', 'office', 'foreman'].includes(req.user!.role);
    if (approveNow && req.user!.role === 'foreman') {
      const ws = d.worksiteId ? await prisma.worksite.findUnique({ where: { id: d.worksiteId }, select: { managerId: true } }) : null;
      if (!ws || ws.managerId !== req.user!.personId) throw new HttpError(403, 'Vous ne pouvez valider que les heures de vos propres chantiers');
    }
    const entry = await prisma.timeEntry.create({
      data: {
        personId: d.personId,
        worksiteId: d.worksiteId ?? null,
        date: d.date,
        hours: d.hours ?? null,
        amount: d.amount ?? (d.hours && rate ? round2(d.hours * rate) : null),
        rateUsed: rate,
        task: d.task ?? null,
        note: d.note ?? null,
        // « à valider » par défaut, même saisi par le bureau (même file qu'un pointage terrain) ;
        // validé d'emblée seulement sur demande explicite (case « valider directement »)
        status: approveNow ? 'approved' : 'submitted',
        approvedById: approveNow ? req.user!.id : null,
        source: 'manual',
      },
    });
    await refreshWorksiteStatus(entry.worksiteId, 'timesheet');
    res.status(201).json({ entry });
  }),
);

const TIMESHEET_STATUS_LABEL: Record<string, string> = {
  running: 'En cours', submitted: 'À valider', approved: 'Validé', rejected: 'Refusé',
};

const TIMESHEET_CSV_COLUMNS = [
  { key: 'id', label: 'id' },
  { key: 'date', label: 'Date' },
  { key: 'ouvrier', label: 'Ouvrier' },
  { key: 'chantier', label: 'Chantier' },
  { key: 'heures', label: 'Heures' },
  { key: 'montant', label: 'Montant' },
  { key: 'tache', label: 'Tâche' },
  { key: 'statut', label: 'Statut' },
  { key: 'note', label: 'Note' },
];

/** Export en CSV (éditable dans Excel) de tous les pointages sur une période. */
timesheetRouter.get(
  '/entries/export.csv',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const { from, to, personId, worksiteId } = req.query as Record<string, string>;
    const where: Record<string, unknown> = {};
    if (personId) where.personId = personId;
    if (worksiteId) where.worksiteId = worksiteId;
    if (from || to) where.date = { ...(from ? { gte: new Date(from) } : {}), ...(to ? { lte: new Date(to) } : {}) };
    const items = await prisma.timeEntry.findMany({
      where,
      orderBy: { date: 'desc' },
      take: 5000,
      include: {
        person: { select: { displayName: true, firstName: true, lastName: true } },
        worksite: { select: { ref: true } },
      },
    });
    const rows = items.map((e) => ({
      id: e.id,
      date: e.date,
      ouvrier: e.person.displayName || `${e.person.firstName} ${e.person.lastName ?? ''}`.trim(),
      chantier: e.worksite?.ref ?? e.worksiteRef ?? '',
      heures: e.hours,
      montant: e.amount,
      tache: e.task ?? '',
      statut: TIMESHEET_STATUS_LABEL[e.status] ?? e.status,
      note: e.note ?? '',
    }));
    const csv = toCsv(TIMESHEET_CSV_COLUMNS, rows);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="horaires-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(Buffer.from(csv, 'utf8'));
  }),
);

/**
 * Réimporte un fichier (précédemment exporté puis corrigé dans Excel, ou nouveau).
 * Une ligne avec un `id` connu met à jour le pointage ; sans `id` (ou inconnu), un
 * nouveau pointage est créé. Comme la saisie manuelle, tout repasse par la file de
 * validation (jamais auto-approuvé) — la colonne « Statut » est informative, ignorée
 * à l'import. Une ligne absente du fichier n'est jamais supprimée.
 */
timesheetRouter.post(
  '/entries/import',
  requireAuth(...OFFICE),
  upload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) throw new HttpError(422, 'Aucun fichier');
    const rows = readTableBuffer(req.file.buffer, req.file.originalname);
    if (rows.length > 5000) throw new HttpError(422, 'Trop de lignes (5000 max)');

    let created = 0;
    let updated = 0;
    const warnings: { row: number; message: string }[] = [];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      const rowNum = i + 2;
      const id = pick(row, 'id');
      const date = parseLooseDate(pick(row, 'date'));
      if (!date) { warnings.push({ row: rowNum, message: 'Date manquante ou invalide — ligne ignorée' }); continue; }

      const ouvrierName = pick(row, 'ouvrier', 'nom');
      let personId: string | undefined;
      if (ouvrierName) {
        const p = await prisma.person.findFirst({
          where: { OR: [{ displayName: { equals: ouvrierName } }, { firstName: { equals: ouvrierName } }] },
        });
        if (p) personId = p.id;
      }
      if (!personId && !id) {
        const message = ouvrierName ? `Ouvrier « ${ouvrierName} » introuvable — ligne ignorée` : 'Ouvrier manquant et aucun id — ligne ignorée';
        warnings.push({ row: rowNum, message });
        continue;
      }

      const worksiteRef = pick(row, 'chantier', 'worksiteref');
      let worksiteId: string | null | undefined;
      if (worksiteRef) {
        const w = await prisma.worksite.findFirst({ where: { ref: worksiteRef } });
        if (w) worksiteId = w.id;
        else warnings.push({ row: rowNum, message: `Chantier « ${worksiteRef} » introuvable — non modifié` });
      }

      const hours = parseAmount(pick(row, 'heures'));
      const data: Record<string, unknown> = {
        date,
        ...(personId ? { personId } : {}),
        ...(worksiteId !== undefined ? { worksiteId } : {}),
        worksiteRef: worksiteRef || null,
        hours,
        amount: parseAmount(pick(row, 'montant')),
        task: pick(row, 'tache', 'tâche') || null,
        note: pick(row, 'note') || null,
        status: 'submitted',
        approvedById: null,
      };

      if (id) {
        const existing = await prisma.timeEntry.findUnique({ where: { id } });
        if (existing) {
          await prisma.timeEntry.update({ where: { id }, data });
          updated++;
          continue;
        }
        warnings.push({ row: rowNum, message: `id « ${id} » introuvable — ligne créée comme nouveau pointage` });
      }
      if (!personId) { warnings.push({ row: rowNum, message: 'Ouvrier introuvable — ligne ignorée' }); continue; }
      await prisma.timeEntry.create({ data: { ...data, personId, source: 'manual' } as Prisma.TimeEntryUncheckedCreateInput });
      created++;
    }

    res.json({ created, updated, warnings });
  }),
);

/* ------------------------------------------------ pointage « d'après le planning » */

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** L'ouvrier a pointé une vraie journée dans l'appli (entre 1 h et 14 h) : un pointage « d'après le planning » déjà validé
 *  pour ce jour-là est écarté (le pointage de l'appli fait foi), sinon la journée serait payée deux fois.
 *  Un compteur raté (0 h) ou oublié (plusieurs jours) ne remplace rien : le bureau tranche. */
async function supersedePlanning(personId: string, at: Date) {
  const day = brusselsDay(at);
  await prisma.timeEntry.updateMany({
    where: { personId, source: 'planning', status: { not: 'rejected' }, date: dayDate(day) },
    data: { status: 'rejected', note: `Remplacé par le pointage dans l’appli du ${day.split('-').reverse().join('/')}` },
  });
}
const planningScope = (req: import('express').Request) => (req.user!.role === 'foreman' ? (req.user!.personId ?? '__none__') : undefined);

/** Propositions de pointage tirées du planning pour un jour ou une période (à valider en fin de journée). */
timesheetRouter.get(
  '/planned',
  requireAuth('admin', 'office', 'foreman'),
  asyncHandler(async (req, res) => {
    const { date, from, to, worksiteId } = req.query as Record<string, string>;
    const f = from ?? date;
    const t = to ?? date ?? from;
    if (!f || !t || !DAY_RE.test(f) || !DAY_RE.test(t)) throw new HttpError(422, 'Date attendue au format AAAA-MM-JJ');
    const items = await plannedProposals(f, t, { managerId: planningScope(req), worksiteId: worksiteId || undefined });
    const open = items.filter((i) => i.state === 'open');
    const perDay: Record<string, number> = {};
    for (const i of open) perDay[i.date] = (perDay[i.date] ?? 0) + 1;
    res.json({ items, summary: { open: open.length, covered: items.length - open.length, hours: round2(open.reduce((s, i) => s + i.hours, 0)) }, perDay });
  }),
);

/** Crée le vrai pointage correspondant à une proposition (validé) ou « n'a pas travaillé » (refusé : la proposition ne revient pas). */
async function entryFromProposal(p: Proposal, mode: 'approve' | 'dismiss', userId: string, hours?: number, note?: string) {
  const person = await prisma.person.findUnique({ where: { id: p.personId }, select: { hourlyRate: true } });
  const rate = person?.hourlyRate ?? null;
  const h = mode === 'approve' ? hours ?? p.hours : null;
  const entry = await prisma.timeEntry.create({
    data: {
      personId: p.personId, worksiteId: p.worksiteId, date: dayDate(p.date),
      hours: h, rateUsed: rate, amount: h != null && rate ? round2(h * rate) : null,
      task: `Planning · ${p.worksiteTitle}`,
      note: note ?? (mode === 'dismiss' ? 'N’a pas travaillé (proposition du planning écartée)' : `Validé d’après le planning (${p.slots.map((s) => `${s.start}–${s.end}`).join(', ')})`),
      status: mode === 'approve' ? 'approved' : 'rejected', approvedById: userId, source: 'planning', planningEventId: p.eventIds[0] ?? null,
    },
  });
  if (mode === 'approve') await refreshWorksiteStatus(p.worksiteId, 'timesheet');
  return entry;
}

interface PlannedItem { personId: string; worksiteId: string; date: string; hours?: number; note?: string }

async function applyPlanned(req: import('express').Request, items: PlannedItem[], mode: 'approve' | 'dismiss') {
  if (!Array.isArray(items) || items.length === 0) throw new HttpError(422, 'Aucune ligne à traiter');
  if (items.length > 500) throw new HttpError(422, 'Trop de lignes à la fois (500 max)');
  const byDate = new Map<string, PlannedItem[]>();
  for (const it of items) {
    if (!it?.personId || !it?.worksiteId || !DAY_RE.test(it.date ?? '')) throw new HttpError(422, 'Ligne invalide');
    if (it.hours != null && !(it.hours > 0 && it.hours <= 16)) throw new HttpError(422, 'Heures invalides (entre 0 et 16)');
    byDate.set(it.date, [...(byDate.get(it.date) ?? []), it]);
  }
  let created = 0;
  let skipped = 0;
  for (const [day, list] of byDate) {
    // on repart des propositions actuelles : une ligne déjà traitée ou plus d'actualité est ignorée (jamais de doublon)
    const open = new Map((await plannedProposals(day, day, { managerId: planningScope(req) })).filter((p) => p.state === 'open').map((p) => [p.key, p]));
    for (const it of list) {
      const p = open.get(`${it.personId}|${it.worksiteId}|${day}`);
      if (!p) { skipped++; continue; }
      open.delete(p.key);
      await entryFromProposal(p, mode, req.user!.id, it.hours, it.note?.trim() || undefined);
      created++;
    }
  }
  return { created, skipped };
}

timesheetRouter.post(
  '/planned/validate',
  requireAuth('admin', 'office', 'foreman'),
  asyncHandler(async (req, res) => {
    res.json(await applyPlanned(req, req.body?.items, 'approve'));
  }),
);

timesheetRouter.post(
  '/planned/dismiss',
  requireAuth('admin', 'office', 'foreman'),
  asyncHandler(async (req, res) => {
    res.json(await applyPlanned(req, req.body?.items, 'dismiss'));
  }),
);

/** Valide toute la journée d'un coup (toutes les propositions ouvertes, aux heures prévues). */
timesheetRouter.post(
  '/planned/validate-day',
  requireAuth('admin', 'office', 'foreman'),
  asyncHandler(async (req, res) => {
    const date = String(req.body?.date ?? '');
    if (!DAY_RE.test(date)) throw new HttpError(422, 'Date attendue au format AAAA-MM-JJ');
    const open = (await plannedProposals(date, date, { managerId: planningScope(req) })).filter((p) => p.state === 'open');
    for (const p of open) await entryFromProposal(p, 'approve', req.user!.id);
    res.json({ created: open.length, skipped: 0, hours: round2(open.reduce((s, p) => s + p.hours, 0)) });
  }),
);

/** File de validation (chef / bureau). */
timesheetRouter.get(
  '/pending',
  requireAuth('admin', 'office', 'foreman'),
  asyncHandler(async (req, res) => {
    const where: Record<string, unknown> = { status: 'submitted' };
    // le chef de chantier ne valide que les pointages de ses propres chantiers
    if (req.user!.role === 'foreman') {
      if (!req.user!.personId) return res.json({ items: [] });
      where.worksite = { managerId: req.user!.personId };
    }
    const items = await prisma.timeEntry.findMany({
      where,
      orderBy: { date: 'asc' },
      include: {
        person: { select: { displayName: true, firstName: true, photoThumbUrl: true } },
        worksite: { select: { ref: true, title: true } },
      },
      // Pas de vraie pagination sur cette page — un plafond bas coupait silencieusement les
      // pointages les plus récents dès que le retard de validation dépassait la limite
      // (les plus anciens, triés en premier, remplissaient tout le quota). Large marge de
      // sécurité plutôt qu'une vraie borne métier.
      take: 3000,
    });
    res.json({ items });
  }),
);

/**
 * Activité récente (chef / bureau) : TOUS les pointages des N derniers jours, quel que soit leur état —
 * compteurs en cours, à valider, validés, refusés —, avec heures de début/fin et lieu. La file « à valider »
 * ne montre que les pointages terminés et non validés, donc ni ceux qui pointent en ce moment ni ceux déjà validés.
 */
timesheetRouter.get(
  '/activity',
  requireAuth('admin', 'office', 'foreman'),
  asyncHandler(async (req, res) => {
    const days = Math.min(60, Math.max(1, Number(req.query.days) || 14));
    const since = new Date(Date.now() - days * 86_400_000);
    const where: Record<string, unknown> = { OR: [{ status: 'running' }, { date: { gte: since } }, { startedAt: { gte: since } }] };
    if (req.user!.role === 'foreman') {
      if (!req.user!.personId) return res.json({ items: [] });
      where.worksite = { managerId: req.user!.personId };
    }
    const items = await prisma.timeEntry.findMany({
      where,
      orderBy: [{ startedAt: 'desc' }, { date: 'desc' }],
      include: {
        person: { select: { displayName: true, firstName: true, photoThumbUrl: true } },
        worksite: { select: { ref: true, title: true } },
      },
      take: 1500,
    });
    res.json({ items });
  }),
);

/** Un chef de chantier ne peut agir que sur les pointages de ses propres chantiers. */
async function assertForemanOwnsEntry(req: import('express').Request, entryId: string) {
  if (req.user!.role !== 'foreman') return;
  const entry = await prisma.timeEntry.findUnique({ where: { id: entryId }, select: { worksite: { select: { managerId: true } } } });
  if (!entry || entry.worksite?.managerId !== req.user!.personId) throw new HttpError(403, 'Ce pointage ne concerne pas vos chantiers');
}

timesheetRouter.post(
  '/entries/:id/approve',
  requireAuth('admin', 'office', 'foreman'),
  asyncHandler(async (req, res) => {
    await assertForemanOwnsEntry(req, req.params.id!);
    const entry = await prisma.timeEntry.update({
      where: { id: req.params.id },
      data: { status: 'approved', approvedById: req.user!.id },
    });
    res.json({ entry });
  }),
);

timesheetRouter.post(
  '/entries/:id/reject',
  requireAuth('admin', 'office', 'foreman'),
  asyncHandler(async (req, res) => {
    await assertForemanOwnsEntry(req, req.params.id!);
    const entry = await prisma.timeEntry.update({
      where: { id: req.params.id },
      data: { status: 'rejected', approvedById: req.user!.id, note: req.body.note ?? undefined },
    });
    res.json({ entry });
  }),
);

/**
 * Valide en masse les pointages soumis (sauf ceux signalés « hors zone »).
 * `before`/`after` (optionnels) bornent par date — utile après un ré-import CSV qui repasse
 * tout en "à valider" (comportement voulu, cf. /entries/import) quand seule une partie
 * (ex. le mois en cours) doit rester en attente.
 */
timesheetRouter.post(
  '/entries/approve-all',
  requireAuth('admin', 'office', 'foreman'),
  asyncHandler(async (req, res) => {
    const includeFlagged = req.body?.includeFlagged === true;
    const { before, after } = req.body ?? {};
    const where: Record<string, unknown> = { status: 'submitted', ...(includeFlagged ? {} : { geoFlag: false }) };
    if (before || after) {
      where.date = { ...(after ? { gte: new Date(after) } : {}), ...(before ? { lt: new Date(before) } : {}) };
    }
    if (req.user!.role === 'foreman') {
      if (!req.user!.personId) return res.json({ approved: 0 });
      where.worksite = { managerId: req.user!.personId };
    }
    const r = await prisma.timeEntry.updateMany({ where, data: { status: 'approved', approvedById: req.user!.id } });
    res.json({ approved: r.count });
  }),
);

timesheetRouter.patch(
  '/entries/:id',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const d = timeEntryInput.partial().parse(req.body);
    // heures corrigées sans montant précisé : le montant suit (heures × taux de la ligne, à défaut celui de la fiche)
    let amount = d.amount ?? undefined;
    if (amount === undefined && d.hours) {
      const cur = await prisma.timeEntry.findUnique({ where: { id: req.params.id }, select: { rateUsed: true, person: { select: { hourlyRate: true } } } });
      const rate = cur?.rateUsed ?? cur?.person.hourlyRate ?? null;
      if (rate) amount = round2(d.hours * rate);
    }
    const entry = await prisma.timeEntry.update({
      where: { id: req.params.id },
      data: {
        date: d.date ?? undefined,
        hours: d.hours ?? undefined,
        amount,
        task: d.task,
        note: d.note,
        worksiteId: d.worksiteId,
      },
    });
    res.json({ entry });
  }),
);

timesheetRouter.delete(
  '/entries/:id',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    await prisma.timeEntry.delete({ where: { id: req.params.id } });
    res.status(204).end();
  }),
);

// ── Décomptes mensuels

export const statementsRouter = Router();

statementsRouter.get(
  '/:personId',
  requireAuth(...STAFF, SALES),
  asyncHandler(async (req, res) => {
    const now = new Date();
    const year = Number(req.query.year ?? now.getFullYear());
    const month = Number(req.query.month ?? now.getMonth() + 1);
    const stmt = await monthlyStatement(req.params.personId!, year, month);
    // un ouvrier ne voit que sa propre paie, et sous la forme « jours × tarif en main » (voir workerStatementView)
    const role = req.user?.role;
    if (role === 'worker' || role === 'foreman' || role === 'sales') {
      const own = !!req.user?.personId && req.user.personId === req.params.personId;
      if (own) { res.json(await workerStatementView(stmt)); return; }
      if (role !== 'foreman') throw new HttpError(403, 'Accès refusé.'); // ouvrier ou commercial(e) : seulement son propre décompte
    }
    res.json(stmt);
  }),
);

statementsRouter.get(
  '/',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const now = new Date();
    const year = Number(req.query.year ?? now.getFullYear());
    const month = Number(req.query.month ?? now.getMonth() + 1);
    res.json(await teamMonthlyStatement(year, month));
  }),
);

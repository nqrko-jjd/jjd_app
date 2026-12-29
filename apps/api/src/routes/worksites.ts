import { Router } from 'express';
import { salesView } from '../lib/sales-view.js';
import { currentContact, contactSnapshot } from '../lib/linked-contact.js';
import multer from 'multer';
import {
  worksiteInput, WORKSITE_STATUSES, WORKSITE_STATUS_LABEL, WORKSITE_PRIORITIES, WORKSITE_PRIORITY_LABEL,
  ENTITIES, ENTITY_LABEL, parseLooseDate,
} from '@jjd/shared';
import { prisma, nextWorksiteRef } from '../db.js';
import { insensitive } from '../lib/search.js';
import { asyncHandler, HttpError } from '../lib/http.js';
import { requireAuth, STAFF, OFFICE, SALES } from '../lib/auth.js';
import { worksiteMargin, worksiteInvoicedHtBatch, withQuotedFromDocuments, worksiteMarketBatch } from '../lib/worksite-margin.js';
import { geocode } from '../lib/geocode.js';
import { autoGeocodeWorksite } from '../lib/worksite-geo.js';
import { syncChantierSafe } from '../lib/bricoloc.js';
import { syncCrmFromWorksite } from '../lib/crm-sync.js';
import { toCsv, readTableBuffer, pick } from '../lib/table-io.js';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

function reverseLabel<K extends string>(labels: Record<K, string>, needle: string): K | undefined {
  const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').trim();
  const n = norm(needle);
  return (Object.keys(labels) as K[]).find((k) => norm(labels[k]) === n);
}

/** Recharge le chantier avec le client et pousse la synchro parc Bricoloc (non bloquant). */
async function pushBricoloc(id: string) {
  const ws = await prisma.worksite.findUnique({
    where: { id },
    select: {
      id: true,
      ref: true,
      title: true,
      address: true,
      postalCode: true,
      city: true,
      status: true,
      archived: true,
      client: { select: { name: true } },
    },
  });
  if (ws) syncChantierSafe(ws);
}

export const worksitesRouter = Router();
worksitesRouter.use(salesView); // commercial(e) : ni factures, ni marges, ni achats, ni heures

worksitesRouter.get(
  '/',
  requireAuth(...STAFF, SALES),
  asyncHandler(async (req, res) => {
    const { status, entity, q: qRaw, archived, kind, page: pageStr, pageSize: pageSizeStr, sort } = req.query as Record<string, string>;
    const q = qRaw?.toLowerCase();
    // "Clôturé" est un statut comme un autre pour la page Chantiers (onglet "Tous" =
    // archived=all, montre tout) ; archived reste par ailleurs le filtre "actif ?" utilisé
    // par le tableau de bord, le picker planning/stock, la messagerie et la synchro Bricoloc.
    const where: Record<string, unknown> = { kind: kind || 'project' };
    if (archived === '1') where.archived = true;
    else if (archived !== 'all') where.archived = false;
    // le chef de chantier ne voit que les chantiers dont il est responsable
    if (req.user!.role === 'foreman') {
      if (!req.user!.personId) return res.json({ items: [], page: 1, pageSize: 0, totalCount: 0, totalPages: 1 });
      where.managerId = req.user!.personId;
    }
    // le filtre statut du haut de la page Chantiers regroupe plusieurs statuts par onglet
    // (ex. "À planifier" = to_plan + scheduled) — accepte une liste séparée par des virgules
    if (status) where.status = status.includes(',') ? { in: status.split(',') } : status;
    if (entity) where.entity = entity;
    if (q) {
      where.OR = [
        { ref: { contains: q, ...insensitive } },
        { title: { contains: q, ...insensitive } },
        { city: { contains: q, ...insensitive } },
      ];
    }
    // pagination facultative (page absent = comportement historique « tout charger », utilisé par
    // le picker de planning et l'appli mobile) ; la page « Chantiers » du web l'active en passant page=.
    const paginated = pageStr !== undefined;
    const page = Math.max(1, Math.trunc(Number(pageStr)) || 1);
    const pageSize = paginated ? Math.min(5000, Math.max(20, Math.trunc(Number(pageSizeStr)) || 100)) : 5000;
    const include = {
      client: { select: { id: true, name: true } },
      acp: { select: { id: true, name: true, photoThumbUrl: true } },
      manager: { select: { id: true, displayName: true, firstName: true } },
    };
    // sort=ref : référence la plus récente (R-861 avant R-860…) en tête, comparée sur le NUMÉRO (R-1000 viendra bien après R-999)
    let byRef: string[] | null = null;
    if (sort === 'ref') {
      const refs = await prisma.worksite.findMany({ where, select: { id: true, ref: true } });
      const num = (r: string) => Number(/(\d+)\s*$/.exec(r)?.[1] ?? -1);
      refs.sort((a, b) => num(b.ref) - num(a.ref) || b.ref.localeCompare(a.ref));
      byRef = refs.slice(paginated ? (page - 1) * pageSize : 0, (paginated ? (page - 1) * pageSize : 0) + pageSize).map((r) => r.id);
    }
    const [rows, totalCount] = await Promise.all([
      byRef
        ? prisma.worksite.findMany({ where: { id: { in: byRef } }, include })
        : prisma.worksite.findMany({ where, orderBy: { updatedAt: 'desc' }, skip: paginated ? (page - 1) * pageSize : 0, take: pageSize, include }),
      prisma.worksite.count({ where }),
    ]);
    const items = byRef ? byRef.map((id) => rows.find((r) => r.id === id)!).filter(Boolean) : rows;
    const invoicedById = await worksiteInvoicedHtBatch(items.map((w) => w.id));
    const market = await worksiteMarketBatch(items.map((w) => w.id));
    res.json({
      // même règle que la fiche (lib/figures.ts) : chantier terminé → le devisé vaut le facturé (plus rien à facturer)
      items: items.map(({ acp, ...w }) => {
        const m = market.get(w.id);
        const invoicedHt = invoicedById.get(w.id) ?? 0;
        const quotedHt = m?.finished && invoicedHt > 0 ? invoicedHt : m?.quotedHt ?? w.quotedHt;
        return { ...w, quotedHt, building: acp, invoicedHt };
      }),
      page, pageSize, totalCount, totalPages: Math.max(1, Math.ceil(totalCount / pageSize)),
    });
  }),
);

/**
 * Compteurs par statut pour les onglets de la page Chantiers (« Tous » = tout, archivés compris,
 * comme archived=all sur la liste). Mêmes règles de visibilité que la liste : un chef de
 * chantier ne compte que ses chantiers.
 */
worksitesRouter.get(
  '/counts',
  requireAuth(...STAFF, SALES),
  asyncHandler(async (req, res) => {
    const kind = (req.query.kind as string) || 'project';
    const where: Record<string, unknown> = { kind };
    if (req.user!.role === 'foreman') {
      if (!req.user!.personId) return res.json({ total: 0, byStatus: {} });
      where.managerId = req.user!.personId;
    }
    const groups = await prisma.worksite.groupBy({ by: ['status'], where, _count: { _all: true } });
    const byStatus: Record<string, number> = {};
    let total = 0;
    for (const g of groups) {
      byStatus[g.status] = g._count._all;
      total += g._count._all;
    }
    // onglets qui masquent les chantiers archivés (comme la liste : archived=false par défaut) : le compteur doit montrer la même chose
    const activeGroups = await prisma.worksite.groupBy({ by: ['status'], where: { ...where, archived: false }, _count: { _all: true } });
    const byStatusActive: Record<string, number> = {};
    for (const g of activeGroups) byStatusActive[g.status] = g._count._all;
    res.json({ total, byStatus, byStatusActive });
  }),
);

/** Chantiers où la personne connectée a travaillé (pointage ou affectation planning). */
worksitesRouter.get(
  '/mine',
  requireAuth(...STAFF),
  asyncHandler(async (req, res) => {
    const personId = req.user!.personId;
    const { q: qRaw } = req.query as Record<string, string>;
    const q = qRaw?.toLowerCase();
    if (!personId) return res.json({ items: [] });
    const where: Record<string, unknown> = {
      OR: [
        { timeEntries: { some: { personId } } },
        { events: { some: { assignments: { some: { personId } } } } },
      ],
    };
    if (q) {
      where.AND = [{ OR: [{ ref: { contains: q, ...insensitive } }, { title: { contains: q, ...insensitive } }, { city: { contains: q, ...insensitive } }] }];
    }
    const items = await prisma.worksite.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      take: 200,
      include: {
        client: { select: { name: true } },
        acp: { select: { name: true, photoThumbUrl: true } },
      },
    });
    res.json({ items: items.map(({ acp, ...w }) => ({ ...w, building: acp })) });
  }),
);

/* --------------------------------------------------------- export/import Excel */

const WORKSITE_CSV_COLUMNS = [
  { key: 'id', label: 'id' },
  { key: 'ref', label: 'Réf' },
  { key: 'title', label: 'Chantier' },
  { key: 'status', label: 'Statut' },
  { key: 'priority', label: 'Priorité' },
  { key: 'entity', label: 'Entité' },
  { key: 'client', label: 'Client' },
  { key: 'building', label: 'Immeuble' },
  { key: 'manager', label: 'Chef de chantier' },
  { key: 'city', label: 'Ville' },
  { key: 'quotedHt', label: 'Devisé HT' },
  { key: 'startedOn', label: 'Début' },
  { key: 'endedOn', label: 'Fin' },
];

/** Export en CSV (éditable dans Excel) — respecte les mêmes filtres que la liste. */
worksitesRouter.get(
  '/export.csv',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const { status, entity, q: qRaw, archived, kind } = req.query as Record<string, string>;
    const q = qRaw?.toLowerCase();
    // mêmes règles que GET / : archived=1 -> clôturés seulement, archived=all -> pas de filtre
    // (onglet "Tous"), sinon actifs seulement — sinon l'export de l'onglet "Tous" perdait
    // silencieusement tous les chantiers clôturés.
    const where: Record<string, unknown> = { kind: kind || 'project' };
    if (archived === '1') where.archived = true;
    else if (archived !== 'all') where.archived = false;
    if (status) where.status = status.includes(',') ? { in: status.split(',') } : status;
    if (entity) where.entity = entity;
    if (q) where.OR = [{ ref: { contains: q, ...insensitive } }, { title: { contains: q, ...insensitive } }, { city: { contains: q, ...insensitive } }];
    const items = await prisma.worksite.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      take: 5000,
      include: {
        client: { select: { name: true } },
        acp: { select: { name: true } },
        manager: { select: { displayName: true, firstName: true } },
      },
    });
    const rows = items.map((w) => ({
      id: w.id,
      ref: w.ref,
      title: w.title,
      status: WORKSITE_STATUS_LABEL[w.status as keyof typeof WORKSITE_STATUS_LABEL] ?? w.status,
      priority: WORKSITE_PRIORITY_LABEL[w.priority as keyof typeof WORKSITE_PRIORITY_LABEL] ?? w.priority,
      entity: ENTITY_LABEL[w.entity as keyof typeof ENTITY_LABEL] ?? w.entity,
      client: w.client?.name ?? '',
      building: w.acp?.name ?? '',
      manager: w.manager?.displayName || w.manager?.firstName || '',
      city: w.city ?? '',
      quotedHt: w.quotedHt,
      startedOn: w.startedOn,
      endedOn: w.endedOn,
    }));
    const csv = toCsv(WORKSITE_CSV_COLUMNS, rows);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="chantiers-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(Buffer.from(csv, 'utf8'));
  }),
);

/**
 * Réimporte un fichier (précédemment exporté, corrigé en masse dans Excel — notamment pour
 * corriger des statuts en lot). Une ligne avec un `id` connu met à jour le chantier ; une
 * ligne sans `id` (ou inconnu) n'est PAS créée (contrairement aux achats/ventes) — un chantier
 * a un cycle de création propre (référence auto-générée, etc.), l'import sert ici uniquement
 * à corriger l'existant en masse. Une ligne absente du fichier n'est jamais supprimée.
 */
worksitesRouter.post(
  '/import',
  requireAuth(...OFFICE),
  upload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) throw new HttpError(422, 'Aucun fichier');
    const rows = readTableBuffer(req.file.buffer, req.file.originalname);
    if (rows.length > 5000) throw new HttpError(422, 'Trop de lignes (5000 max)');

    let updated = 0;
    let skipped = 0;
    const warnings: { row: number; message: string }[] = [];
    const buildingCache = new Map<string, string | null>();

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      const rowNum = i + 2; // 1 = en-tête
      const id = pick(row, 'id');
      if (!id) { warnings.push({ row: rowNum, message: 'id manquant — ligne ignorée (l’import ne crée pas de nouveaux chantiers)' }); skipped++; continue; }
      const existing = await prisma.worksite.findUnique({ where: { id } });
      if (!existing) { warnings.push({ row: rowNum, message: `id « ${id} » introuvable — ligne ignorée` }); skipped++; continue; }

      const data: Record<string, unknown> = {};

      const statusLabel = pick(row, 'statut', 'status');
      if (statusLabel) {
        const code = reverseLabel(WORKSITE_STATUS_LABEL, statusLabel);
        if (code) data.status = code;
        else warnings.push({ row: rowNum, message: `Statut « ${statusLabel} » inconnu — non modifié` });
      }
      const priorityLabel = pick(row, 'priorite', 'priorité', 'priority');
      if (priorityLabel) {
        const code = reverseLabel(WORKSITE_PRIORITY_LABEL, priorityLabel);
        if (code) data.priority = code;
        else warnings.push({ row: rowNum, message: `Priorité « ${priorityLabel} » inconnue — non modifiée` });
      }
      const entityLabel = pick(row, 'entite', 'entité', 'entity');
      if (entityLabel) {
        const code = reverseLabel(ENTITY_LABEL, entityLabel);
        if (code && (ENTITIES as readonly string[]).includes(code)) data.entity = code;
        else warnings.push({ row: rowNum, message: `Entité « ${entityLabel} » inconnue — non modifiée` });
      }
      const clientName = pick(row, 'client');
      if (clientName) {
        const c = await prisma.contact.findFirst({ where: { name: { equals: clientName }, type: { in: ['client', 'both'] } } });
        if (c) data.clientId = c.id;
        else warnings.push({ row: rowNum, message: `Client « ${clientName} » introuvable — non modifié` });
      }
      const buildingName = pick(row, 'immeuble', 'building');
      if (buildingName) {
        if (!buildingCache.has(buildingName)) {
          const wanted = buildingName.trim().toLowerCase();
          const found = (await prisma.contact.findMany({ where: { name: { contains: buildingName.trim(), ...insensitive } }, select: { id: true, kind: true, name: true } })).filter((c) => c.name.trim().toLowerCase() === wanted);
          buildingCache.set(buildingName, (found.find((c) => c.kind === 'acp' || c.kind === 'developer') ?? found[0])?.id ?? null);
        }
        const buildingId = buildingCache.get(buildingName);
        if (buildingId) data.acpId = buildingId;
        else warnings.push({ row: rowNum, message: `Immeuble « ${buildingName} » introuvable (nom à l'identique de la fiche contact) — non modifié` });
      }
      const managerName = pick(row, 'chef de chantier', 'chef', 'manager');
      if (managerName) {
        const people = await prisma.person.findMany({ where: { active: true }, select: { id: true, firstName: true, lastName: true, displayName: true } });
        const p = people.find((x) => (x.displayName || `${x.firstName} ${x.lastName ?? ''}`.trim()).toLowerCase() === managerName.toLowerCase());
        if (p) data.managerId = p.id;
        else warnings.push({ row: rowNum, message: `Chef de chantier « ${managerName} » introuvable — non modifié` });
      }
      const title = pick(row, 'chantier', 'title');
      if (title) data.title = title;
      const city = pick(row, 'ville', 'city');
      if (city) data.city = city;
      const quotedHt = pick(row, 'devise ht', 'devisé ht', 'quotedht');
      if (quotedHt) data.quotedHt = Number(quotedHt.replace(',', '.')) || null;
      const startedOn = pick(row, 'debut', 'début', 'startedon');
      if (startedOn) data.startedOn = parseLooseDate(startedOn);
      const endedOn = pick(row, 'fin', 'endedon');
      if (endedOn) data.endedOn = parseLooseDate(endedOn);

      if (Object.keys(data).length) {
        await prisma.worksite.update({ where: { id }, data });
        updated++;
      } else {
        skipped++;
      }
    }

    res.json({ created: 0, updated, skipped, warnings });
  }),
);

worksitesRouter.get(
  '/:id',
  requireAuth(...STAFF, SALES),
  asyncHandler(async (req, res) => {
    const ws = await prisma.worksite.findUnique({
      where: { id: req.params.id },
      include: {
        client: true,
        acp: { include: { syndic: true } },
        manager: true,
        billToContact: true,
        contacts: { orderBy: { position: 'asc' }, include: { contact: { select: { id: true, name: true, phone: true, email: true } } } },
        documents: { orderBy: { issuedOn: 'desc' } },
        events: { orderBy: { startAt: 'desc' }, take: 20, include: { assignments: { include: { person: true } }, vehicle: true } },
        reports: { orderBy: { date: 'desc' }, include: { photos: true, author: { select: { email: true } } } },
      },
    });
    if (!ws) throw new HttpError(404, 'Chantier introuvable');
    // Les ouvriers ont leur propre vue (tâches + fil de chantier, /:id/field) — pas les
    // devis/factures ni la rentabilité si jamais ils atterrissent quand même sur cette route.
    const isWorker = req.user!.role === 'worker';
    // la rentabilité (devisé, facturé, coût main-d'œuvre, marge) n'est pas pour les ouvriers ni pour les chefs d'équipe : bureau et admin seulement
    const margin = isWorker || req.user!.role === 'foreman' ? null : await worksiteMargin(ws.id);

    // Fil « dernière activité » de la vue d'ensemble — pas un vrai journal d'événements,
    // juste un condensé des signaux déjà en base (messages de statut du fil, tâches
    // cochées, rapports signés) trié par date, pour donner un aperçu récent sans avoir
    // à ouvrir chaque onglet.
    const [statusMessages, doneTasks, autoStatuses] = await Promise.all([
      prisma.message.findMany({
        where: { thread: { worksiteId: ws.id }, kind: 'status' },
        orderBy: { createdAt: 'desc' },
        take: 6,
        select: { id: true, body: true, authorName: true, createdAt: true },
      }),
      prisma.worksiteTask.findMany({
        where: { worksiteId: ws.id, status: 'done', doneAt: { not: null } },
        orderBy: { doneAt: 'desc' },
        take: 6,
        select: { id: true, title: true, doneByName: true, doneAt: true },
      }),
      prisma.auditLog.findMany({ where: { entity: 'worksite', entityId: ws.id, action: 'auto_status' }, orderBy: { at: 'desc' }, take: 6, select: { id: true, at: true, meta: true } }),
    ]);
    const activity = [
      ...statusMessages.map((m) => ({ id: `msg-${m.id}`, label: m.body ?? 'Mise à jour du chantier', by: m.authorName, at: m.createdAt })),
      ...autoStatuses.map((a) => ({ id: `auto-${a.id}`, label: String((a.meta as { label?: string } | null)?.label ?? 'Statut mis à jour automatiquement'), by: 'Automatique', at: a.at })),
      ...doneTasks.map((t) => ({ id: `task-${t.id}`, label: `Tâche terminée · ${t.title}`, by: t.doneByName, at: t.doneAt as Date })),
      ...ws.reports.filter((r) => r.signedAt).map((r) => ({ id: `report-${r.id}`, label: `Rapport signé${r.clientName ? ` par ${r.clientName}` : ''}`, by: r.authorName, at: r.signedAt as Date })),
    ].sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, 6);

    if (ws.lat == null && (ws.address || ws.city)) void autoGeocodeWorksite(ws.id); // anciens chantiers : point GPS posé en arrière-plan, visible au prochain affichage
    const { acp, ...wsRest } = (await withQuotedFromDocuments([ws]))[0]!;
    const shaped = { ...wsRest, contacts: ws.contacts.map(currentContact), building: acp };
    // devis et factures du chantier : bureau et admin seulement (ni ouvriers ni chefs d'équipe)
    const noDocs = isWorker || req.user!.role === 'foreman';
    res.json({ worksite: noDocs ? { ...shaped, documents: [] } : shaped, margin, activity: isWorker ? [] : activity });
  }),
);

/** Briefing terrain : adresse, à faire, équipe, matériel, contact sur place. */
worksitesRouter.get(
  '/:id/field',
  requireAuth(...STAFF),
  asyncHandler(async (req, res) => {
    const ws = await prisma.worksite.findUnique({
      where: { id: req.params.id },
      include: {
        client: { select: { name: true, phone: true } },
        contacts: { orderBy: { position: 'asc' }, include: { contact: { select: { id: true, name: true, phone: true, email: true } } } },
        acp: {
          select: {
            name: true, address: true, postalCode: true, city: true, digicode: true, accessNote: true,
            acpKeyContacts: { orderBy: { position: 'asc' }, include: { contact: { select: { name: true, phone: true, email: true } } } },
          },
        },
        manager: { select: { displayName: true, firstName: true, phone: true } },
      },
    });
    if (!ws) throw new HttpError(404, 'Chantier introuvable');

    const now = new Date();
    const d0 = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const d1 = new Date(d0); d1.setDate(d1.getDate() + 7);
    const ev = await prisma.planningEvent.findFirst({
      where: { worksiteId: ws.id, startAt: { gte: d0, lt: d1 } },
      orderBy: { startAt: 'asc' },
      include: {
        assignments: { include: { person: { select: { displayName: true, firstName: true, phone: true } } } },
        vehicles: { include: { vehicle: { select: { code: true, brand: true, model: true, plate: true } } } },
        team: { select: { name: true } },
        equipment: { include: { equipment: { select: { name: true, reference: true } } } },
        consumables: { include: { consumable: { select: { name: true, unit: true } } } },
      },
    });

    const addr = [ws.address ?? ws.acp?.address, [ws.postalCode ?? ws.acp?.postalCode, ws.city ?? ws.acp?.city].filter(Boolean).join(' ')]
      .filter(Boolean).join(', ');

    res.json({
      worksite: { id: ws.id, ref: ws.ref, title: ws.title, status: ws.status, description: ws.description, address: addr },
      building: ws.acp
        ? {
            name: ws.acp.name, digicode: ws.acp.digicode, accessNote: ws.acp.accessNote,
            contacts: ws.acp.acpKeyContacts.map(currentContact),
          }
        : null,
      contacts: ws.contacts.map(currentContact),
      client: ws.client,
      manager: ws.manager ? { name: ws.manager.displayName || ws.manager.firstName, phone: ws.manager.phone } : null,
      owner: ws.ownerName ? { name: ws.ownerName, phone: ws.ownerPhone, email: ws.ownerEmail } : null,
      tenant: ws.tenantName ? { name: ws.tenantName, phone: ws.tenantPhone, phone2: ws.tenantPhone2, email: ws.tenantEmail } : null,
      today: ev
        ? {
            date: ev.startAt, startAt: ev.startAt, endAt: ev.endAt, allDay: ev.allDay,
            toDo: ev.note, materials: ev.materialsNote,
            team: ev.team?.name ?? null,
            vehicle: ev.vehicles.length
              ? ev.vehicles.map((v) => [v.vehicle.model || v.vehicle.brand || v.vehicle.code, v.vehicle.plate].filter(Boolean).join(' · ')).join(', ')
              : null,
            people: ev.assignments.map((a) => ({ personId: a.personId, name: a.person.displayName || a.person.firstName, phone: a.person.phone })),
            equipment: ev.equipment.map((e) => ({ name: e.equipment.name, reference: e.equipment.reference })),
            consumables: ev.consumables.map((c) => ({ name: c.consumable.name, qty: c.qty, unit: c.consumable.unit })),
          }
        : null,
    });
  }),
);

/** Un chantier facturé à un contact ACP/immeuble sans son propre `acpId` reste invisible
 *  sur la fiche Immeuble (onglet Interventions) même s'il apparaît bien sur la fiche
 *  Contact (onglet Chantiers). Dérive `acpId` depuis le client facturé : si ce contact EST
 *  une ACP/promoteur, l'intervention se déroule chez lui-même ; sinon (particulier/société
 *  rattaché à une ACP), dérive depuis l'ACP à laquelle il est lié — sans jamais écraser un
 *  `acpId` déjà posé explicitement. */
async function deriveBuildingFromClient(clientId: string): Promise<string | null> {
  const contact = await prisma.contact.findUnique({ where: { id: clientId }, select: { kind: true, linkedAcpId: true } });
  if (!contact) return null;
  if (contact.kind === 'acp' || contact.kind === 'developer') return clientId;
  return contact.linkedAcpId ?? null;
}

worksitesRouter.post(
  '/',
  requireAuth(...OFFICE, SALES),
  asyncHandler(async (req, res) => {
    const data = worksiteInput.parse(req.body);
    if (data.contacts) data.contacts = await Promise.all(data.contacts.map(contactSnapshot));
    const ref = await nextWorksiteRef();
    const acpId = data.buildingId ?? (data.clientId ? await deriveBuildingFromClient(data.clientId) : null);
    const ws = await prisma.worksite.create({
      data: {
        ref,
        title: data.title,
        entity: data.entity,
        status: data.status,
        priority: data.priority,
        scope: data.scope ?? null,
        billingMode: data.billingMode ?? null,
        requestKind: data.requestKind ?? null,
        statusTags: data.statusTags,
        clientId: data.clientId ?? null,
        acpId,
        managerId: data.managerId ?? null,
        address: data.address ?? null,
        box: data.box ?? null,
        postalCode: data.postalCode ?? null,
        city: data.city ?? null,
        unitLabel: data.unitLabel ?? null,
        accessNotes: data.accessNotes ?? null,
        siteBrief: data.siteBrief ?? null,
        startedOn: data.startedOn ?? null,
        endedOn: data.endedOn ?? null,
        quotedHt: data.quotedHt ?? null,
        quoteRef: data.quoteRef ?? null,
        description: data.description ?? null,
        billToContactId: data.billToContactId ?? null,
        billToAttn: data.billToAttn ?? null,
        billToEmail: data.billToEmail ?? null,
        clientRef: data.clientRef ?? null,
        billingCadence: data.billingCadence ?? null,
        billingConditions: data.billingConditions ?? null,
        source: 'manual',
        archived: data.status === 'closed',
        contacts: data.contacts?.length ? { create: data.contacts.map((c, i) => ({ ...c, position: i })) } : undefined,
      },
    });
    await prisma.auditLog.create({
      data: { actorId: req.user!.id, action: 'create', entity: 'worksite', entityId: ws.id },
    });
    void pushBricoloc(ws.id);
    void autoGeocodeWorksite(ws.id, { force: true }); // point GPS déduit de l'adresse du formulaire
    res.status(201).json({ worksite: ws });
  }),
);

/** Nouveau dossier indépendant : seuls le lieu et les contacts sont repris. */
worksitesRouter.post(
  '/:id/duplicate',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const { title } = worksiteInput.pick({ title: true }).parse(req.body);
    const src = await prisma.worksite.findUnique({ where: { id: req.params.id }, include: { contacts: { orderBy: { position: 'asc' } } } });
    if (!src || src.kind !== 'project') throw new HttpError(404, 'Chantier introuvable');
    const ref = await nextWorksiteRef();
    const ws = await prisma.$transaction(async (tx) => {
      const copy = await tx.worksite.create({
        data: {
          ref, title, entity: src.entity, status: 'to_plan', priority: 'normal', source: 'manual',
          clientId: src.clientId, acpId: src.acpId, billToContactId: src.billToContactId,
          billTo: src.billTo, billToAttn: src.billToAttn, billToEmail: src.billToEmail,
          address: src.address, box: src.box, postalCode: src.postalCode, city: src.city,
          unitLabel: src.unitLabel, accessNotes: src.accessNotes, siteBrief: src.siteBrief,
          ownerName: src.ownerName, ownerPhone: src.ownerPhone, ownerEmail: src.ownerEmail,
          tenantName: src.tenantName, tenantPhone: src.tenantPhone, tenantPhone2: src.tenantPhone2, tenantEmail: src.tenantEmail,
          contacts: { create: src.contacts.map((contact) => ({
            contactId: contact.contactId, role: contact.role, name: contact.name,
            phone: contact.phone, email: contact.email, contactFor: contact.contactFor,
            unitLabel: contact.unitLabel, position: contact.position,
          })) },
        },
      });
      await tx.auditLog.create({ data: {
        actorId: req.user!.id, action: 'duplicate', entity: 'worksite', entityId: copy.id,
        meta: { sourceId: src.id, sourceRef: src.ref, newRef: copy.ref },
      } });
      return copy;
    });
    void pushBricoloc(ws.id);
    void autoGeocodeWorksite(ws.id, { force: true });
    res.status(201).json({ worksite: ws });
  }),
);

/** Point GPS de référence du chantier (pour le contrôle de pointage). */
worksitesRouter.patch(
  '/:id/geo',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const { lat, lng, clear } = req.body as { lat?: number; lng?: number; clear?: boolean };
    const data = clear
      ? { lat: null, lng: null, geoSetAt: null }
      : { lat: Number(lat), lng: Number(lng), geoSetAt: new Date() };
    if (!clear && (Number.isNaN(data.lat as number) || Number.isNaN(data.lng as number))) throw new HttpError(422, 'Coordonnées invalides');
    const ws = await prisma.worksite.update({ where: { id: req.params.id }, data });
    res.json({ lat: ws.lat, lng: ws.lng, geoSetAt: ws.geoSetAt });
  }),
);

/** Géocode l'adresse du chantier (OpenStreetMap / Nominatim) -> fixe le point GPS. */
worksitesRouter.post(
  '/:id/geocode',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const ws = await prisma.worksite.findUnique({
      where: { id: req.params.id },
      include: { acp: { select: { address: true, postalCode: true, city: true } } },
    });
    if (!ws) throw new HttpError(404, 'Chantier introuvable');
    const q = [
      req.body?.address || ws.address || ws.acp?.address,
      [ws.postalCode || ws.acp?.postalCode, ws.city || ws.acp?.city].filter(Boolean).join(' '),
      'Belgique',
    ].filter(Boolean).join(', ');
    if (!q || q === 'Belgique') throw new HttpError(422, 'Aucune adresse à géocoder');

    const hit = await geocode(q);
    if (!hit) throw new HttpError(404, `Adresse introuvable : ${q}`);

    const updated = await prisma.worksite.update({
      where: { id: ws.id },
      data: { lat: hit.lat, lng: hit.lng, geoSetAt: new Date() },
    });
    res.json({ lat: updated.lat, lng: updated.lng, matched: hit.label, query: q });
  }),
);

worksitesRouter.patch(
  '/:id',
  requireAuth(...OFFICE, SALES),
  asyncHandler(async (req, res) => {
    const { buildingId: buildingIdInput, contacts: contactsInput, ...data } = worksiteInput.partial().parse(req.body);
    const linkedContacts = contactsInput ? await Promise.all(contactsInput.map(contactSnapshot)) : contactsInput;
    let acpId: string | null | undefined = buildingIdInput;
    if (data.clientId && acpId === undefined) {
      const existing = await prisma.worksite.findUnique({ where: { id: req.params.id }, select: { acpId: true } });
      if (existing && !existing.acpId) acpId = (await deriveBuildingFromClient(data.clientId)) ?? undefined;
    }
    const ws = await prisma.worksite.update({
      where: { id: req.params.id },
      data: {
        ...data,
        acpId,
        statusTags: data.statusTags ?? undefined,
        // un chantier clôturé est archivé automatiquement (sinon il continue d'encombrer
        // les listes — chantiers, messagerie…) ; le désarchivage suit si on rouvre le dossier.
        ...(data.status ? { archived: data.status === 'closed' } : {}),
        ...(contactsInput !== undefined
          ? { contacts: { deleteMany: {}, create: (linkedContacts ?? []).map((c, i) => ({ ...c, position: i })) } }
          : {}),
      },
    });
    await prisma.auditLog.create({
      data: { actorId: req.user!.id, action: 'update', entity: 'worksite', entityId: ws.id, meta: data },
    });
    if (data.status) await syncCrmFromWorksite(ws.id); // pipeline : la carte du chantier suit son statut
    void pushBricoloc(ws.id);
    // l'adresse (ou l'immeuble) a changé : le point GPS est recalculé automatiquement
    if (data.address !== undefined || data.postalCode !== undefined || data.city !== undefined || buildingIdInput !== undefined) void autoGeocodeWorksite(ws.id, { force: true });
    res.json({ worksite: ws });
  }),
);

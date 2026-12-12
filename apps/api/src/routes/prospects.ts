/**
 * Prospects : sociétés à prospecter (syndics, architectes, promoteurs, entreprises…) et volet prospection des clients.
 * Un prospect est une fiche Contact (type « prospect ») + son CrmProfile ; il devient client tout seul quand une de
 * ses affaires est gagnée (voir convertProspect), sans ressaisie ni perte d'historique.
 */
import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { crmProfileInput, prospectCreateInput, crmContactActivityInput, normalizeName } from '@jjd/shared';
import { prisma } from '../db.js';
import { asyncHandler, HttpError } from '../lib/http.js';
import { requireAuth, OFFICE, SALES } from '../lib/auth.js';
import { insensitive } from '../lib/search.js';
import { mailingEligibility, guessEmailKind } from '../lib/prospect-eligibility.js';
import { findDuplicates, resetDuplicateIndex, emailKey } from '../lib/contact-duplicates.js';
import { convertProspect } from '../lib/crm-sync.js';
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import { readTableBuffer } from '../lib/table-io.js';
import { IMPORT_FIELDS, suggestMapping, cleanRow, analyzeRows, importRows, undoImport } from '../lib/prospect-import.js';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

export const prospectsRouter = Router();
const CAN = [...OFFICE, SALES] as const;

const profileSelect = {
  id: true, category: true, bce: true, region: true, website: true, language: true, buildingsManaged: true, potential: true, potentialValue: true,
  ownerId: true, origin: true, status: true, interests: true, emailKind: true, legalBasis: true, consentAt: true, consentSource: true, doNotContact: true,
  lastInteractionAt: true, nextActionOn: true, nextActionNote: true, notes: true, createdAt: true, updatedAt: true,
  owner: { select: { id: true, email: true, person: { select: { displayName: true, firstName: true } } } },
} satisfies Prisma.CrmProfileSelect;

async function authorName(userId: string) {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, person: { select: { displayName: true, firstName: true } } } });
  return u?.person?.displayName ?? u?.person?.firstName ?? u?.email ?? null;
}

/** Adresses en opposition parmi celles-ci. */
async function optedOut(emails: (string | null | undefined)[]): Promise<Set<string>> {
  const list = [...new Set(emails.map(emailKey).filter(Boolean))];
  if (!list.length) return new Set();
  const rows = await prisma.marketingOptOut.findMany({ where: { email: { in: list } }, select: { email: true } });
  return new Set(rows.map((r) => r.email));
}

/* ------------------------------------------------------------------ liste */

/** Filtres de la liste Prospects (aussi utilisés par les campagnes : segments et « tous les résultats filtrés »). */
export function prospectWhere(q: Record<string, string | undefined>, userId: string): Prisma.ContactWhereInput {
    const and: Prisma.ContactWhereInput[] = [
      // les prospects, et les clients qui ont un volet prospection (fidélisation, mailings)
      { OR: [{ type: 'prospect' }, { crmProfile: { isNot: null } }] },
    ];
    if (q.q?.trim()) {
      const t = q.q.trim();
      and.push({ OR: [{ name: { contains: t, ...insensitive } }, { email: { contains: t, ...insensitive } }, { city: { contains: t, ...insensitive } }, { vat: { contains: t.replace(/\s/g, ''), ...insensitive } }, { contactPersons: { some: { OR: [{ name: { contains: t, ...insensitive } }, { email: { contains: t, ...insensitive } }] } } }] });
    }
    const pf: Prisma.CrmProfileWhereInput = {};
    if (q.status) pf.status = { in: q.status.split(',') };
    if (q.category) pf.category = { in: q.category.split(',') };
    if (q.region) pf.region = { in: q.region.split(',') };
    if (q.language) pf.language = { in: q.language.split(',') };
    if (q.potential) pf.potential = { in: q.potential.split(',') };
    if (q.interest) pf.interests = { hasSome: q.interest.split(',') };
    if (q.owner === 'me') pf.ownerId = userId;
    else if (q.owner === 'none') pf.ownerId = null;
    else if (q.owner) pf.ownerId = q.owner;
    if (q.due === '1') { const end = new Date(); end.setHours(23, 59, 59, 999); pf.nextActionOn = { lte: end }; }
    if (Object.keys(pf).length) and.push({ crmProfile: pf });
    if (q.type === 'prospect') and.push({ type: 'prospect' });
    if (q.type === 'client') and.push({ type: { in: ['client', 'both'] } });

  return { AND: and };
}



prospectsRouter.get(
  '/',
  requireAuth(...CAN),
  asyncHandler(async (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    const page = Math.max(1, Number(q.page) || 1);
    const pageSize = Math.min(200, Math.max(10, Number(q.pageSize) || 50));
    const sort = q.sort ?? 'next';
    const orderBy: Prisma.ContactOrderByWithRelationInput[] =
      sort === 'name' ? [{ name: 'asc' }]
        : sort === 'recent' ? [{ createdAt: 'desc' }]
          : sort === 'last' ? [{ crmProfile: { lastInteractionAt: { sort: 'desc', nulls: 'last' } } }]
            : [{ crmProfile: { nextActionOn: { sort: 'asc', nulls: 'last' } } }, { name: 'asc' }];
    const where = prospectWhere(q, req.user!.id);
    const [items, totalCount] = await Promise.all([
      prisma.contact.findMany({
        where, orderBy, skip: (page - 1) * pageSize, take: pageSize,
        select: {
          id: true, name: true, type: true, kind: true, email: true, phone: true, vat: true, city: true, postalCode: true,
          crmProfile: { select: profileSelect },
          _count: { select: { contactPersons: true, opportunities: true, worksites: true } },
        },
      }),
      prisma.contact.count({ where }),
    ]);
    const opt = await optedOut(items.map((c) => c.email));
    // mailing : éligible si la société elle-même peut recevoir (ses interlocuteurs sont jugés un à un dans les campagnes)
    const rows = items.map((c) => ({ ...c, eligibility: mailingEligibility({ email: c.email, kind: c.kind, contactType: c.type, profile: c.crmProfile, optedOut: opt.has(emailKey(c.email)) }) }));
    if (q.eligible === '1' || q.eligible === '0') {
      // filtre sur la page seulement : la règle dépend de plusieurs champs (voir prospect-eligibility.ts)
      const want = q.eligible === '1';
      res.json({ items: rows.filter((r) => r.eligibility.ok === want), page, pageSize, totalCount, totalPages: Math.max(1, Math.ceil(totalCount / pageSize)) });
      return;
    }
    res.json({ items: rows, page, pageSize, totalCount, totalPages: Math.max(1, Math.ceil(totalCount / pageSize)) });
  }),
);

/** Commerciaux (pour attribuer un prospect). */
prospectsRouter.get(
  '/owners',
  requireAuth(...CAN),
  asyncHandler(async (_req, res) => {
    const users = await prisma.user.findMany({
      where: { role: { in: ['admin', 'office', 'sales'] }, active: true },
      select: { id: true, email: true, role: true, person: { select: { displayName: true, firstName: true } } },
      orderBy: { email: 'asc' },
    });
    res.json({ items: users.map((u) => ({ id: u.id, role: u.role, name: u.person?.displayName ?? u.person?.firstName ?? u.email })) });
  }),
);

/** Doublons possibles avant de créer (nom, TVA, e-mail, téléphone). */
prospectsRouter.get(
  '/duplicates',
  requireAuth(...CAN),
  asyncHandler(async (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    res.json({ items: await findDuplicates({ name: q.name, vat: q.vat, email: q.email, phone: q.phone }, q.exclude) });
  }),
);

/* ------------------------------------------------------------------ opposition (RGPD) */

prospectsRouter.get(
  '/opt-outs',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const t = String(req.query.q ?? '').trim().toLowerCase();
    const items = await prisma.marketingOptOut.findMany({ where: t ? { email: { contains: t } } : {}, orderBy: { createdAt: 'desc' }, take: 500 });
    res.json({ items });
  }),
);
prospectsRouter.post(
  '/opt-outs',
  requireAuth(...CAN),
  asyncHandler(async (req, res) => {
    const d = z.object({ email: z.string().trim().email(), reason: z.enum(['unsubscribe', 'request', 'complaint', 'bounce', 'manual']).default('manual'), note: z.string().max(500).nullish() }).parse(req.body);
    const email = emailKey(d.email);
    const row = await prisma.marketingOptOut.upsert({ where: { email }, create: { email, reason: d.reason, note: d.note ?? null, source: 'saisie' }, update: { reason: d.reason, note: d.note ?? null } });
    await prisma.auditLog.create({ data: { actorId: req.user!.id, action: 'marketing_opt_out', entity: 'marketingOptOut', entityId: row.id, meta: { email, reason: d.reason } } });
    res.status(201).json({ optOut: row });
  }),
);
prospectsRouter.delete(
  '/opt-outs/:id',
  requireAuth('admin'),
  asyncHandler(async (req, res) => {
    const row = await prisma.marketingOptOut.delete({ where: { id: req.params.id } });
    await prisma.auditLog.create({ data: { actorId: req.user!.id, action: 'marketing_opt_out_removed', entity: 'marketingOptOut', entityId: row.id, meta: { email: row.email } } });
    res.json({ ok: true });
  }),
);

/* ------------------------------------------------------------------ import Excel / CSV */

/** 1. Lecture du fichier : colonnes, lignes (5 000 max) et correspondance proposée. Rien n'est enregistré. */
prospectsRouter.post(
  '/import/preview',
  requireAuth(...CAN),
  upload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) throw new HttpError(422, 'Fichier manquant.');
    let rows: Record<string, string>[];
    try { rows = readTableBuffer(req.file.buffer, req.file.originalname); } catch { throw new HttpError(422, 'Fichier illisible : envoyez un .xlsx ou un .csv.'); }
    rows = rows.filter((r) => Object.values(r).some((v) => String(v ?? '').trim()));
    if (!rows.length) throw new HttpError(422, 'Le fichier ne contient aucune ligne.');
    if (rows.length > 5000) throw new HttpError(422, `Le fichier contient ${rows.length} lignes : 5 000 maximum par import.`);
    const headers = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    res.json({ fileName: req.file.originalname, headers, rows, mapping: suggestMapping(headers), fields: IMPORT_FIELDS.map((f) => ({ key: f.key, label: f.label })) });
  }),
);

const importBody = z.object({
  rows: z.array(z.record(z.string(), z.string().optional())).min(1).max(5000),
  defaults: z.object({ category: z.string().nullish(), origin: z.string().nullish(), language: z.string().nullish() }).default({}),
});

/** 2. Vérification : valeurs normalisées, erreurs et doublons (base + fichier). */
prospectsRouter.post(
  '/import/analyze',
  requireAuth(...CAN),
  asyncHandler(async (req, res) => {
    const d = importBody.parse(req.body);
    const clean = d.rows.map((r, i) => cleanRow(r, i + 2, d.defaults)); // ligne 1 = en-têtes
    res.json({ rows: await analyzeRows(clean) });
  }),
);

/** 3. Import confirmé, ligne par ligne selon le choix (créer, compléter une fiche existante, ignorer). Annulable. */
prospectsRouter.post(
  '/import/commit',
  requireAuth(...CAN),
  asyncHandler(async (req, res) => {
    const d = importBody.extend({
      decisions: z.array(z.object({ line: z.number().int(), action: z.enum(['create', 'skip', 'merge']), targetId: z.string().optional() })),
      ownerId: z.string().nullish(),
      legalBasis: z.enum(['legitimate_interest', 'consent', 'client', 'none']).nullish(),
    }).parse(req.body);
    const clean = d.rows.map((r, i) => cleanRow(r, i + 2, d.defaults));
    const batch = randomUUID();
    const result = await importRows(clean, d.decisions, { batch, ownerId: d.ownerId ?? req.user!.id, legalBasis: d.legalBasis ?? null });
    await prisma.auditLog.create({ data: { actorId: req.user!.id, action: 'prospects_imported', entity: 'contact', meta: { batch, ...result, errors: result.errors.slice(0, 20) } } });
    res.json({ batch, ...result });
  }),
);

/** Annuler un import (seulement les fiches encore intactes : sans échange, affaire ni chantier). */
prospectsRouter.delete(
  '/import/:batch',
  requireAuth(...CAN),
  asyncHandler(async (req, res) => {
    const r = await undoImport(req.params.batch!);
    await prisma.auditLog.create({ data: { actorId: req.user!.id, action: 'prospects_import_undone', entity: 'contact', meta: { batch: req.params.batch, ...r } } });
    res.json(r);
  }),
);

/* ------------------------------------------------------------------ fiche */

prospectsRouter.get(
  '/:id',
  requireAuth(...CAN),
  asyncHandler(async (req, res) => {
    const c = await prisma.contact.findUnique({
      where: { id: req.params.id },
      select: {
        id: true, name: true, type: true, kind: true, email: true, phone: true, vat: true, address: true, box: true, postalCode: true, city: true, note: true, source: true, createdAt: true,
        crmProfile: { select: profileSelect },
        contactPersons: { orderBy: { position: 'asc' }, select: { id: true, name: true, role: true, email: true, phone: true } },
        opportunities: { orderBy: { updatedAt: 'desc' }, select: { id: true, title: true, stage: true, estimatedValue: true, nextActionOn: true, nextActionNote: true, updatedAt: true, worksite: { select: { id: true, ref: true, status: true } } } },
        worksites: { orderBy: { createdAt: 'desc' }, take: 20, select: { id: true, ref: true, title: true, status: true, createdAt: true } },
        documents: { where: { kind: { in: ['quote', 'invoice'] } }, orderBy: { createdAt: 'desc' }, take: 20, select: { id: true, kind: true, number: true, status: true, totalHt: true, createdAt: true } },
      },
    });
    if (!c) throw new HttpError(404, 'Fiche introuvable');
    const oppIds = c.opportunities.map((o) => o.id);
    const activities = await prisma.crmActivity.findMany({
      where: { OR: [{ contactId: c.id }, ...(oppIds.length ? [{ opportunityId: { in: oppIds } }] : [])] },
      orderBy: { at: 'desc' }, take: 200,
      select: { id: true, kind: true, note: true, at: true, authorName: true, opportunityId: true, contactId: true },
    });
    const opt = await optedOut([c.email, ...c.contactPersons.map((p) => p.email)]);
    const elig = (email: string | null, person = false) => mailingEligibility({
      email, kind: c.kind, contactType: c.type, optedOut: opt.has(emailKey(email)),
      // le type d'adresse réglé sur la fiche vaut pour l'adresse de la société, pas pour celles des interlocuteurs
      profile: c.crmProfile && person ? { ...c.crmProfile, emailKind: null } : c.crmProfile,
    });
    res.json({
      contact: c,
      activities,
      eligibility: elig(c.email),
      persons: c.contactPersons.map((p) => ({ ...p, optedOut: opt.has(emailKey(p.email)), eligibility: elig(p.email, true) })),
      optedOut: opt.has(emailKey(c.email)),
      duplicates: await findDuplicates({ name: c.name, vat: c.vat, email: c.email, phone: c.phone }, c.id),
    });
  }),
);

prospectsRouter.post(
  '/',
  requireAuth(...CAN),
  asyncHandler(async (req, res) => {
    const d = prospectCreateInput.parse(req.body);
    if (req.query.force !== '1') {
      const dups = await findDuplicates({ name: d.name, vat: d.vat, email: d.email, phone: d.phone });
      if (dups.length) { res.status(409).json({ error: 'Cette société existe peut-être déjà.', duplicates: dups }); return; }
    }
    const { profile, persons, ...contact } = d;
    const created = await prisma.contact.create({
      data: {
        ...contact, email: contact.email || null, type: 'prospect', kind: contact.kind ?? 'company', normalizedName: normalizeName(contact.name), source: 'crm',
        crmProfile: { create: { ...profile, interests: profile.interests ?? [], status: profile.status ?? 'to_prospect', ownerId: profile.ownerId ?? req.user!.id, emailKind: profile.emailKind ?? guessEmailKind(contact.email) } },
        contactPersons: { create: persons.map((p, i) => ({ name: p.name, role: p.role ?? null, email: p.email || null, phone: p.phone ?? null, position: i })) },
      },
      select: { id: true },
    });
    resetDuplicateIndex();
    await prisma.auditLog.create({ data: { actorId: req.user!.id, action: 'prospect_created', entity: 'contact', entityId: created.id } });
    res.status(201).json({ id: created.id });
  }),
);

/** Volet prospection (créé au besoin, ex. pour un client existant). */
prospectsRouter.put(
  '/:id/profile',
  requireAuth(...CAN),
  asyncHandler(async (req, res) => {
    const d = crmProfileInput.parse(req.body);
    const c = await prisma.contact.findUnique({ where: { id: req.params.id }, select: { id: true, type: true, email: true } });
    if (!c) throw new HttpError(404, 'Fiche introuvable');
    const data = { ...d, ...(d.legalBasis === 'consent' && !d.consentAt ? { consentAt: new Date() } : {}) };
    const profile = await prisma.crmProfile.upsert({
      where: { contactId: c.id },
      create: { contactId: c.id, ...data, interests: d.interests ?? [], status: d.status ?? (c.type === 'prospect' ? 'to_prospect' : 'client'), emailKind: d.emailKind ?? guessEmailKind(c.email) },
      update: data,
      select: profileSelect,
    });
    if (d.doNotContact || d.status === 'do_not_contact') await prisma.auditLog.create({ data: { actorId: req.user!.id, action: 'prospect_do_not_contact', entity: 'contact', entityId: c.id } });
    res.json({ profile });
  }),
);

/** Échange noté sur la fiche : met à jour la dernière interaction, la prochaine action et, au premier contact, le statut. */
prospectsRouter.post(
  '/:id/activities',
  requireAuth(...CAN),
  asyncHandler(async (req, res) => {
    const d = crmContactActivityInput.parse(req.body);
    const c = await prisma.contact.findUnique({ where: { id: req.params.id }, select: { id: true, type: true, crmProfile: { select: { status: true, ownerId: true } } } });
    if (!c) throw new HttpError(404, 'Fiche introuvable');
    const at = d.at ?? new Date();
    const activity = await prisma.crmActivity.create({ data: { contactId: c.id, kind: d.kind, note: d.note || null, at, authorId: req.user!.id, authorName: await authorName(req.user!.id) } });
    const cur = c.crmProfile?.status;
    const status = d.status ?? (cur === 'to_prospect' && d.kind !== 'note' ? 'in_progress' : undefined);
    await prisma.crmProfile.upsert({
      where: { contactId: c.id },
      create: { contactId: c.id, status: status ?? (c.type === 'prospect' ? 'in_progress' : 'client'), lastInteractionAt: at, ownerId: req.user!.id, ...(d.nextActionOn !== undefined ? { nextActionOn: d.nextActionOn, nextActionNote: d.nextActionNote ?? null } : {}) },
      update: {
        lastInteractionAt: at, ...(status ? { status } : {}),
        ...(d.nextActionOn !== undefined ? { nextActionOn: d.nextActionOn, nextActionNote: d.nextActionNote ?? null } : {}),
        ...(c.crmProfile?.ownerId ? {} : { ownerId: req.user!.id }),
      },
    });
    res.status(201).json({ activity });
  }),
);

prospectsRouter.delete(
  '/:id/activities/:aid',
  requireAuth(...CAN),
  asyncHandler(async (req, res) => {
    const a = await prisma.crmActivity.findUnique({ where: { id: req.params.aid }, select: { contactId: true, authorId: true } });
    if (!a || a.contactId !== req.params.id) throw new HttpError(404, 'Échange introuvable');
    if (req.user!.role === 'sales' && a.authorId !== req.user!.id) throw new HttpError(403, 'Seul son auteur ou le bureau peut supprimer cet échange.');
    await prisma.crmActivity.delete({ where: { id: req.params.aid } });
    res.json({ ok: true });
  }),
);

/** Ouvrir une affaire pour ce prospect (pipeline). */
prospectsRouter.post(
  '/:id/opportunity',
  requireAuth(...CAN),
  asyncHandler(async (req, res) => {
    const d = z.object({ title: z.string().trim().min(2).max(200), estimatedValue: z.number().nonnegative().nullish(), stage: z.enum(['to_prospect', 'first_contact', 'awaiting_reply', 'interested', 'meeting_planned']).default('first_contact') }).parse(req.body);
    const c = await prisma.contact.findUnique({ where: { id: req.params.id }, select: { id: true, crmProfile: { select: { category: true, origin: true, ownerId: true, nextActionOn: true, nextActionNote: true } } } });
    if (!c) throw new HttpError(404, 'Fiche introuvable');
    const p = c.crmProfile;
    const opp = await prisma.crmOpportunity.create({
      data: {
        title: d.title, stage: d.stage, contactId: c.id, estimatedValue: d.estimatedValue ?? null, ownerId: p?.ownerId ?? req.user!.id,
        clientType: p?.category ?? null, source: p?.origin ?? 'Prospection', nextActionOn: p?.nextActionOn ?? null, nextActionNote: p?.nextActionNote ?? null, lastActivityAt: new Date(),
      },
    });
    await prisma.crmProfile.updateMany({ where: { contactId: c.id, status: { in: ['to_prospect', 'in_progress'] } }, data: { status: 'interested' } });
    res.status(201).json({ opportunity: { id: opp.id } });
  }),
);

/** Passer en client à la main (le passage est automatique quand une affaire est gagnée). */
prospectsRouter.post(
  '/:id/convert',
  requireAuth(...CAN),
  asyncHandler(async (req, res) => {
    await convertProspect(req.params.id);
    await prisma.auditLog.create({ data: { actorId: req.user!.id, action: 'prospect_converted', entity: 'contact', entityId: req.params.id } });
    res.json({ ok: true });
  }),
);


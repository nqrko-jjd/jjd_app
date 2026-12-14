import { supplierAccounts } from '../lib/supplier-account.js';
import { salesView } from '../lib/sales-view.js';
import { supplierPallets, palletsOverview } from '../lib/pallets.js';
import { allocationSnapshot } from '../lib/bank-allocation.js';
import { purchaseRemaining } from '../lib/payment-tolerance.js';
import { Router } from 'express';
import { contactTypeFilter } from '../lib/contact-type-filter.js';
import { contactInput, contactPersonInput, normalizeName, round2 } from '@jjd/shared';
import { prisma } from '../db.js';
import { z } from 'zod';
import { clientAccount } from '../lib/client-account.js';
import { insensitive } from '../lib/search.js';
import { asyncHandler, HttpError } from '../lib/http.js';
import { requireAuth, STAFF, OFFICE, hashPassword, SALES } from '../lib/auth.js';
import { lookupBelgianVat } from '../lib/vies.js';
import { attachPhotoRoutes } from '../lib/photo-upload.js';
import { withQuotedFromDocuments } from '../lib/worksite-margin.js';
import { mergeContacts } from '../lib/contact-merge.js';
import { contactLinks, describeLinks, mergePreview } from '../lib/contact-links.js';
import { membersWhere, personWorksitesWhere } from '../lib/contact-members.js';

const isPaidStr = (s: string | null) =>
  (s ?? '').toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').trim() === 'paye';

export const contactsRouter = Router();
contactsRouter.use(salesView); // commercial(e) : ni factures, ni marges, ni achats, ni heures
attachPhotoRoutes(contactsRouter, (id, data) => prisma.contact.update({ where: { id }, data }));

/** Un contact de catégorie "Syndic" doit être relié à une fiche `Syndic` — la table à part
 *  qui alimente le sélecteur de syndic d'une ACP (`/api/meta/syndics`) et l'accès portail
 *  syndic (`syndicId` sur `User`). Sans ce lien, un syndic fraîchement créé reste invisible
 *  partout où on choisit un syndic, même s'il apparaît bien dans la liste des contacts.
 *  Retrouve une fiche `Syndic` existante du même nom (pour ne pas dupliquer un syndic déjà
 *  connu, p.ex. importé du fichier Excel) ou en crée une. */
async function linkSyndic(name: string): Promise<string> {
  const normalized = normalizeName(name);
  const existing = await prisma.syndic.findFirst({ where: { normalizedName: normalized } });
  if (existing) return existing.id;
  const created = await prisma.syndic.create({ data: { name: name.trim(), normalizedName: normalized } });
  return created.id;
}

/** Même rôle que linkSyndic ci-dessus, pour un contact de catégorie "Promoteur" — alimente le
 *  sélecteur de promoteur d'un projet (`/api/meta/pickers`) et l'accès portail promoteur
 *  (`promoterId` sur `User`). */
async function linkPromoter(name: string): Promise<string> {
  const normalized = normalizeName(name);
  const existing = await prisma.promoter.findFirst({ where: { normalizedName: normalized } });
  if (existing) return existing.id;
  const created = await prisma.promoter.create({ data: { name: name.trim(), normalizedName: normalized } });
  return created.id;
}

/** L'API expose l'auto-référence `linkedAcpId`/`linkedAcp` (l'ACP à laquelle CE contact est
 *  rattaché) sous le nom `buildingId`/`building`, conservé pour la compatibilité avec les
 *  clients existants (web/mobile). */
function shapeContact<T extends { linkedAcpId?: string | null; linkedAcp?: unknown }>(c: T) {
  const { linkedAcpId, linkedAcp, ...rest } = c;
  return { ...rest, buildingId: linkedAcpId, ...(linkedAcp !== undefined ? { building: linkedAcp } : {}) };
}

/** Recherche une entreprise par n° de TVA (VIES) pour préremplir un nouveau contact. */
/** Aperçu d'une fusion : ce qui sera déplacé, complété, et ce qui ne sera pas repris — pour ne rien écraser par erreur. */
/** Palettes consignées de tous les fournisseurs (solde : facturées − rendues). */
contactsRouter.get('/pallets/overview', requireAuth(...OFFICE), asyncHandler(async (_req, res) => { res.json({ items: await palletsOverview() }); }));

/** Palettes consignées chez un fournisseur : solde par type + mouvements (factures / notes de crédit). */
contactsRouter.get('/:id/pallets', requireAuth(...OFFICE), asyncHandler(async (req, res) => { res.json(await supplierPallets(req.params.id!)); }));

/** Déclarer des palettes perdues (rare) : elles sortent du compte « à rendre », leur caution est perdue. */
contactsRouter.post('/:id/pallets/lost', requireAuth(...OFFICE), asyncHandler(async (req, res) => {
  const d = z.object({ type: z.string().trim().min(1).max(60), qty: z.coerce.number().int().min(1).max(500), note: z.string().trim().max(300).nullish() }).parse(req.body);
  const current = await supplierPallets(req.params.id!);
  const t = current.byType.find((b) => b.type === d.type);
  if (!t || t.net < d.qty) throw new HttpError(422, `Il reste ${t?.net ?? 0} palette(s) « ${d.type} » à rendre chez ce fournisseur.`);
  await prisma.palletLoss.create({ data: { contactId: req.params.id!, type: d.type, qty: d.qty, unitPriceHt: t.unitPriceHt, note: d.note || null, createdById: req.user!.id } });
  res.json(await supplierPallets(req.params.id!));
}));

/** Annuler une perte déclarée par erreur. */
contactsRouter.delete('/:id/pallets/lost/:lossId', requireAuth(...OFFICE), asyncHandler(async (req, res) => {
  await prisma.palletLoss.deleteMany({ where: { id: req.params.lossId!, contactId: req.params.id! } });
  res.json(await supplierPallets(req.params.id!));
}));

contactsRouter.get(
  '/merge-preview',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const { keepId, removeId } = req.query as Record<string, string>;
    if (!keepId || !removeId || keepId === removeId) throw new HttpError(422, 'Deux fiches différentes requises.');
    const preview = await mergePreview(keepId, removeId);
    if (!preview) throw new HttpError(404, 'Fiche introuvable.');
    res.json(preview);
  }),
);

/** À quoi cette fiche est rattachée (chantiers, factures, virements…), avec des exemples cliquables. */
contactsRouter.get(
  '/:id/links',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    res.json(await contactLinks(req.params.id as string, 8));
  }),
);

/** Fusionne des fiches en doublon dans celle-ci (voir lib/contact-merge.ts). */
contactsRouter.post(
  '/merge',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const { keepId, removeIds, name } = req.body as { keepId?: string; removeIds?: string[]; name?: string };
    if (!keepId || !Array.isArray(removeIds)) throw new HttpError(422, 'Fiche à conserver et fiches à fusionner requises.');
    res.json(await mergeContacts(keepId, removeIds, { name }));
  }),
);

contactsRouter.get(
  '/vat-lookup',
  requireAuth(...OFFICE, SALES),
  asyncHandler(async (req, res) => {
    const vat = String(req.query.vat ?? '').trim();
    if (!vat) throw new HttpError(422, 'N° de TVA requis');
    const result = await lookupBelgianVat(vat);
    if ('error' in result) throw new HttpError(422, result.error);
    res.json(result);
  }),
);

/** Personne de contact dont le nom, l'e-mail ou le téléphone contient le texte cherché. */
function personMatch(q: string) {
  return { OR: [{ name: { contains: q, ...insensitive } }, { email: { contains: q, ...insensitive } }, ...(/\d{3}/.test(q) ? [{ phone: { contains: q } }] : [])] };
}

contactsRouter.get(
  '/',
  requireAuth(...STAFF, SALES),
  asyncHandler(async (req, res) => {
    const { type, kind, q: qRaw, page: pageStr, pageSize: pageSizeStr } = req.query as Record<string, string>;
    // insensible à la casse ET aux accents (SQLite ne fait le repli que sur l'ASCII)
    const q = qRaw?.toLowerCase();
    const where: Record<string, unknown> = {};
    // ?prospects=1 (sélecteur de client : devis, affaire…) : les prospects se choisissent aussi comme clients
    if (type && type !== 'all') where.OR = contactTypeFilter(type, req.query.prospects === '1');
    if (kind) where.kind = { in: kind.split(',') };
    if (q) {
      where.AND = [{ OR: [{ name: { contains: q, ...insensitive } }, { city: { contains: q, ...insensitive } }, { vat: { contains: q, ...insensitive } }, { syndic: { name: { contains: q, ...insensitive } } }, { contactPersons: { some: personMatch(q) } }] }]; // « Baltimo » retrouve aussi les gestionnaires de ce syndic ; « Valensart » retrouve Baltimo par sa personne de contact
    }
    // pagination facultative (page absent = tout charger, utilisé par l'appli mobile)
    const paginated = pageStr !== undefined;
    const page = Math.max(1, Math.trunc(Number(pageStr)) || 1);
    const pageSize = paginated ? Math.min(5000, Math.max(20, Math.trunc(Number(pageSizeStr)) || 100)) : 5000;
    const [items, totalCount] = await Promise.all([
      prisma.contact.findMany({
        where,
        orderBy: { name: 'asc' },
        skip: paginated ? (page - 1) * pageSize : 0,
        take: pageSize,
        include: {
          syndic: { select: { id: true, name: true } },
          promoter: { select: { id: true, name: true } },
          linkedAcp: { select: { id: true, name: true } },
          _count: { select: { worksites: true } },
          // personnes de contact (gestionnaire, comptabilité…) qui correspondent à la recherche
          ...(q ? { contactPersons: { where: personMatch(q), orderBy: { position: 'asc' as const }, select: { id: true, name: true, role: true, email: true, phone: true } } } : {}),
        },
      }),
      prisma.contact.count({ where }),
    ]);
    res.json({
      items: items.map((c) => ({ ...shapeContact(c), matchedPersons: (c as { contactPersons?: unknown[] }).contactPersons ?? [] })),
      page, pageSize, totalCount, totalPages: Math.max(1, Math.ceil(totalCount / pageSize)),
    });
  }),
);

contactsRouter.get(
  '/:id',
  requireAuth(...STAFF, SALES),
  asyncHandler(async (req, res) => {
    const found = await prisma.contact.findUnique({
      where: { id: req.params.id },
      include: {
        syndic: true,
        promoter: true,
        linkedAcp: { select: { id: true, name: true } },
        worksites: { orderBy: { updatedAt: 'desc' }, take: 50 },
        opportunities: { orderBy: { updatedAt: 'desc' }, take: 20 },
        user: { select: { email: true } },
        contactPersons: { orderBy: { position: 'asc' } },
      },
    });
    if (!found) throw new HttpError(404, 'Contact introuvable');
    const contact = shapeContact({ ...found, worksites: await withQuotedFromDocuments(found.worksites) });
    // syndic / promoteur : ses gestionnaires (fiches à part entière) ; personne : les dossiers où elle intervient
    const mw = membersWhere(found);
    const members = mw ? await prisma.contact.findMany({
      where: mw, orderBy: { name: 'asc' },
      select: { id: true, name: true, jobTitle: true, email: true, phone: true, user: { select: { email: true, lastLoginAt: true } } },
    }) : [];
    const personDossiers = !mw && (found.kind === 'individual' || !found.kind) ? await prisma.worksite.findMany({
      where: personWorksitesWhere(found.id), orderBy: { updatedAt: 'desc' }, take: 50,
      select: { id: true, ref: true, title: true, status: true, city: true },
    }) : [];

    // Achats : tout l'historique (achats + notes de crédit) — sert au résumé, à la liste
    // récente affichée et au solde du compte (« en compte » chez le fournisseur : les
    // notes de crédit viennent en déduction des factures, pas payées une à une).
    const ledger = await prisma.ledgerEntry.findMany({
      where: { contactId: contact.id, direction: { in: ['purchase', 'credit_note'] }, source: { not: 'demo' } },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
      take: 20000,
      select: {
        id: true, date: true, docNumber: true, categoryRaw: true, ht: true, ttc: true,
        direction: true, paymentStatus: true, pdfPath: true, worksite: { select: { ref: true, title: true } },
      },
    });

    const allocations = await allocationSnapshot();
    const supplierAccount = (await supplierAccounts()).find(a => a.contactId === contact.id);
    let purchaseHt = 0, purchaseTtc = 0, balance = 0;
    const balanceLedger: { id: string; date: Date | null; docNumber: string | null; direction: string; ht: number; ttc: number; balance: number }[] = [];
    for (const e of ledger) {
      const ttc = e.ttc ?? e.ht ?? 0;
      if (e.direction === 'credit_note') {
        purchaseHt -= e.ht ?? 0;
        purchaseTtc -= ttc;
        if (supplierAccount?.reconciledCreditIds.includes(e.id)) continue;
        // crédit restant = avoir − ce qui a été imputé sur des factures ; entièrement imputé : il ne pèse plus dans le compte
        const creditLeft = Math.max(0, Math.abs(ttc) - (allocations.creditApplied.get(e.id) ?? 0));
        if (creditLeft <= 0.01) continue;
        balance -= creditLeft;
        balanceLedger.push({ id: e.id, date: e.date, docNumber: e.docNumber, direction: e.direction, ht: -(e.ht ?? 0), ttc: -creditLeft, balance: round2(balance) });
      } else {
        purchaseHt += e.ht ?? 0;
        purchaseTtc += ttc;
        // solde ouvert : une facture déjà marquée payée ne pèse plus dans le compte,
        // une note de crédit reste toujours en déduction (elle n'est jamais "payée")
        const paid = allocations.ledgerPaid.has(e.id) ? allocations.ledgerPaid.get(e.id)! : isPaidStr(e.paymentStatus) ? ttc : 0;
        const remaining = purchaseRemaining(ttc, paid);
        if (remaining > 0.01) {
          balance += remaining;
          balanceLedger.push({ id: e.id, date: e.date, docNumber: e.docNumber, direction: e.direction, ht: e.ht ?? 0, ttc: remaining, balance: round2(balance) });
        }
      }
    }

    for (const advance of supplierAccount?.advances ?? []) balanceLedger.push({ id: advance.id, date: advance.date, docNumber: 'Acompte disponible', direction: 'payment', ht: 0, ttc: -advance.remaining, balance: 0 });
    balanceLedger.sort((a,b) => (a.date?.getTime() ?? 0) - (b.date?.getTime() ?? 0));
    let runningBalance = 0;
    for (const line of balanceLedger) { runningBalance += line.ttc; line.balance = round2(runningBalance); }
    balance = supplierAccount?.balance ?? balance;
    const clientAcct = await clientAccount(contact.id);
    res.json({
      contact: {
        ...contact,
        members,
        personDossiers,
        clientAccount: clientAcct,
        purchases: [...ledger].reverse().map((p) => {
          const total = Math.abs(p.ttc ?? p.ht);
          const paidAmount = p.direction === 'credit_note' ? allocations.creditApplied.get(p.id) ?? 0 : allocations.ledgerPaid.has(p.id) ? allocations.ledgerPaid.get(p.id)! : isPaidStr(p.paymentStatus) ? total : 0;
          return { ...p, paidAmount: Math.round(paidAmount * 100) / 100, remainingAmount: purchaseRemaining(total, paidAmount), paid: p.direction === 'credit_note' && allocations.creditApplied.has(p.id) ? purchaseRemaining(Math.abs(p.ttc ?? p.ht), allocations.creditApplied.get(p.id) ?? 0) === 0 : allocations.ledgerPaid.has(p.id) ? purchaseRemaining(Math.abs(p.ttc ?? p.ht), allocations.ledgerPaid.get(p.id) ?? 0) === 0 : isPaidStr(p.paymentStatus), hasPdf: !!p.pdfPath };
        }),
        purchaseBalance: [...balanceLedger].reverse(),
        supplierAccount,
        purchaseSummary: {
          count: ledger.length,
          ht: round2(purchaseHt),
          ttc: round2(purchaseTtc),
          balance: round2(balance),
        },
      },
    });
  }),
);

contactsRouter.post(
  '/',
  requireAuth(...OFFICE, SALES),
  asyncHandler(async (req, res) => {
    const { buildingId, ...data } = contactInput.parse(req.body);
    const syndicId = data.kind === 'syndic' && !data.syndicId ? await linkSyndic(data.name) : data.syndicId ?? null;
    const promoterId = data.kind === 'promoter' && !data.promoterId ? await linkPromoter(data.name) : data.promoterId ?? null;
    const contact = await prisma.contact.create({
      data: {
        ...data,
        email: data.email || null,
        normalizedName: normalizeName(data.name),
        syndicId,
        promoterId,
        linkedAcpId: buildingId ?? null,
        source: 'manual',
      },
    });
    res.status(201).json({ contact: shapeContact(contact) });
  }),
);

/** Ouvre un accès au portail client pour ce contact (connexion par lien magique). */
contactsRouter.post(
  '/:id/portal-access',
  requireAuth(...OFFICE, SALES), // le commercial ouvre aussi les accès portail de ses clients
  asyncHandler(async (req, res) => {
    const contact = await prisma.contact.findUnique({ where: { id: req.params.id }, include: { user: true, syndic: true, promoter: true } });
    if (!contact) throw new HttpError(404, 'Contact introuvable');
    if (contact.user) throw new HttpError(409, 'Un accès existe déjà');
    const email = String(req.body.email ?? contact.email ?? '').trim().toLowerCase();
    if (!/.+@.+\..+/.test(email)) throw new HttpError(422, 'E-mail requis');
    if (await prisma.user.findUnique({ where: { email } })) throw new HttpError(409, 'Cet e-mail est déjà utilisé');

    // si le contact EST un syndic/promoteur -> accès portefeuille (voit tous ses immeubles/projets)
    const asSyndic = contact.kind === 'syndic' && contact.syndicId;
    const asPromoter = contact.kind === 'promoter' && contact.promoterId;
    const access = req.body.access === 'limited' ? 'limited' : 'full';
    const residentOfId = typeof req.body.buildingId === 'string' && req.body.buildingId ? req.body.buildingId : null;
    await prisma.user.create({
      data: {
        email,
        passwordHash: await hashPassword(Math.random().toString(36).slice(2)),
        role: 'client',
        contactId: asSyndic || asPromoter || residentOfId ? null : contact.id,
        syndicId: asSyndic ? contact.syndicId : null,
        promoterId: asPromoter ? contact.promoterId : null,
        residentOfId,
        portalAccess: asSyndic || asPromoter ? 'full' : access,
      },
    });
    res.status(201).json({ email, portal: `${req.protocol}://${req.get('host')?.replace(/:\d+$/, ':3100') ?? ''}/portail` });
  }),
);

contactsRouter.patch(
  '/:id',
  requireAuth(...OFFICE, SALES),
  asyncHandler(async (req, res) => {
    const { buildingId, ...data } = contactInput.partial().parse(req.body);
    const existing = await prisma.contact.findUnique({ where: { id: req.params.id }, select: { kind: true, syndicId: true, promoterId: true, name: true } });
    if (!existing) throw new HttpError(404, 'Contact introuvable');
    const kind = data.kind ?? existing.kind;
    let syndicId = data.syndicId;
    if (kind === 'syndic' && !existing.syndicId && syndicId === undefined) {
      syndicId = await linkSyndic(data.name ?? existing.name);
    }
    let promoterId = data.promoterId;
    if (kind === 'promoter' && !existing.promoterId && promoterId === undefined) {
      promoterId = await linkPromoter(data.name ?? existing.name);
    }
    // garde le nom de la fiche Syndic/Promoter à jour (c'est lui qui s'affiche dans le
    // sélecteur d'une ACP/d'un projet), sans jamais créer de lien qui n'existait pas déjà
    const linkedSyndicId = syndicId ?? existing.syndicId;
    if (kind === 'syndic' && linkedSyndicId && data.name) {
      await prisma.syndic.update({ where: { id: linkedSyndicId }, data: { name: data.name.trim(), normalizedName: normalizeName(data.name) } });
    }
    const linkedPromoterId = promoterId ?? existing.promoterId;
    if (kind === 'promoter' && linkedPromoterId && data.name) {
      await prisma.promoter.update({ where: { id: linkedPromoterId }, data: { name: data.name.trim(), normalizedName: normalizeName(data.name) } });
    }
    const contact = await prisma.contact.update({
      where: { id: req.params.id },
      data: {
        ...data,
        email: data.email === '' ? null : data.email,
        ...(data.name ? { normalizedName: normalizeName(data.name) } : {}),
        ...(buildingId !== undefined ? { linkedAcpId: buildingId } : {}),
        ...(syndicId !== undefined ? { syndicId } : {}),
        ...(promoterId !== undefined ? { promoterId } : {}),
      },
    });
    res.json({ contact: shapeContact(contact) });
  }),
);

/** Supprime un contact — refusé (409) s'il est encore lié à un chantier, un immeuble, une
 *  opportunité, un devis/facture ou un achat/vente, pour ne jamais faire disparaître silencieusement
 *  des données commerciales/comptables. Un compte portail lié est supprimé avec le contact
 *  (accès, pas donnée métier). */
contactsRouter.delete(
  '/:id',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const id = req.params.id as string;
    const links = await contactLinks(id, 0);
    if (links.blocking > 0) {
      const contact = await prisma.contact.findUnique({ where: { id }, select: { name: true } });
      throw new HttpError(409, `Impossible de supprimer « ${contact?.name ?? 'cette fiche'} » : elle est encore rattachée à — ${describeLinks(links.groups)}. Le détail est dans la section « Rattachements » de la fiche (en haut) ; fusionne ou détache d'abord ces éléments.`, links);
    }
    await prisma.user.deleteMany({ where: { contactId: id } });
    await prisma.contact.delete({ where: { id } });
    res.status(204).end();
  }),
);

/* ------------------------------------------------------ Personnes de contact */

contactsRouter.post(
  '/:id/persons',
  requireAuth(...OFFICE, SALES),
  asyncHandler(async (req, res) => {
    const data = contactPersonInput.parse(req.body);
    const count = await prisma.contactPerson.count({ where: { contactId: req.params.id } });
    const person = await prisma.contactPerson.create({
      data: { contactId: req.params.id as string, role: data.role ?? null, name: data.name, email: data.email || null, phone: data.phone ?? null, position: count },
    });
    res.status(201).json({ person });
  }),
);

contactsRouter.patch(
  '/:id/persons/:pid',
  requireAuth(...OFFICE, SALES),
  asyncHandler(async (req, res) => {
    const data = contactPersonInput.partial().parse(req.body);
    const person = await prisma.contactPerson.update({
      where: { id: req.params.pid },
      data: { ...data, email: data.email === undefined ? undefined : data.email || null },
    });
    res.json({ person });
  }),
);

contactsRouter.delete(
  '/:id/persons/:pid',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    await prisma.contactPerson.delete({ where: { id: req.params.pid } });
    res.json({ ok: true });
  }),
);

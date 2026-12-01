import { refreshWorksiteStatus } from '../lib/worksite-status.js';
import { syncCrmFromWorksite } from '../lib/crm-sync.js';
import { Router } from 'express';
import { validateExternalDeliveryRequest, externalDeliveryState } from '../lib/document-delivery.js';
import path from 'node:path';
import { createReadStream, existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { zipSync } from 'fflate';
import multer from 'multer';
import { nanoid } from 'nanoid';
import { documentInput, documentBackfillInput, priceItemInput, DOC_KIND_LABEL } from '@jjd/shared';
import { prisma, nextCounter } from '../db.js';
import { insensitive } from '../lib/search.js';
import { asyncHandler, HttpError } from '../lib/http.js';
import { requireAuth, OFFICE, SALES } from '../lib/auth.js';
import { salesView } from '../lib/sales-view.js';
import { z } from 'zod';
import { docInclude, buildLineRows, cloneLineRows, refreshDocTotals, issueDocument, getCompany, syncLedgerEntryForDocument, creditedTtc, partialCreditLines, applyCreditToParent, effectiveBillingAddress } from '../lib/documents.js';
import { renderDocumentPdf } from '../lib/pdf.js';
import { interventionInfo } from '../lib/intervention-info.js';
import { renderReportPdf, signedReportsForDocument } from '../lib/report-pdf.js';
import { sendViaPeppol, refreshPeppolStatus } from '../lib/peppol.js';
import { emailInput, defaultEmail, sendEmailWithPdf, emailConfigured } from '../lib/doc-mail.js';
import { createSignatureRequest, revokeSignature, signLinkBlock } from '../lib/quote-sign.js';
import { extractDocumentInfo } from '../lib/document-extract.js';
import { UPLOADS_DIR } from '../lib/media.js';
import { PAYMENT_TOLERANCE } from '../lib/payment-tolerance.js';
import { taskInclude, serializeTask } from './tasks.js';
import { descriptionPoints } from '../lib/quote-detail.js';
import { quoteBillings, planRows } from '../lib/quote-billing.js';
import { nanoid as planId } from 'nanoid';
import { DEPOSIT_TRIGGERS, computeMargin } from '@jjd/shared';

export const documentsRouter = Router();
documentsRouter.use(salesView);

/** Commercial(e) : uniquement les DEVIS — ni factures, ni notes de crédit, ni paiements, ni exports. */
documentsRouter.use(asyncHandler(async (req, _res, next) => {
  if (req.user?.role !== 'sales') return next();
  const id = req.path.split('/')[1];
  if (!id) {
    if (req.method === 'GET') { const qy = req.query as Record<string, unknown>; qy.kind = 'quote'; if (qy.dashboard && qy.dashboard !== 'quotes') delete qy.dashboard; return next(); }
    if (req.method === 'POST' && (req.body?.kind ?? 'quote') === 'quote') { req.body = { ...req.body, kind: 'quote' }; return next(); }
    throw new HttpError(403, 'Accès réservé aux devis.');
  }
  const doc = await prisma.document.findUnique({ where: { id }, select: { kind: true } });
  if (doc && doc.kind !== 'quote') throw new HttpError(403, 'Accès réservé aux devis.');
  // Le prix d'achat (costHt) lui est masqué : quand elle renvoie les lignes, on garde celui déjà enregistré
  // pour ne pas effacer la rentabilité prévue du devis.
  if (doc && req.method !== 'GET' && Array.isArray(req.body?.lines)) {
    const old = await prisma.documentLine.findMany({ where: { documentId: id }, select: { label: true, description: true, priceItemId: true, costHt: true } });
    const key = (l: { label?: unknown; description?: unknown; priceItemId?: unknown }) => `${l.priceItemId ?? ''}|${String(l.label ?? '').trim()}|${String(l.description ?? '').trim()}`;
    const cost = new Map(old.filter((l) => l.costHt != null).map((l) => [key(l), l.costHt]));
    req.body.lines = (req.body.lines as Record<string, unknown>[]).map((l) => (l && l.costHt == null && cost.has(key(l)) ? { ...l, costHt: cost.get(key(l)) } : l));
  }
  next();
}));
// Dérivé de UPLOADS_DIR (respecte process.env.UPLOADS_DIR en prod) plutôt que d'un chemin
// relatif au fichier compilé — un ../.. relatif à dist/src/routes/ ne pointe pas au même
// endroit qu'un ../.. relatif à src/routes/ en dev (bug qui a fait planter le PDF TrustUp
// en production : dist/uploads/documents au lieu de apps/api/uploads/documents).
const PDF_DIR = path.join(UPLOADS_DIR, 'documents');
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

/* ---------------------------------------------------------------- Documents */

/** Buffer PDF d'un document : celui de TrustUp s'il existe, sinon généré à la volée. */
export async function getDocPdfBuffer(docId: string): Promise<{ buffer: Buffer; filename: string }> {
  const doc = await prisma.document.findUnique({ where: { id: docId }, include: docInclude });
  if (!doc) throw new HttpError(404, 'Document introuvable');
  const filename = `${(doc.number ?? doc.draftRef ?? doc.id).replace(/[/\\]/g, '-')}.pdf`;
  if (doc.originalPdf) {
    const file = path.join(PDF_DIR, path.basename(doc.originalPdf));
    if (existsSync(file)) return { buffer: readFileSync(file), filename };
  }
  const company = await getCompany();
  // c/o du syndic + son adresse, même sur un brouillon ou un document importé sans adresse de facturation
  const buffer = await renderDocumentPdf({ ...doc, billingAddress: await effectiveBillingAddress(doc), intervention: await interventionInfo(doc) }, company);
  return { buffer, filename };
}

/** Export groupé : plusieurs devis/factures/avoirs en un seul .zip (à glisser chez le comptable). */
documentsRouter.get(
  '/export.zip',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const ids = String(req.query.ids ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!ids.length) throw new HttpError(422, 'Aucun document sélectionné');
    if (ids.length > 300) throw new HttpError(422, 'Trop de documents sélectionnés (300 max)');

    const files: Record<string, Uint8Array> = {};
    const used = new Set<string>();
    for (const id of ids) {
      const { buffer, filename } = await getDocPdfBuffer(id);
      let name = filename;
      let i = 2;
      while (used.has(name)) { name = filename.replace(/\.pdf$/, `-${i}.pdf`); i++; }
      used.add(name);
      files[name] = new Uint8Array(buffer);
    }
    const zipped = zipSync(files, { level: 6 });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="documents-${new Date().toISOString().slice(0, 10)}.zip"`);
    res.send(Buffer.from(zipped));
  }),
);

/**
 * Importe un devis/facture/note de crédit externe (PDF) : crée le document
 * avec le type/client/chantier/montant détectés (best-effort, à vérifier
 * ensuite sur la fiche), et garde le PDF d'origine comme pièce de référence.
 */
documentsRouter.post(
  '/import',
  requireAuth(...OFFICE),
  upload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) throw new HttpError(422, 'Aucun fichier');
    if (req.file.mimetype !== 'application/pdf') {
      throw new HttpError(422, 'Seuls les PDF sont lus automatiquement pour l’instant — un PDF sans texte (scan/photo) sera importé sans pré-remplissage.');
    }

    const extraction = await extractDocumentInfo(req.file.buffer, req.file.mimetype);
    // le type choisi par l'utilisateur à l'import prime sur la détection (qui peut se tromper) ; sans choix, on garde la détection
    const chosen = ['quote', 'invoice', 'credit_note', 'deposit_invoice'].includes(String(req.body?.kind)) ? String(req.body.kind) : null;
    // "bordereau" (fournisseur) n'a pas de sens ici : on importe une facture/un devis ÉMIS par
    // JJD, jamais un bordereau — repli défensif au cas où le texte contiendrait ce mot.
    const kind = chosen ?? (extraction.kind && extraction.kind !== 'delivery_slip' ? extraction.kind : 'invoice');
    const seq = await nextCounter('doc:draft');
    const doc = await prisma.document.create({
      data: {
        kind,
        direction: kind === 'credit_note' ? 'credit_note' : 'sale',
        draftRef: `BROUILLON-${seq}`,
        status: 'draft',
        worksiteId: extraction.worksiteId,
        contactId: extraction.contactId,
        issuedOn: extraction.issuedOn ? new Date(extraction.issuedOn) : null,
        dueOn: extraction.dueOn ? new Date(extraction.dueOn) : null,
        source: 'import-pdf',
        createdById: req.user!.id,
      },
    });

    const ht = extraction.totalHt ?? (extraction.totalTtc != null ? Math.round((extraction.totalTtc / (1 + (extraction.vatRate ?? 0.21))) * 100) / 100 : null);
    if (ht != null && ht > 0) {
      await prisma.documentLine.createMany({
        data: buildLineRows(doc.id, [{
          kind: 'item', label: 'Montant importé (à vérifier)', description: null,
          qty: 1, unit: 'forfait', unitPriceHt: ht, discountPct: 0, vatRate: extraction.vatRate ?? 0.21, priceItemId: null,
        }]),
      });
      await refreshDocTotals(doc.id);
    }

    if (!existsSync(PDF_DIR)) mkdirSync(PDF_DIR, { recursive: true });
    const filename = `${nanoid(14)}.pdf`;
    writeFileSync(path.join(PDF_DIR, filename), req.file.buffer);
    await prisma.document.update({ where: { id: doc.id }, data: { originalPdf: filename } });

    await prisma.auditLog.create({
      data: { actorId: req.user!.id, action: 'import', entity: 'document', entityId: doc.id, meta: { kind: doc.kind } },
    });

    const full = await prisma.document.findUnique({ where: { id: doc.id }, include: docInclude });
    res.status(201).json({ document: full, extraction });
  }),
);

/**
 * Facture/devis historique déjà connu (numéro papier, ancien système avant TrustUp…), sans
 * PDF à joindre — saisie directe avec le numéro d'origine. Distinct de /import (PDF) et de
 * la création normale (POST /, numéro auto via /issue) : ici le numéro est imposé, jamais
 * généré, donc jamais utilisé pour un document réellement émis depuis l'appli.
 */
documentsRouter.post(
  '/backfill',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const data = documentBackfillInput.parse(req.body);
    const clash = await prisma.document.findFirst({ where: { kind: data.kind, number: data.number } });
    if (clash) throw new HttpError(409, `Le numéro ${data.number} existe déjà (${DOC_KIND_LABEL[data.kind]}).`);

    const doc = await prisma.document.create({
      data: {
        kind: data.kind,
        direction: data.kind === 'credit_note' ? 'credit_note' : 'sale',
        number: data.number,
        status: data.paid ? 'paid' : 'sent',
        worksiteId: data.worksiteId ?? null,
        contactId: data.contactId ?? null,
        title: data.title ?? null,
        issuedOn: data.issuedOn,
        lockedAt: data.issuedOn,
        source: 'legacy',
        createdById: req.user!.id,
      },
    });
    await prisma.documentLine.createMany({
      data: buildLineRows(doc.id, [{
        kind: 'item', label: data.title || 'Facture historique', description: null,
        qty: 1, unit: 'forfait', unitPriceHt: data.ht, discountPct: 0, vatRate: data.vatRate, priceItemId: null,
      }]),
    });
    const totals = await refreshDocTotals(doc.id);
    if (data.paid) {
      await prisma.document.update({ where: { id: doc.id }, data: { paidAmount: totals.totalTtc, paidOn: data.issuedOn } });
    }
    await prisma.auditLog.create({
      data: { actorId: req.user!.id, action: 'backfill', entity: 'document', entityId: doc.id, meta: { number: doc.number } },
    });
    const full = await prisma.document.findUnique({ where: { id: doc.id }, include: docInclude });
    res.status(201).json({ document: full });
  }),
);

documentsRouter.get(
  '/',
  requireAuth(...OFFICE, SALES),
  asyncHandler(async (req, res) => {
    const { kind, status, q: qRaw, worksiteId, contactId, scope, page: pageStr, pageSize: pageSizeStr, sort, dir } = req.query as Record<string, string>;
    const q = qRaw?.toLowerCase();
    const where: Record<string, unknown> = {};
    if (kind) where.kind = kind === 'invoice' ? { in: ['invoice', 'deposit_invoice'] } : kind;
    if (status) where.status = status;
    if (worksiteId) where.worksiteId = worksiteId;
    if (contactId) where.contactId = contactId;
    if (scope === 'drafts') where.lockedAt = null;
    if (scope === 'issued') where.lockedAt = { not: null };
    // Same definitions as the dashboard totals; no changes to amounts or statuses.
    const dashboard = String(req.query.dashboard || '');
    if (['invoiced', 'collected', 'overdue', 'receivable', 'quotes'].includes(dashboard)) {
      where.source = { not: 'demo' };
      where.kind = dashboard === 'quotes' ? 'quote' : { in: ['invoice', 'deposit_invoice'] };
      const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
      if (dashboard === 'invoiced') where.issuedOn = { gte: monthStart };
      // Encaissé = argent reçu ce mois-ci : filtre sur la date de paiement (paidOn), pas
      // la date d'émission — même correctif que le calcul du tableau de bord (2026-09-30).
      if (dashboard === 'collected') { where.paidOn = { gte: monthStart }; where.status = 'paid'; }
      if (dashboard === 'overdue') where.status = 'overdue';
      if (dashboard === 'receivable') where.status = { in: ['sent', 'partial', 'overdue'] };
      if (dashboard === 'quotes') where.status = 'sent';
    }
    if (req.user!.role === 'sales') where.kind = 'quote'; // ceinture et bretelles : un(e) commercial(e) ne liste que des devis
    if (q) {
      where.OR = [
        { number: { contains: q, ...insensitive } },
        { draftRef: { contains: q, ...insensitive } },
        { title: { contains: q, ...insensitive } },
        { billingName: { contains: q, ...insensitive } },
        { contact: { name: { contains: q, ...insensitive } } },
        { worksite: { ref: { contains: q, ...insensitive } } },
      ];
    }
    const page = Math.max(1, Math.trunc(Number(pageStr)) || 1);
    // plafond haut : l'app mobile (écran Devis & factures) charge tout en une fois et cherche côté client
    const pageSize = Math.min(5000, Math.max(20, Math.trunc(Number(pageSizeStr)) || 100));
    const sortDir: 'asc' | 'desc' = dir === 'asc' ? 'asc' : 'desc';
    const orderBy: Record<string, unknown>[] =
      sort === 'number' ? [{ number: sortDir }, { draftRef: sortDir }]
      : sort === 'contact' ? [{ contact: { name: sortDir } }]
      : sort === 'worksite' ? [{ worksite: { ref: sortDir } }]
      : sort === 'dueOn' ? [{ dueOn: sortDir }]
      : sort === 'paidOn' ? [{ paidOn: sortDir }]
      : sort === 'totalTtc' ? [{ totalTtc: sortDir }]
      : [{ issuedOn: sortDir }, { createdAt: sortDir }];
    const [items, totalCount] = await Promise.all([
      prisma.document.findMany({
        where,
        orderBy,
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          worksite: { select: { id: true, ref: true, title: true } },
          contact: { select: { id: true, name: true } },
          // lien facture ↔ note de crédit, affiché dans la liste : facture annulée (sur une NC) / NC rattachées (sur une facture)
          parent: { select: { id: true, kind: true, number: true } },
          children: { where: { kind: 'credit_note' }, select: { id: true, number: true, totalTtc: true, lockedAt: true } },
        },
      }),
      prisma.document.count({ where }),
    ]);
    // devis : part déjà facturée (barre verte dans la liste)
    const billings = await quoteBillings(items.filter((d) => d.kind === 'quote'));
    const rows = items.map((d) => { const b = billings.get(d.id); return b ? { ...d, billedHt: b.billedHt, billedPct: b.billedPct } : d; });
    res.json({ items: rows, page, pageSize, totalCount, totalPages: Math.max(1, Math.ceil(totalCount / pageSize)) });
  }),
);

/**
 * Contrôles avant émission : `errors` bloquent (document vide, pas de client), `recommendations` avertissent sans bloquer
 * (adresse du client, validité du devis, chantier, e-mail, acomptes). Sert à la fenêtre « Un dernier coup d'œil ».
 */
documentsRouter.get(
  '/:id/checks',
  requireAuth(...OFFICE, SALES),
  asyncHandler(async (req, res) => {
    const d = await prisma.document.findUnique({ where: { id: req.params.id }, include: { lines: true, contact: true, worksite: { select: { id: true } } } });
    if (!d) throw new HttpError(404, 'Document introuvable');
    const errors: string[] = [];
    const recommendations: string[] = [];
    const items = d.lines.filter((l) => l.kind === 'item' && !l.optional);
    if (!items.length) errors.push('Le document n’a aucune ligne chiffrée.');
    if (!d.contact && !d.billingName) errors.push('Aucun client n’est renseigné.');
    const hasAddress = !!(d.billingAddress || d.contact?.address);
    if (d.contact || d.billingName) {
      if (!hasAddress) recommendations.push('L’adresse du client est incomplète : elle figurera vide sur le document.');
      if (!(d.billingEmail || d.contact?.email)) recommendations.push('Aucune adresse e-mail pour ce client : l’envoi par e-mail ne sera pas possible.');
    }
    if (d.kind === 'quote') {
      if (!d.validUntil) recommendations.push('Indiquez une date de validité du devis.');
      if (!d.worksite) recommendations.push('Liez le devis à un chantier pour suivre sa rentabilité et sa facturation.');
      const plan = Array.isArray(d.depositPlan) ? d.depositPlan : [];
      if (!plan.length) recommendations.push('Aucun acompte prévu : vous pouvez en définir dans « Acomptes prévus ».');
    }
    if ((d.kind === 'invoice' || d.kind === 'deposit_invoice') && !d.dueOn) recommendations.push('Aucune échéance : elle sera calculée automatiquement.');
    if (d.lines.some((l) => l.optional)) recommendations.push('Les lignes optionnelles sont affichées mais ne comptent pas dans le total.');
    res.json({ errors, recommendations });
  }),
);

documentsRouter.get(
  '/:id',
  requireAuth(...OFFICE, SALES),
  asyncHandler(async (req, res) => {
    const doc = await prisma.document.findUnique({ where: { id: req.params.id }, include: docInclude });
    if (!doc) throw new HttpError(404, 'Document introuvable');
    const company = await getCompany();
    // Une facture "payée" peut n'avoir aucun vrai rapprochement bancaire derrière (import
    // historique où le paiement exact n'a jamais été retrouvé) — la date affichée n'est alors
    // qu'un artefact d'import, pas confirmée. Le signaler plutôt que de laisser croire que
    // c'est fiable — voir le lien vers /finances/banque?documentId= côté web.
    // Tous les paiements de la facture : rapprochés au document, à son écriture synchronisée, ou à l'écriture
    // historique (Excel, non liée) de même numéro — sinon une facture payée en plusieurs fois n'en montrait qu'un.
    const matches = await prisma.bankTransactionMatch.findMany({
      where: {
        OR: [
          { documentId: doc.id },
          { ledgerEntry: { documentId: doc.id } },
          ...(doc.number ? [{ ledgerEntry: { documentId: null, docNumber: doc.number, direction: { in: ['sale', 'credit_note'] } } }] : []),
        ],
      },
      select: { id: true, amount: true, bankTransaction: { select: { id: true, bookingDate: true, amount: true, bank: true, counterpartyName: true } } },
    });
    const payments = matches
      .map((m) => ({
        matchId: m.id,
        txId: m.bankTransaction.id,
        date: m.bankTransaction.bookingDate,
        amount: Math.round((m.amount ?? Math.abs(m.bankTransaction.amount ?? 0)) * 100) / 100,
        bank: m.bankTransaction.bank,
        counterparty: m.bankTransaction.counterpartyName,
      }))
      .sort((a, b) => (a.date?.getTime() ?? 0) - (b.date?.getTime() ?? 0));
    let billing = doc.kind === 'quote' ? (await quoteBillings([doc])).get(doc.id) : undefined;
    if (billing && doc.kind === 'quote') {
      const plan = await planRows(doc);
      if (plan.stale) {
        // une facture d'acompte brouillon a été supprimée : la ligne de l'échéancier redevient « à facturer »
        const cleaned = (doc.depositPlan as Record<string, unknown>[]).map((r) => (typeof r.invoiceId === 'string' && !plan.rows.some((x) => x.invoiceId === r.invoiceId) ? { ...r, invoiceId: null } : r));
        await prisma.document.update({ where: { id: doc.id }, data: { depositPlan: cleaned as never } });
      }
      billing = { ...billing, plan: plan.rows } as typeof billing & { plan: unknown };
    }
    const margin = doc.kind === 'quote' ? computeMargin(doc.lines) : undefined;
    // devis signé en ligne : nom, date et heure, empreinte du PDF signé (affichés sur le devis imprimé / en PDF)
    const signed = doc.kind === 'quote' ? await prisma.quoteSignature.findFirst({ where: { documentId: doc.id, status: 'signed' }, orderBy: { signedAt: 'desc' } }) : null;
    const eSignature = signed?.signedAt ? { signerName: signed.signerName, signedAt: signed.signedAt, pdfHash: signed.pdfHash } : undefined;
    const billingAddressEffective = await effectiveBillingAddress(doc); // affichage / impression (c/o syndic inclus)
    const intervention = await interventionInfo(doc); // ACP : bloc « Intervention » exigé par les syndics, et ce qui manque
    res.json({ document: { ...doc, billingAddressEffective, intervention, hasBankMatch: payments.length > 0, payments, billing, margin, eSignature }, company });
  }),
);

/** PDF TrustUp d'origine (import). Authentifié, streamé inline. */
documentsRouter.get(
  '/:id/original.pdf',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const doc = await prisma.document.findUnique({ where: { id: req.params.id }, select: { originalPdf: true, number: true } });
    if (!doc?.originalPdf) throw new HttpError(404, 'Pas de PDF d’origine pour ce document');
    const safe = path.basename(doc.originalPdf);
    const file = path.join(PDF_DIR, safe);
    if (!existsSync(file)) throw new HttpError(404, 'Fichier PDF introuvable sur le serveur');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${doc.number ?? safe}.pdf"`);
    createReadStream(file).pipe(res);
  }),
);

/** Remplace le PDF d'origine d'un document (import) par un fichier corrigé. L'ancien fichier reste sur disque. */
documentsRouter.post(
  '/:id/original.pdf',
  requireAuth(...OFFICE),
  upload.single('file'),
  asyncHandler(async (req, res) => {
    const doc = await prisma.document.findUnique({ where: { id: req.params.id }, select: { id: true, number: true, originalPdf: true } });
    if (!doc) throw new HttpError(404, 'Document introuvable');
    if (!req.file) throw new HttpError(422, 'Aucun fichier');
    if (req.file.mimetype !== 'application/pdf') throw new HttpError(422, 'Un PDF est attendu');
    if (!existsSync(PDF_DIR)) mkdirSync(PDF_DIR, { recursive: true });
    const filename = `${nanoid(14)}.pdf`;
    writeFileSync(path.join(PDF_DIR, filename), req.file.buffer);
    await prisma.document.update({ where: { id: doc.id }, data: { originalPdf: filename } });
    await prisma.auditLog.create({
      data: { actorId: req.user!.id, action: 'replace_original_pdf', entity: 'document', entityId: doc.id, meta: { number: doc.number, previous: doc.originalPdf } },
    });
    res.json({ ok: true });
  }),
);

/** Retire le PDF joint : le document utilise alors le PDF créé par JJD. Le fichier reste sur disque. */
documentsRouter.delete(
  '/:id/original.pdf',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const doc = await prisma.document.findUnique({ where: { id: req.params.id }, select: { id: true, number: true, originalPdf: true } });
    if (!doc?.originalPdf) throw new HttpError(404, 'Pas de PDF joint pour ce document');
    await prisma.document.update({ where: { id: doc.id }, data: { originalPdf: null } });
    await prisma.auditLog.create({
      data: { actorId: req.user!.id, action: 'remove_original_pdf', entity: 'document', entityId: doc.id, meta: { number: doc.number, previous: doc.originalPdf } },
    });
    res.json({ ok: true });
  }),
);

/** PDF du document (généré à la volée pour les documents JJD natifs). Authentifié, streamé inline. */
documentsRouter.get(
  '/:id/pdf',
  requireAuth(...OFFICE, SALES),
  asyncHandler(async (req, res) => {
    const { buffer, filename } = await getDocPdfBuffer(req.params.id!);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    res.send(buffer);
  }),
);

documentsRouter.post(
  '/',
  requireAuth(...OFFICE, SALES),
  asyncHandler(async (req, res) => {
    const data = documentInput.parse(req.body);
    const seq = await nextCounter('doc:draft');
    const doc = await prisma.document.create({
      data: {
        kind: data.kind,
        direction: data.kind === 'credit_note' ? 'credit_note' : 'sale',
        draftRef: `BROUILLON-${seq}`,
        status: 'draft',
        worksiteId: data.worksiteId ?? null,
        contactId: data.contactId ?? null,
        title: data.title ?? null,
        intro: data.intro ?? null,
        terms: data.terms ?? null,
        issuedOn: data.issuedOn ?? null,
        dueOn: data.dueOn ?? null,
        validUntil: data.validUntil ?? null,
        note: data.note ?? null,
        parentId: data.parentId ?? null,
        customerRef: data.customerRef ?? null,
        poNumber: data.poNumber || null,
        source: 'manual',
        createdById: req.user!.id,
      },
    });
    if (data.lines.length) {
      await prisma.documentLine.createMany({ data: buildLineRows(doc.id, data.lines) });
      await refreshDocTotals(doc.id);
    }
    await prisma.auditLog.create({
      data: { actorId: req.user!.id, action: 'create', entity: 'document', entityId: doc.id, meta: { kind: doc.kind } },
    });
    const full = await prisma.document.findUnique({ where: { id: doc.id }, include: docInclude });
    res.status(201).json({ document: full });
  }),
);

documentsRouter.patch(
  '/:id',
  requireAuth(...OFFICE, SALES),
  asyncHandler(async (req, res) => {
    const existing = await prisma.document.findUnique({ where: { id: req.params.id } });
    if (!existing) throw new HttpError(404, 'Document introuvable');
    const data = documentInput.partial().parse(req.body);

    if (existing.lockedAt && data.kind) {
      throw new HttpError(409, 'Document émis : le type (devis/facture/NC) n’est plus modifiable.');
    }
    // Modification des lignes/montants après émission — normalement on passerait par une
    // note de crédit, mais autorisé pour l'instant (phase de test) ; tracé dans l'audit log
    // pour garder une trace de ce qui a changé après coup.
    if (existing.lockedAt && data.lines && (data.lines.length > 0 || (await prisma.documentLine.count({ where: { documentId: existing.id } })) > 0)) {
      await prisma.auditLog.create({
        data: {
          actorId: req.user!.id,
          action: 'edit_issued_lines',
          entity: 'document',
          entityId: existing.id,
          meta: { number: existing.number, previousTotalTtc: existing.totalTtc },
        },
      });
    }

    if (data.lines && existing.kind === 'quote' && (await prisma.progressStatement.count({ where: { quoteId: existing.id } })) > 0) {
      throw new HttpError(409, 'Des états d’avancement existent sur ce devis : ses lignes ne se modifient plus (créez un devis complémentaire).');
    }
    // Rattacher (ou détacher) une note de crédit à la facture qu'elle annule — après coup, pour les NC importées ou créées « libres ».
    let relinkParentId: string | null | undefined = undefined;
    if (data.parentId !== undefined && (data.parentId ?? null) !== (existing.parentId ?? null)) {
      if (existing.kind !== 'credit_note') throw new HttpError(422, 'Seule une note de crédit peut être rattachée à une facture.');
      if (data.parentId) {
        if (data.parentId === existing.id) throw new HttpError(422, 'Une note de crédit ne peut pas s’annuler elle-même.');
        const parent = await prisma.document.findUnique({ where: { id: data.parentId }, select: { id: true, kind: true, status: true, number: true } });
        if (!parent || (parent.kind !== 'invoice' && parent.kind !== 'deposit_invoice')) throw new HttpError(422, 'Il faut choisir une facture (ou une facture d’acompte).');
        if (parent.status === 'draft') throw new HttpError(422, 'Cette facture n’est pas encore émise.');
      }
      relinkParentId = data.parentId ?? null;
    }
    let depositPlan: unknown = undefined;
    if (data.depositPlan !== undefined) {
      const items = (data.depositPlan ?? []).map((i) => ({ id: i.id || planId(8), kind: i.kind, value: i.value, trigger: i.trigger, label: i.label?.trim() || null, invoiceId: i.invoiceId ?? null }));
      if (items.filter((i) => i.kind === 'pct').reduce((t, i) => t + i.value, 0) > 100.0001) throw new HttpError(422, 'Les acomptes dépassent 100 % du devis.');
      // on ne peut pas retirer une ligne déjà facturée
      const prev = Array.isArray(existing.depositPlan) ? (existing.depositPlan as { id?: string; invoiceId?: string | null }[]) : [];
      for (const p of prev) if (p.invoiceId && !items.some((i) => i.id === p.id)) throw new HttpError(409, 'Un acompte de l’échéancier est déjà facturé : il ne peut plus être retiré.');
      depositPlan = items.map((i) => { const p = prev.find((x) => x.id === i.id); return p?.invoiceId ? { ...i, invoiceId: p.invoiceId } : i; });
    }

    // Échéance repoussée dans le futur sur une facture déjà "en retard" : la repasse
    // sent/partial selon ce qui a déjà été payé (sinon elle resterait faussement en retard).
    const dueMovedToFuture = data.dueOn !== undefined && data.dueOn !== null && data.dueOn >= new Date();
    const revertOverdue = existing.status === 'overdue' && dueMovedToFuture;

    await prisma.document.update({
      where: { id: existing.id },
      data: {
        worksiteId: data.worksiteId === undefined ? undefined : data.worksiteId,
        contactId: data.contactId === undefined ? undefined : data.contactId,
        title: data.title ?? undefined,
        intro: data.intro ?? undefined,
        terms: data.terms ?? undefined,
        note: data.note ?? undefined,
        issuedOn: data.issuedOn ?? undefined,
        dueOn: data.dueOn ?? undefined,
        validUntil: data.validUntil ?? undefined,
        billingName: data.billingName === undefined ? undefined : data.billingName,
        billingVat: data.billingVat === undefined ? undefined : data.billingVat,
        billingAddress: data.billingAddress === undefined ? undefined : data.billingAddress,
        billingEmail: data.billingEmail === undefined ? undefined : data.billingEmail,
        customerRef: data.customerRef === undefined ? undefined : data.customerRef,
        poNumber: data.poNumber === undefined ? undefined : data.poNumber || null,
        paidAmount: data.paidAmount ?? undefined,
        depositPlan: depositPlan as never,
        retentionPct: data.retentionPct === undefined ? undefined : data.retentionPct,
        parentId: relinkParentId,
        status: revertOverdue ? (existing.paidAmount > 0 ? 'partial' : 'sent') : undefined,
      },
    });

    // Document importé (TrustUp) sans détail de lignes : ses montants sont stockés tels quels. Enregistrer l'en-tête
    // (chantier, client…) envoie une liste de lignes vide — la traiter reviendrait à recalculer les totaux à
    // partir de rien et les remettre à 0 (fait : 23 devis/factures remis à 0 le 05/10). On ne touche donc aux
    // lignes que si le document en avait déjà, ou si on en envoie réellement.
    const hadLines = data.lines ? await prisma.documentLine.count({ where: { documentId: existing.id } }) : 0;
    if (data.lines && (data.lines.length > 0 || hadLines > 0)) {
      await prisma.documentLine.deleteMany({ where: { documentId: existing.id } });
      if (data.lines.length) await prisma.documentLine.createMany({ data: buildLineRows(existing.id, data.lines) });
      await refreshDocTotals(existing.id);
    }
    if (existing.lockedAt) await syncLedgerEntryForDocument(existing.id);
    if (relinkParentId !== undefined) {
      await prisma.auditLog.create({ data: { actorId: req.user!.id, action: relinkParentId ? 'credit-note.link' : 'credit-note.unlink', entity: 'document', entityId: existing.id, meta: { number: existing.number, from: existing.parentId, to: relinkParentId } } });
      if (relinkParentId && existing.lockedAt) await applyCreditToParent(relinkParentId); // facture entièrement couverte → « créditée »
    }
    const full = await prisma.document.findUnique({ where: { id: existing.id }, include: docInclude });
    res.json({ document: full });
  }),
);

documentsRouter.delete(
  '/:id',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const doc = await prisma.document.findUnique({ where: { id: req.params.id } });
    if (!doc) throw new HttpError(404, 'Document introuvable');
    if (doc.lockedAt) throw new HttpError(409, 'Document émis : impossible à supprimer.');
    await prisma.documentLine.deleteMany({ where: { documentId: doc.id } });
    await prisma.document.delete({ where: { id: doc.id } });
    await prisma.auditLog.create({
      data: { actorId: req.user!.id, action: 'delete', entity: 'document', entityId: doc.id },
    });
    res.json({ ok: true });
  }),
);

documentsRouter.post(
  '/:id/issue',
  requireAuth(...OFFICE, SALES),
  asyncHandler(async (req, res) => {
    const body = req.body as { issuedOn?: string; dueDays?: number };
    const doc = await issueDocument(req.params.id as string, {
      issuedOn: body.issuedOn ? new Date(body.issuedOn) : undefined,
      dueDays: body.dueDays,
    });
    await prisma.auditLog.create({
      data: { actorId: req.user!.id, action: 'issue', entity: 'document', entityId: doc.id, meta: { number: doc.number } },
    });
    res.json({ document: doc });
  }),
);

/**
 * Duplication en brouillon (mêmes lignes), dans le MÊME type de document ou dans un autre : { kind: 'quote' | 'invoice' | 'deposit_invoice' | 'credit_note' }.
 * Une facture dupliquée en devis (ou l'inverse) donne un brouillon indépendant, sans lien avec l'original. Une note de crédit LIÉE à une facture émise
 * passe par « Note de crédit » sur la facture (montant, lien, plafond) : ici seulement une note de crédit libre.
 */
const duplicateInput = z.object({ kind: z.enum(['quote', 'invoice', 'deposit_invoice', 'credit_note']).optional() });
documentsRouter.post(
  '/:id/duplicate',
  requireAuth(...OFFICE, SALES),
  asyncHandler(async (req, res) => {
    const body = duplicateInput.parse(req.body ?? {});
    const src = await prisma.document.findUnique({ where: { id: req.params.id }, include: { lines: true } });
    if (!src) throw new HttpError(404, 'Document introuvable');
    const target = body.kind ?? src.kind;
    const changed = target !== src.kind;
    if (changed && src.direction === 'purchase') throw new HttpError(422, 'Une facture d’achat ne se transforme pas en document de vente.');
    if (target === 'credit_note' && changed && (src.kind === 'invoice' || src.kind === 'deposit_invoice') && src.number) {
      throw new HttpError(422, 'Pour une note de crédit sur une facture émise, utilisez « Note de crédit… » sur la facture : elle garde le lien avec la facture, le montant total ou partiel et le plafond.');
    }
    const LABEL: Record<string, string> = { quote: 'devis', invoice: 'facture', deposit_invoice: 'facture d’acompte', credit_note: 'note de crédit' };
    const seq = await nextCounter('doc:draft');
    const copy = await prisma.document.create({
      data: {
        kind: target,
        direction: target === 'credit_note' ? 'credit_note' : changed ? 'sale' : src.direction,
        draftRef: `BROUILLON-${seq}`,
        status: 'draft',
        worksiteId: src.worksiteId,
        contactId: src.contactId,
        title: src.title,
        // toute la fiche : textes (introduction, conditions, note), coordonnées de facturation et référence client suivent la copie
        intro: src.intro,
        terms: src.terms,
        note: changed ? [src.note, `Copie du ${LABEL[src.kind] ?? src.kind} ${src.number ?? src.draftRef ?? ''}`.trim()].filter(Boolean).join('\n') : src.note,
        customerRef: src.customerRef,
        poNumber: src.poNumber,
        billingName: src.billingName,
        billingVat: src.billingVat,
        billingAddress: src.billingAddress,
        billingEmail: src.billingEmail,
        vatRate: src.vatRate,
        source: 'manual',
        createdById: req.user!.id,
      },
    });
    // Document importé (PDF) sans détail de lignes mais avec un montant : on reporte ce budget sur une ligne unique
    // (comme l'éditeur), sinon la copie partirait à 0 €. Seulement si la TVA du total est un taux standard.
    let srcLines = src.lines;
    if (!srcLines.length && src.totalHt > 0) {
      const ratio = src.totalVat / src.totalHt;
      const stdRate = [0, 0.06, 0.12, 0.21].find((r) => Math.abs(r - ratio) < 0.003);
      if (stdRate !== undefined) {
        srcLines = [{ id: '', documentId: src.id, position: 0, kind: 'item', label: 'Reprise du montant importé', description: null, qty: 1, unit: 'forfait', unitPriceHt: src.totalHt, discountPct: 0, vatRate: stdRate, optional: false, costHt: null, totalHt: src.totalHt, priceItemId: null }];
      }
    }
    if (srcLines.length) {
      await prisma.documentLine.createMany({ data: cloneLineRows(copy.id, srcLines) });
      await refreshDocTotals(copy.id);
    }
    const full = await prisma.document.findUnique({ where: { id: copy.id }, include: docInclude });
    res.status(201).json({ document: full });
  }),
);

/**
 * Devis -> facture brouillon liée, en une ou plusieurs fois.
 *  - { depositPct } : facture d'ACOMPTE de ce pourcentage de ce qu'il RESTE à facturer sur le devis (1er acompte : % du devis ; suivants : % du solde restant).
 *  - sans pourcentage : facture complète ; si des factures ont déjà été faites sur ce devis, c'est le SOLDE : lignes du devis + une ligne négative par acompte déjà facturé.
 */
documentsRouter.post(
  '/:id/convert',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const src = await prisma.document.findUnique({ where: { id: req.params.id }, include: { lines: true } });
    if (!src) throw new HttpError(404, 'Document introuvable');
    if (src.kind !== 'quote') throw new HttpError(422, 'Seul un devis se convertit en facture');
    const billing = (await quoteBillings([src])).get(src.id)!;
    const planItemId = typeof req.body?.planId === 'string' ? req.body.planId : null;
    const plan = planItemId ? (await planRows(src)).rows.find((r) => r.id === planItemId) : undefined;
    if (planItemId && !plan) throw new HttpError(404, 'Acompte prévu introuvable sur ce devis.');
    if (plan?.invoiceId) throw new HttpError(422, 'Cet acompte est déjà facturé.');
    const depositPct = plan ? (plan.kind === 'pct' ? plan.value : src.totalHt > 0 ? (plan.amountHt / src.totalHt) * 100 : 0) : Number(req.body?.depositPct);
    const isDeposit = depositPct > 0 || (req.body?.kind as string) === 'deposit_invoice';
    if (isDeposit && !(depositPct > 0 && depositPct <= 100)) throw new HttpError(422, 'Choisissez un pourcentage d’acompte entre 1 et 100.');
    if (billing.invoices.length > 0 && billing.remainingHt <= 0.01) throw new HttpError(422, 'Ce devis est déjà entièrement facturé.');
    const target = isDeposit ? 'deposit_invoice' : 'invoice';
    const seq = await nextCounter('doc:draft');
    const inv = await prisma.document.create({
      data: {
        kind: target,
        direction: 'sale',
        draftRef: `BROUILLON-${seq}`,
        status: 'draft',
        worksiteId: src.worksiteId,
        contactId: src.contactId,
        title: src.title,
        terms: src.terms,
        customerRef: src.customerRef,
        poNumber: src.poNumber,
        parentId: src.id,
        source: 'manual',
        createdById: req.user!.id,
      },
    });
    const ref = src.number || src.draftRef;
    const eur = (n: number) => n.toLocaleString('fr-BE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    let lines;
    if (isDeposit) {
      // acompte PRÉVU au devis : % (ou montant) du devis ; acompte libre : % de ce qu'il reste à facturer
      const amount = plan ? plan.amountHt : Math.round(billing.remainingHt * (depositPct / 100) * 100) / 100;
      lines = cloneLineRows(inv.id, [{
        kind: 'item',
        label: plan
          ? `Acompte${plan.kind === 'pct' ? ` de ${plan.value} %` : ''} ${plan.trigger === 'custom' ? (plan.label ?? '') : (DEPOSIT_TRIGGERS as Record<string, string>)[plan.trigger] ?? ''}, sur base du devis ${ref}`.replace(/\s+/g, ' ')
          : `Facture d’acompte n° ${billing.invoices.filter((i) => i.kind === 'deposit_invoice').length + 1} de ${depositPct} %, sur base du devis ${ref}${billing.billedHt > 0.01 ? ` (solde restant : ${eur(billing.remainingHt)} € HT)` : ''}`,
        description: null, qty: 1, unit: 'forfait',
        unitPriceHt: amount,
        discountPct: 0, vatRate: src.vatRate ?? 0.21, priceItemId: null,
      }]);
    } else {
      lines = cloneLineRows(inv.id, [
        ...src.lines.filter((l) => !l.optional),
        ...billing.invoices.filter((i) => i.netHt > 0.005).map((i) => ({
          kind: 'item' as const, label: `${i.kind === 'deposit_invoice' ? 'Acompte déjà facturé' : 'Déjà facturé'} (${i.number ?? i.draftRef})`, description: null, qty: 1, unit: 'forfait',
          unitPriceHt: -i.netHt, discountPct: 0, vatRate: i.vatRate ?? src.vatRate ?? 0.21, priceItemId: null,
        })),
      ] as typeof src.lines);
    }
    if (lines.length) {
      await prisma.documentLine.createMany({ data: lines });
      await refreshDocTotals(inv.id);
    }
    if (plan) {
      const items = (src.depositPlan as Record<string, unknown>[]).map((r) => (r.id === plan.id ? { ...r, invoiceId: inv.id } : r));
      await prisma.document.update({ where: { id: src.id }, data: { depositPlan: items as never } });
    }
    if (src.status === 'sent') {
      await prisma.document.update({ where: { id: src.id }, data: { status: 'accepted', acceptedOn: new Date() } });
      await refreshWorksiteStatus(src.worksiteId, 'document');
    }
    const full = await prisma.document.findUnique({ where: { id: inv.id }, include: docInclude });
    res.status(201).json({ document: full });
  }),
);

/**
 * Facture -> note de crédit liée. Sans corps : crédit TOTAL (ce qui reste à créditer), mêmes lignes, en brouillon à ajuster.
 * Avec { amountTtc } : crédit PARTIEL de ce montant (jamais au-delà du reste à créditer). { reason } : motif ajouté à la note.
 * { issue: true } : émet aussitôt la note de crédit (numéro NC…), ce qui passe la facture « créditée » si elle est intégralement créditée.
 */
const creditNoteInput = z.object({
  amountTtc: z.coerce.number().positive().optional(),
  reason: z.string().trim().max(500).optional(),
  issue: z.boolean().optional(),
});
documentsRouter.post(
  '/:id/credit-note',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const body = creditNoteInput.parse(req.body ?? {});
    const src = await prisma.document.findUnique({ where: { id: req.params.id }, include: { lines: true } });
    if (!src) throw new HttpError(404, 'Document introuvable');
    if (src.kind !== 'invoice' && src.kind !== 'deposit_invoice') throw new HttpError(422, 'Note de crédit sur une facture uniquement');
    if (!src.number) throw new HttpError(422, 'Émettez d’abord la facture : une note de crédit se fait sur une facture émise.');
    const already = await creditedTtc(src.id);
    const remaining = Math.round((Math.abs(src.totalTtc) - already) * 100) / 100;
    if (remaining <= 0.01) throw new HttpError(409, `La facture ${src.number} est déjà intégralement créditée.`);
    const amount = body.amountTtc != null ? Math.round(body.amountTtc * 100) / 100 : remaining;
    if (amount > remaining + 0.005) {
      throw new HttpError(422, `Montant trop élevé : il ne reste que ${remaining.toFixed(2).replace('.', ',')} € à créditer sur ${src.number}.`);
    }
    const full = Math.abs(amount - Math.abs(src.totalTtc)) < 0.005;
    // facture importée sans détail de lignes : on retrouve son taux de TVA unique depuis ses totaux
    const effRate = src.vatRate ?? (src.lines.length === 0 && src.totalHt > 0 ? Math.round((src.totalVat / src.totalHt) * 100) / 100 : null);
    if (!src.lines.length && effRate == null) throw new HttpError(422, `La facture ${src.number} n’a ni lignes ni montant HT : impossible d’en déduire une note de crédit.`);
    const seq = await nextCounter('doc:draft');
    const cn = await prisma.document.create({
      data: {
        kind: 'credit_note', direction: 'credit_note', draftRef: `BROUILLON-${seq}`,
        status: 'draft', worksiteId: src.worksiteId, contactId: src.contactId,
        title: src.title, parentId: src.id,
        customerRef: src.customerRef, poNumber: src.poNumber,
        note: `Note de crédit${full ? '' : ' partielle'} sur facture ${src.number}${body.reason ? ` — ${body.reason}` : ''}`,
        source: 'manual', createdById: req.user!.id,
      },
    });
    if (full && src.lines.length) {
      await prisma.documentLine.createMany({ data: cloneLineRows(cn.id, src.lines) });
    } else {
      await prisma.documentLine.createMany({
        data: partialCreditLines(
          cn.id,
          { totalTtc: Math.abs(src.totalTtc), vatRate: effRate, lines: src.lines },
          amount,
          `Note de crédit${full ? '' : ' partielle'} sur facture ${src.number}${body.reason ? ` — ${body.reason}` : ''}`,
        ),
      });
    }
    await refreshDocTotals(cn.id);
    await prisma.auditLog.create({ data: { actorId: req.user!.id, action: 'credit-note', entity: 'document', entityId: cn.id, meta: { parent: src.number, amountTtc: amount } } });
    if (body.issue) await issueDocument(cn.id);
    const out = await prisma.document.findUnique({ where: { id: cn.id }, include: docInclude });
    res.status(201).json({ document: out });
  }),
);

/**
 * Facture HISTORIQUE (écriture du grand livre issue de l'Excel, sans document dans l'appli) -> document « facture » émis, avec le
 * même numéro et les mêmes montants, adoptant l'écriture (aucun doublon au grand livre). Sert surtout à pouvoir faire une note
 * de crédit dessus. Idempotent : si le document existe déjà on le renvoie.
 */
documentsRouter.post(
  '/from-ledger/:ledgerId',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const e = await prisma.ledgerEntry.findUnique({ where: { id: req.params.ledgerId } });
    if (!e || e.direction !== 'sale') throw new HttpError(404, 'Facture de vente introuvable au grand livre');
    if (e.documentId) {
      res.json({ document: await prisma.document.findUnique({ where: { id: e.documentId }, include: docInclude }) });
      return;
    }
    if (!e.docNumber) throw new HttpError(422, 'Cette écriture n’a pas de numéro de facture.');
    const clash = await prisma.document.findFirst({ where: { kind: { in: ['invoice', 'deposit_invoice'] }, number: e.docNumber } });
    if (clash) throw new HttpError(409, `Le numéro ${e.docNumber} existe déjà dans l’appli : utilisez cette facture.`);
    const ttc = e.ttc ?? e.ht + (e.vatDue ?? 0);
    const vatRate = e.ht > 0 ? Math.max(0, Math.round(((ttc - e.ht) / e.ht) * 100) / 100) : 0;
    const paid = e.paymentStatus === 'Payé';
    const issuedOn = e.date ?? new Date();
    const doc = await prisma.document.create({
      data: {
        kind: 'invoice', direction: 'sale', number: e.docNumber, status: paid ? 'paid' : 'sent',
        worksiteId: e.worksiteId, contactId: e.contactId, title: `Facture ${e.docNumber}`, issuedOn, lockedAt: issuedOn,
        source: 'legacy', createdById: req.user!.id,
      },
    });
    await prisma.documentLine.createMany({
      data: buildLineRows(doc.id, [{ kind: 'item', label: `Facture ${e.docNumber}`, description: null, qty: 1, unit: 'forfait', unitPriceHt: e.ht, discountPct: 0, vatRate, priceItemId: null }]),
    });
    const totals = await refreshDocTotals(doc.id);
    if (paid) await prisma.document.update({ where: { id: doc.id }, data: { paidAmount: totals.totalTtc, paidOn: e.paidOn ?? issuedOn } });
    await prisma.ledgerEntry.update({ where: { id: e.id }, data: { documentId: doc.id } }); // adopte l'écriture : pas de doublon
    await prisma.auditLog.create({ data: { actorId: req.user!.id, action: 'from-ledger', entity: 'document', entityId: doc.id, meta: { number: doc.number } } });
    res.status(201).json({ document: await prisma.document.findUnique({ where: { id: doc.id }, include: docInclude }) });
  }),
);

documentsRouter.post(
  '/:id/mark-paid',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const doc = await prisma.document.findUnique({ where: { id: req.params.id } });
    if (!doc) throw new HttpError(404, 'Document introuvable');
    const amount = typeof req.body?.amount === 'number' ? req.body.amount : doc.totalTtc;
    const paidOn = req.body?.paidOn ? new Date(req.body.paidOn) : new Date();
    const paidAmount = Math.round((doc.paidAmount + amount) * 100) / 100;
    const status = paidAmount + (await creditedTtc(doc.id)) + PAYMENT_TOLERANCE >= doc.totalTtc ? 'paid' : 'partial'; // le crédit déjà émis se déduit du reste à payer
    const updated = await prisma.document.update({
      where: { id: doc.id },
      data: { paidAmount, paidOn: status === 'paid' ? paidOn : doc.paidOn, status },
      include: docInclude,
    });
    await syncLedgerEntryForDocument(doc.id);
    res.json({ document: updated });
  }),
);

documentsRouter.post(
  '/:id/status',
  requireAuth(...OFFICE, SALES),
  asyncHandler(async (req, res) => {
    const { status, reason } = req.body as { status: string; reason?: string };
    const doc = await prisma.document.findUnique({ where: { id: req.params.id } });
    if (!doc) throw new HttpError(404, 'Document introuvable');
    const updated = await prisma.document.update({
      where: { id: doc.id },
      data: {
        status,
        acceptedOn: status === 'accepted' ? new Date() : doc.acceptedOn,
        declinedReason: status === 'declined' ? (reason ?? null) : doc.declinedReason,
      },
      include: docInclude,
    });
    await refreshWorksiteStatus(updated.worksiteId, 'document'); // devis accepté / refusé : le chantier avance (ou est refusé)
    res.json({ document: updated });
  }),
);

/** Crée une tâche par ligne de devis sélectionnée — jamais automatique (cf. l'assistant IA :
 *  tout ce qui est généré reste une proposition explicite, pas une action déclenchée seule
 *  à l'acceptation du devis). */
documentsRouter.post(
  '/:id/tasks-from-lines',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const { lineIds, assigneeIds } = req.body as { lineIds: string[]; assigneeIds?: string[] };
    const doc = await prisma.document.findUnique({ where: { id: req.params.id }, include: { lines: true } });
    if (!doc) throw new HttpError(404, 'Document introuvable');
    if (!doc.worksiteId) throw new HttpError(422, "Ce devis n'est pas lié à un chantier — impossible d'y créer des tâches.");
    const ordered = [...doc.lines].sort((a, b) => a.position - b.position);
    const lines = ordered.filter((l) => l.kind === 'item' && lineIds.includes(l.id));
    if (!lines.length) throw new HttpError(422, 'Aucune ligne sélectionnée.');

    // phase = section du devis qui précède la ligne (créée si besoin) ; les tâches déjà créées depuis ce devis sont complétées, pas dupliquées
    let section: string | null = null;
    const sectionOf = new Map<string, string | null>();
    for (const l of ordered) { if (l.kind === 'section') section = l.label.trim(); else sectionOf.set(l.id, section); }
    const count = await prisma.worksiteTask.count({ where: { worksiteId: doc.worksiteId } });
    const phases = new Map((await prisma.worksiteTaskPhase.findMany({ where: { worksiteId: doc.worksiteId } })).map((p) => [p.name, p.id]));
    const tasks = [];
    let created = 0, updated = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const points = descriptionPoints(line.description);
      const checklist = points.length ? points.map((label) => ({ label, done: false })) : undefined;
      const phaseName = sectionOf.get(line.id) ?? null;
      let phaseId: string | undefined;
      if (phaseName) {
        phaseId = phases.get(phaseName);
        if (!phaseId) { phaseId = (await prisma.worksiteTaskPhase.create({ data: { worksiteId: doc.worksiteId, name: phaseName, position: phases.size } })).id; phases.set(phaseName, phaseId); }
      }
      const existing = await prisma.worksiteTask.findFirst({ where: { worksiteId: doc.worksiteId, source: 'quote', title: line.label } });
      if (existing) {
        const patch: Record<string, unknown> = {};
        if (checklist && (!Array.isArray(existing.checklist) || existing.checklist.length === 0)) patch.checklist = checklist;
        if (phaseId && !existing.phaseId) patch.phaseId = phaseId;
        if (Object.keys(patch).length) {
          const t = await prisma.worksiteTask.update({ where: { id: existing.id }, data: patch, include: taskInclude });
          tasks.push(serializeTask(t)); updated++;
        }
        continue;
      }
      const task = await prisma.worksiteTask.create({
        data: {
          worksiteId: doc.worksiteId,
          title: line.label,
          position: count + i,
          source: 'quote',
          createdById: req.user!.id,
          ...(checklist ? { checklist } : {}),
          ...(phaseId ? { phaseId } : {}),
          assignees: { create: (assigneeIds ?? []).map((personId) => ({ personId })) },
        },
        include: taskInclude,
      });
      tasks.push(serializeTask(task)); created++;
    }
    res.status(201).json({ tasks, created, updated });
  }),
);

/**
 * Enregistrement d'un envoi effectué hors JJD. Aucun transport n'est simulé.
 * Peppol reste bloqué tant qu'un connecteur validé n'est pas installé.
 */
documentsRouter.post(
  '/:id/send',
  requireAuth(...OFFICE, SALES),
  asyncHandler(async (req, res) => {
    // Peppol : transmission réelle via le point d'accès (échoue sans rien marquer si la clé n'est pas installée ou si Peppol refuse)
    if (req.body?.peppol === true) { res.json(await sendViaPeppol(req.params.id!, req.user!.id)); return; }
    validateExternalDeliveryRequest(req.body);
    let doc = await prisma.document.findUnique({ where: { id: req.params.id } });
    if (!doc) throw new HttpError(404, 'Document introuvable');
    const delivery = externalDeliveryState(doc);
    if (delivery.alreadyRecorded) return res.json({ document: doc, note: 'L’envoi est déjà enregistré.' });
    const updated = await prisma.document.update({
      where: { id: doc.id },
      data: {
        status: delivery.status,
        sentAt: new Date(),
      },
      include: docInclude,
    });
    await prisma.auditLog.create({
      data: { actorId: req.user!.id, action: 'send', entity: 'document', entityId: doc.id, meta: { channel: 'external', confirmedExternal: true } },
    });
    if (doc.kind === 'quote') { await refreshWorksiteStatus(updated.worksiteId, 'document'); await syncCrmFromWorksite(updated.worksiteId); } // devis envoyé → chantier « Devis envoyé » + carte pipeline
    res.json({
      document: updated,
      note: `${DOC_KIND_LABEL[doc.kind]} : envoi externe enregistré. Aucun document transmis par JJD.`,
    });
  }),
);

/** Destinataire, objet et texte proposés pour l'envoi par e-mail. */
documentsRouter.get(
  '/:id/email/defaults',
  requireAuth(...OFFICE, SALES),
  asyncHandler(async (req, res) => {
    const doc = await prisma.document.findUnique({ where: { id: req.params.id }, include: docInclude });
    if (!doc) throw new HttpError(404, 'Document introuvable');
    res.json(defaultEmail(doc, await getCompany()));
  }),
);

/**
 * Envoi par e-mail du PDF (devis, facture, acompte, note de crédit) depuis la boîte JJD.
 * Réel ou rien : si le serveur SMTP refuse, le document n'est PAS marqué envoyé. Le document doit être émis.
 */
async function sendDocumentEmail(docId: string, input: z.infer<typeof emailInput>, actorId: string | null) {
  if (!emailConfigured()) throw new HttpError(503, 'Envoi par e-mail non configuré : le serveur d’envoi de la boîte JJD n’est pas encore branché.');
  const doc = await prisma.document.findUnique({ where: { id: docId } });
  if (!doc) throw new HttpError(404, 'Document introuvable');
  const delivery = externalDeliveryState(doc);
  const pdf = await getDocPdfBuffer(doc.id);
  if (input.sign && doc.kind !== 'quote') throw new HttpError(422, 'La signature en ligne ne concerne que les devis.');
  // signature en ligne : le PDF envoyé est figé et un lien personnel est ajouté au message
  const sig = input.sign ? await createSignatureRequest(doc.id, actorId ?? '', pdf, input.to) : null;
  try {
    // facture ACP : rapport(s) d'intervention signé(s) de la période joints (demandé par les syndics pour valider la facture)
    const acp = doc.kind !== 'quote' && doc.contactId ? (await prisma.contact.findUnique({ where: { id: doc.contactId }, select: { kind: true } }))?.kind === 'acp' : false;
    const reports = acp ? await Promise.all((await signedReportsForDocument(doc)).map((id) => renderReportPdf(id).catch(() => null))) : [];
    await sendEmailWithPdf(sig ? { ...input, message: input.message + signLinkBlock(sig.url, sig.expiresAt) } : input, pdf, false, reports.filter((r): r is { buffer: Buffer; filename: string } => !!r));
  } catch (e) {
    if (sig) await revokeSignature(sig.request.id); // l'e-mail n'est pas parti : le lien ne doit pas rester actif
    throw e;
  }
  const updated = await prisma.document.update({
    where: { id: doc.id },
    data: delivery.alreadyRecorded ? {} : { status: delivery.status, sentAt: new Date() },
    include: docInclude,
  });
  await prisma.auditLog.create({ data: { actorId, action: 'send', entity: 'document', entityId: doc.id, meta: { channel: 'email', to: input.to, signature: sig ? sig.request.id : undefined } } });
  if (doc.kind === 'quote') { await refreshWorksiteStatus(updated.worksiteId, 'document'); await syncCrmFromWorksite(updated.worksiteId); } // devis envoyé → chantier « Devis envoyé » + carte pipeline
  return { document: updated, note: `${DOC_KIND_LABEL[doc.kind] ?? 'Document'} envoyé par e-mail à ${input.to.join(', ')}${sig ? ', avec un lien de signature en ligne (valable 30 jours)' : ''}.` };
}

documentsRouter.post(
  '/:id/email',
  requireAuth(...OFFICE, SALES),
  asyncHandler(async (req, res) => {
    res.json(await sendDocumentEmail(req.params.id as string, emailInput.parse(req.body), req.user!.id));
  }),
);

/** « Envoyer plus tard » : programme l'envoi (le PDF est généré au moment de l'envoi, document émis obligatoire). */
documentsRouter.post(
  '/:id/email/schedule',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const { sendAt, ...rest } = z.object({ sendAt: z.coerce.date() }).passthrough().parse(req.body);
    const input = emailInput.parse(rest);
    if (sendAt.getTime() < Date.now() + 60_000) throw new HttpError(422, 'Choisissez une date et une heure dans le futur.');
    if (sendAt.getTime() > Date.now() + 90 * 86_400_000) throw new HttpError(422, 'Programmation limitée à 90 jours.');
    const doc = await prisma.document.findUnique({ where: { id: req.params.id }, select: { id: true, lockedAt: true } });
    if (!doc) throw new HttpError(404, 'Document introuvable');
    if (!doc.lockedAt) throw new HttpError(422, 'Émettez d’abord le document pour pouvoir l’envoyer.');
    const item = await prisma.scheduledEmail.create({ data: { documentId: doc.id, payload: input as never, sendAt, createdById: req.user!.id } });
    await prisma.auditLog.create({ data: { actorId: req.user!.id, action: 'send.schedule', entity: 'document', entityId: doc.id, meta: { to: input.to, sendAt: sendAt.toISOString() } } });
    res.status(201).json({ item });
  }),
);
documentsRouter.get(
  '/:id/email/scheduled',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    res.json({ items: await prisma.scheduledEmail.findMany({ where: { documentId: req.params.id, status: { in: ['pending', 'failed'] } }, orderBy: { sendAt: 'asc' } }) });
  }),
);
documentsRouter.delete(
  '/:id/email/scheduled/:sid',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const r = await prisma.scheduledEmail.updateMany({ where: { id: req.params.sid, documentId: req.params.id, status: { in: ['pending', 'failed'] } }, data: { status: 'cancelled' } });
    if (!r.count) throw new HttpError(404, 'Envoi programmé introuvable');
    res.json({ ok: true });
  }),
);

/** Envoie les e-mails programmés arrivés à échéance (appelé toutes les 5 minutes). Un envoi raté n'est pas retenté. */
export async function runScheduledEmails(now = new Date()): Promise<number> {
  const due = await prisma.scheduledEmail.findMany({ where: { status: 'pending', sendAt: { lte: now } }, orderBy: { sendAt: 'asc' }, take: 20 });
  let sent = 0;
  for (const it of due) {
    const claimed = await prisma.scheduledEmail.updateMany({ where: { id: it.id, status: 'pending' }, data: { status: 'sent', sentAt: new Date() } });
    if (!claimed.count) continue;
    try {
      await sendDocumentEmail(it.documentId, emailInput.parse(it.payload), it.createdById);
      sent++;
    } catch (e) {
      await prisma.scheduledEmail.update({ where: { id: it.id }, data: { status: 'failed', sentAt: null, error: (e as Error).message.slice(0, 300) } });
    }
  }
  return sent;
}

/** Relit le statut de livraison Peppol d'un document déjà transmis. */
documentsRouter.post(
  '/:id/peppol/refresh',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const r = await refreshPeppolStatus(req.params.id!);
    const document = await prisma.document.findUnique({ where: { id: req.params.id }, include: docInclude });
    res.json({ document, peppol: r });
  }),
);

/* --------------------------------------------------------- Bibliothèque prix */

export const priceItemsRouter = Router();

priceItemsRouter.get(
  '/',
  requireAuth(...OFFICE, SALES),
  asyncHandler(async (req, res) => {
    const { q: qRaw, category } = req.query as Record<string, string>;
    const q = qRaw?.toLowerCase();
    const where: Record<string, unknown> = { active: true };
    if (category) where.category = category;
    if (q) where.OR = [{ label: { contains: q, ...insensitive } }, { ref: { contains: q, ...insensitive } }, { description: { contains: q, ...insensitive } }];
    const items = await prisma.priceItem.findMany({ where, orderBy: [{ category: 'asc' }, { label: 'asc' }], take: 500 });
    const categories = [...new Set(items.map((i) => i.category).filter(Boolean))];
    res.json({ items, categories });
  }),
);

priceItemsRouter.post(
  '/',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const data = priceItemInput.parse(req.body);
    const item = await prisma.priceItem.create({ data: { ...data, source: 'manual' } });
    res.status(201).json({ item });
  }),
);

priceItemsRouter.patch(
  '/:id',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const data = priceItemInput.partial().parse(req.body);
    const item = await prisma.priceItem.update({ where: { id: req.params.id }, data });
    res.json({ item });
  }),
);

priceItemsRouter.delete(
  '/:id',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    await prisma.priceItem.update({ where: { id: req.params.id }, data: { active: false } });
    res.json({ ok: true });
  }),
);

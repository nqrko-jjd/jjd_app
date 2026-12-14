/**
 * Campagnes e-mail — préparation SEULEMENT : brouillons, audience simulée, contenu, aperçus et contrôles.
 * Ce routeur n'a aucune route d'envoi, de planification ou de mise en file, et n'appelle aucun prestataire :
 * l'activation de l'envoi fera l'objet d'un lot séparé, autorisé à part.
 */
import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '../db.js';
import { asyncHandler, HttpError } from '../lib/http.js';
import { requireAuth, OFFICE, SALES } from '../lib/auth.js';
import { prospectWhere } from './prospects.js';
import { resolveAudience, normEmail, type AudienceContact, type AudienceResult } from '../lib/campaign-audience.js';
import { TEMPLATES, VARIABLES, renderEmail, checkCampaign, type CampaignContent, type Lang, type LangContent } from '../lib/campaign-render.js';
import { blockSchema, designSchema, sanitizeBlocks, contentToBlocks, type Block } from '../lib/mail-blocks.js';
import multer from 'multer';
import sharp from 'sharp';
import { nanoid } from 'nanoid';
import path from 'node:path';
import { mkdirSync, existsSync, readdirSync, statSync } from 'node:fs';
import { UPLOADS_DIR } from '../lib/media.js';
import { env } from '../env.js';

export const campaignsRouter = Router();
const CAN = [...OFFICE, SALES] as const;
const LANGS = ['fr', 'nl', 'en'] as const;

const audienceSchema = z.object({
  mode: z.enum(['none', 'ids', 'filters', 'segment']), // none : brouillon de mail sans destinataires (choisis plus tard)
  ids: z.array(z.string()).max(5000).optional(),
  filters: z.string().max(2000).optional(), // la query string de la liste Prospects
  segmentId: z.string().optional(),
  include: z.enum(['all', 'generic', 'people']).default('all'),
});
type Audience = z.infer<typeof audienceSchema>;
const langContent = z.object({
  subject: z.string().max(300), preheader: z.string().max(300), heading: z.string().max(300), intro: z.string().max(500),
  paragraphs: z.array(z.string().max(3000)).max(20), bullets: z.array(z.string().max(1000)).max(20),
  ctaLabel: z.string().max(120), ctaUrl: z.string().max(500), closing: z.string().max(3000),
  blocks: z.array(blockSchema).max(80).optional(), design: designSchema.optional(),
});

/** Chaque version de langue a ses blocs (convertis depuis l'ancien formulaire au besoin), nettoyés. */
function withBlocks(content: CampaignContent): CampaignContent {
  return Object.fromEntries(Object.entries(content).map(([l, c]) => [l, c ? { ...c, blocks: sanitizeBlocks(c.blocks?.length ? (c.blocks as Block[]) : contentToBlocks(c)) } : c])) as CampaignContent;
}

/** Fiches de l'audience (ids cochés, filtres de la liste, ou segment sauvegardé). */
async function loadAudience(a: Audience, userId: string): Promise<AudienceContact[]> {
  if (a.mode === 'none') return [];
  let where: Prisma.ContactWhereInput;
  if (a.mode === 'ids') where = { id: { in: a.ids ?? [] } };
  else {
    let qs = a.filters ?? '';
    if (a.mode === 'segment') {
      const seg = a.segmentId ? await prisma.marketingSegment.findUnique({ where: { id: a.segmentId } }) : null;
      if (!seg) throw new HttpError(404, 'Segment introuvable.');
      qs = new URLSearchParams(seg.filters as Record<string, string>).toString();
    }
    const q = Object.fromEntries(new URLSearchParams(qs)) as Record<string, string>;
    delete q.page; delete q.pageSize; delete q.sort;
    where = prospectWhere(q, userId);
  }
  const rows = await prisma.contact.findMany({
    where, take: 5000, orderBy: { name: 'asc' },
    select: {
      id: true, name: true, type: true, kind: true, email: true,
      crmProfile: { select: { language: true, status: true, doNotContact: true, legalBasis: true, emailKind: true, consentAt: true } },
      contactPersons: { orderBy: { position: 'asc' }, select: { id: true, name: true, role: true, email: true } },
    },
  });
  return rows.map((r) => ({ id: r.id, name: r.name, type: r.type, kind: r.kind, email: r.email, profile: r.crmProfile, persons: r.contactPersons }));
}

async function simulate(a: Audience, userId: string): Promise<AudienceResult> {
  const contacts = await loadAudience(a, userId);
  const emails = contacts.flatMap((c) => [c.email, ...c.persons.map((p) => p.email)]).map(normEmail).filter(Boolean);
  const opt = await prisma.marketingOptOut.findMany({ where: { email: { in: [...new Set(emails)] } }, select: { email: true, reason: true } });
  return resolveAudience(contacts, {
    include: a.include,
    optedOut: new Set(opt.filter((o) => o.reason !== 'bounce').map((o) => o.email)),
    rejected: new Set(opt.filter((o) => o.reason === 'bounce').map((o) => o.email)),
  });
}

/** Un commercial ne touche qu'à ses brouillons ; le bureau et la direction à tous. */
async function getOwned(id: string, user: { id: string; role: string }) {
  const c = await prisma.marketingCampaign.findUnique({ where: { id } });
  if (!c) throw new HttpError(404, 'Campagne introuvable.');
  if (user.role === 'sales' && c.createdById !== user.id) throw new HttpError(403, 'Ce brouillon appartient à un autre commercial.');
  return c;
}

async function salesContext(userId: string | null) {
  if (!userId) return {};
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, person: { select: { displayName: true, firstName: true, lastName: true, phone: true, email: true } } } });
  const p = u?.person;
  return { salesName: p?.displayName ?? ([p?.firstName, p?.lastName].filter(Boolean).join(' ') || null), salesPhone: p?.phone ?? null, salesEmail: p?.email ?? u?.email ?? null };
}

/* ------------------------------------------------------------------ modèles, segments */

campaignsRouter.get('/templates', requireAuth(...CAN), (_req, res) => {
  res.json({
    templates: Object.entries(TEMPLATES).map(([key, t]) => ({ key, label: t.label, languages: Object.keys(t.content), content: withBlocks(t.content) })),
    variables: VARIABLES.map((v) => ({ key: v.key, label: v.label, fallback: v.fallback.fr })),
  });
});

campaignsRouter.get('/segments', requireAuth(...CAN), asyncHandler(async (_req, res) => {
  res.json({ items: await prisma.marketingSegment.findMany({ orderBy: { name: 'asc' } }) });
}));
campaignsRouter.post('/segments', requireAuth(...CAN), asyncHandler(async (req, res) => {
  const d = z.object({ name: z.string().trim().min(2).max(120), filters: z.record(z.string(), z.string()) }).parse(req.body);
  const filters = Object.fromEntries(Object.entries(d.filters).filter(([k, v]) => v && !['page', 'pageSize', 'sort'].includes(k)));
  res.status(201).json({ segment: await prisma.marketingSegment.create({ data: { name: d.name, filters, createdById: req.user!.id } }) });
}));
campaignsRouter.delete('/segments/:id', requireAuth(...CAN), asyncHandler(async (req, res) => {
  const s = await prisma.marketingSegment.findUnique({ where: { id: req.params.id } });
  if (!s) throw new HttpError(404, 'Segment introuvable.');
  if (req.user!.role === 'sales' && s.createdById !== req.user!.id) throw new HttpError(403, 'Segment d’un autre commercial.');
  await prisma.marketingSegment.delete({ where: { id: s.id } });
  res.json({ ok: true });
}));

/** Simulation d'audience (rien n'est enregistré) : recalculée à chaque appel, donc à jour des statuts. */
campaignsRouter.post('/audience', requireAuth(...CAN), asyncHandler(async (req, res) => {
  res.json(await simulate(audienceSchema.parse(req.body), req.user!.id));
}));

/* ------------------------------------------------------------------ brouillons */

campaignsRouter.get('/', requireAuth(...CAN), asyncHandler(async (req, res) => {
  const items = await prisma.marketingCampaign.findMany({
    where: req.user!.role === 'sales' ? { createdById: req.user!.id } : {},
    orderBy: { updatedAt: 'desc' }, take: 200,
    select: { id: true, name: true, status: true, languages: true, updatedAt: true, createdById: true, audience: true },
  });
  res.json({ items });
}));

campaignsRouter.post('/', requireAuth(...CAN), asyncHandler(async (req, res) => {
  const d = z.object({
    clientKey: z.string().min(8).max(80),
    name: z.string().trim().max(160).default(''),
    audience: audienceSchema,
    templateKey: z.string().default('syndics_presentation'),
    languages: z.array(z.enum(LANGS)).max(3).optional(), // langues voulues quand il n'y a pas encore d'audience
    ownerId: z.string().optional(), // bureau / direction : brouillon préparé pour un commercial (il le voit dans sa liste)
  }).parse(req.body);
  const ownerId = d.ownerId && req.user!.role !== 'sales' ? d.ownerId : req.user!.id;
  // idempotence : un double envoi du même formulaire rend le brouillon déjà créé
  const prev = await prisma.marketingCampaign.findUnique({ where: { clientKey: d.clientKey } });
  if (prev) { res.json({ campaign: { id: prev.id }, existing: true }); return; }
  const tpl = TEMPLATES[d.templateKey];
  if (!tpl) throw new HttpError(422, 'Modèle inconnu.');
  const sim = await simulate(d.audience, req.user!.id);
  const languages = (LANGS.filter((l) => sim.counts.byLanguage[l] || d.languages?.includes(l)) as Lang[]);
  if (!languages.length) languages.push('fr');
  const c = await prisma.marketingCampaign.create({
    data: {
      clientKey: d.clientKey, name: d.name || tpl.label, audience: d.audience, templateKey: d.templateKey, senderEmail: 'commercial@jjd-consult.be', // boîte des commerciaux : les prospects y répondent directement
      languages, content: withBlocks(Object.fromEntries(languages.map((l) => [l, tpl.content[l]])) as CampaignContent) as unknown as Prisma.InputJsonValue,
      createdById: ownerId, updatedById: req.user!.id,
    },
  });
  await prisma.auditLog.create({ data: { actorId: req.user!.id, action: 'campaign_draft_created', entity: 'marketingCampaign', entityId: c.id } });
  res.status(201).json({ campaign: { id: c.id } });
}));

/* ------------------------------------------------------------ images des mails */
// Les images d'un mail doivent être publiques (la messagerie du destinataire les télécharge) et en JPEG/PNG :
// Outlook n'affiche pas le WebP. Largeur max 1200 px (affichées à 600 px, nettes sur écran haute densité).
const imgUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 12 * 1024 * 1024 } });
const MAIL_DIR = 'mail';
const absUrl = (rel: string) => `${env.webUrl.replace(/\/$/, '')}${rel}`;

campaignsRouter.post('/images', requireAuth(...CAN), imgUpload.single('file'), asyncHandler(async (req, res) => {
  if (!req.file) throw new HttpError(422, 'Aucun fichier reçu.');
  if (!/^image\/(jpeg|png|webp|gif|heic|heif)$/i.test(req.file.mimetype)) throw new HttpError(422, 'Format non pris en charge : JPEG, PNG, WebP ou GIF.');
  const now = new Date();
  const rel = path.join(MAIL_DIR, String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'));
  const dir = path.join(UPLOADS_DIR, rel);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const img = sharp(req.file.buffer, { failOn: 'none', animated: false }).rotate();
  const meta = await img.metadata();
  const png = !!meta.hasAlpha;
  const id = nanoid(14);
  const name = `${id}.${png ? 'png' : 'jpg'}`;
  const resized = img.resize({ width: 1200, withoutEnlargement: true });
  const info = await (png ? resized.png({ compressionLevel: 9 }) : resized.jpeg({ quality: 84, mozjpeg: true })).toFile(path.join(dir, name));
  const url = `/uploads/${rel.replace(/\\/g, '/')}/${name}`;
  res.status(201).json({ url: absUrl(url), width: info.width, height: info.height });
}));

/** Bibliothèque : les images déjà envoyées pour les mails (les plus récentes d'abord). */
campaignsRouter.get('/images', requireAuth(...CAN), asyncHandler(async (_req, res) => {
  const root = path.join(UPLOADS_DIR, MAIL_DIR);
  const items: { url: string; at: number }[] = [];
  const walk = (d: string, depth: number) => {
    if (!existsSync(d) || depth > 3) return;
    for (const f of readdirSync(d)) {
      const p = path.join(d, f); const st = statSync(p);
      if (st.isDirectory()) walk(p, depth + 1);
      else if (/\.(jpe?g|png)$/i.test(f)) items.push({ url: absUrl(`/uploads/${path.relative(UPLOADS_DIR, p).replace(/\\/g, '/')}`), at: st.mtimeMs });
    }
  };
  walk(root, 0);
  items.sort((a, b) => b.at - a.at);
  res.json({ items: items.slice(0, 120).map((i) => ({ url: i.url })) });
}));

campaignsRouter.get('/:id', requireAuth(...CAN), asyncHandler(async (req, res) => {
  const c = await getOwned(req.params.id!, req.user!);
  const sim = await simulate(c.audience as Audience, req.user!.id);
  const checks = checkCampaign({ name: c.name, senderName: c.senderName, senderEmail: c.senderEmail, replyTo: c.replyTo, languages: c.languages as Lang[], content: c.content as CampaignContent, eligible: sim.counts.eligible, byLanguage: sim.counts.byLanguage, noAudience: (c.audience as Audience).mode === 'none' });
  res.json({ campaign: { ...c, content: withBlocks(c.content as CampaignContent) }, audience: sim, checks });
}));

/** Enregistrer le brouillon. `version` = celle lue : si quelqu'un a enregistré entre-temps, refus (409) sans rien écraser. */
campaignsRouter.put('/:id', requireAuth(...CAN), asyncHandler(async (req, res) => {
  const d = z.object({
    version: z.number().int(),
    name: z.string().trim().max(160).optional(),
    audience: audienceSchema.optional(),
    senderName: z.string().trim().max(120).optional(),
    senderEmail: z.string().trim().max(200).optional(),
    replyTo: z.string().trim().max(200).nullish(),
    languages: z.array(z.enum(LANGS)).min(1).max(3).optional(),
    content: z.object({ fr: langContent.optional(), nl: langContent.optional(), en: langContent.optional() }).optional(),
    ownerId: z.string().optional(), // commercial responsable (bureau / direction seulement)
  }).parse(req.body);
  const cur = await getOwned(req.params.id!, req.user!);
  const { version, ownerId, ...rest } = d;
  const data = { ...rest, ...(ownerId && req.user!.role !== 'sales' ? { createdById: ownerId } : {}) };
  // mise à jour conditionnelle : atomique, la version doit être encore celle que l'écran a lue
  const r = await prisma.marketingCampaign.updateMany({
    where: { id: cur.id, version },
    data: { ...data, ...(data.audience ? { audience: data.audience } : {}), ...(data.content ? { content: withBlocks(data.content as CampaignContent) as unknown as Prisma.InputJsonValue } : {}), replyTo: data.replyTo === undefined ? undefined : data.replyTo || null, version: { increment: 1 }, updatedById: req.user!.id },
  });
  if (!r.count) {
    const now = await prisma.marketingCampaign.findUnique({ where: { id: cur.id }, select: { version: true, updatedAt: true, updatedById: true } });
    res.status(409).json({ error: 'Ce brouillon a été modifié entre-temps (autre onglet ou autre personne). Rechargez-le avant d’enregistrer : vos changements n’ont pas été appliqués.', current: now });
    return;
  }
  const saved = await prisma.marketingCampaign.findUnique({ where: { id: cur.id } });
  res.json({ campaign: saved });
}));

campaignsRouter.post('/:id/duplicate', requireAuth(...CAN), asyncHandler(async (req, res) => {
  const c = await getOwned(req.params.id!, req.user!);
  const copy = await prisma.marketingCampaign.create({
    data: { name: `${c.name} (copie)`, audience: c.audience as Prisma.InputJsonValue, senderName: c.senderName, senderEmail: c.senderEmail, replyTo: c.replyTo, languages: c.languages, content: c.content as Prisma.InputJsonValue, templateKey: c.templateKey, createdById: req.user!.id, updatedById: req.user!.id },
  });
  res.status(201).json({ campaign: { id: copy.id } });
}));

campaignsRouter.delete('/:id', requireAuth(...CAN), asyncHandler(async (req, res) => {
  const c = await getOwned(req.params.id!, req.user!);
  await prisma.marketingCampaign.delete({ where: { id: c.id } });
  await prisma.auditLog.create({ data: { actorId: req.user!.id, action: 'campaign_draft_deleted', entity: 'marketingCampaign', entityId: c.id, meta: { name: c.name } } });
  res.json({ ok: true });
}));

/**
 * Aperçu : rendu d'une langue pour un destinataire de l'audience (ou un destinataire fictif sans prénom pour voir les
 * valeurs de repli). Le contenu non enregistré de l'écran peut être envoyé tel quel : rien n'est écrit.
 */
campaignsRouter.post('/:id/preview', requireAuth(...CAN), asyncHandler(async (req, res) => {
  const d = z.object({ lang: z.enum(LANGS), recipientEmail: z.string().optional(), content: langContent.optional() }).parse(req.body);
  const c = await getOwned(req.params.id!, req.user!);
  const content = d.content ?? (c.content as CampaignContent)[d.lang];
  if (!content) throw new HttpError(422, `Pas de version ${d.lang.toUpperCase()}.`);
  const sales = await salesContext(c.createdById);
  let ctx = { ...sales, company: null as string | null, firstName: null as string | null, lastName: null as string | null };
  let recipient: unknown = { synthetic: true, label: 'Destinataire fictif sans prénom ni société (valeurs de repli)' };
  if (d.recipientEmail) {
    const sim = await simulate(c.audience as Audience, req.user!.id);
    const r = sim.recipients.find((x) => x.email === normEmail(d.recipientEmail));
    if (!r) throw new HttpError(404, 'Ce destinataire ne fait pas (ou plus) partie de l’audience.');
    ctx = { ...ctx, company: r.contactName, firstName: r.firstName, lastName: r.lastName };
    recipient = r;
  }
  const out = renderEmail(withBlocks({ [d.lang]: content } as CampaignContent)[d.lang] as LangContent, d.lang, ctx);
  res.json({ ...out, recipient, from: `${c.senderName} <${c.senderEmail}>`, replyTo: c.replyTo });
}));

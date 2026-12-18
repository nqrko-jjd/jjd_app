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
import { resolveAudience, applyRemoved, normEmail, type AudienceContact, type AudienceResult } from '../lib/campaign-audience.js';
import { TEMPLATES, VARIABLES, renderEmail, checkCampaign, type CampaignContent, type Lang, type LangContent } from '../lib/campaign-render.js';
import { blockSchema, designSchema, sanitizeBlocks, contentToBlocks, type Block } from '../lib/mail-blocks.js';
import multer from 'multer';
import sharp from 'sharp';
import { nanoid } from 'nanoid';
import path from 'node:path';
import { mkdirSync, existsSync, readdirSync, statSync } from 'node:fs';
import { UPLOADS_DIR } from '../lib/media.js';
import { env } from '../env.js';
import { timingSafeEqual } from 'node:crypto';
import { brevoSend, brevoStatus, setBrevoKey, unsubscribeToken, unsubscribePageUrl, unsubscribeOneClickUrl, brevoWebhookUrl, webhookToken, publicBase, BrevoError } from '../lib/brevo.js';

export const campaignsRouter = Router();
const CAN = [...OFFICE, SALES] as const;
const LANGS = ['fr', 'nl', 'en'] as const;

const audienceSchema = z.object({
  mode: z.enum(['none', 'ids', 'filters', 'segment']), // none : brouillon de mail sans destinataires (choisis plus tard)
  ids: z.array(z.string()).max(5000).optional(),
  filters: z.string().max(2000).optional(), // la query string de la liste Prospects
  segmentId: z.string().optional(),
  include: z.enum(['all', 'generic', 'people']).default('all'),
  added: z.array(z.string()).max(1000).optional(), // sociétés ajoutées à la main (en plus de la source)
  removed: z.array(z.string()).max(5000).optional(), // adresses retirées à la main (jamais envoyées)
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
  const added = a.added ?? [];
  if (a.mode === 'none' && !added.length) return [];
  let where: Prisma.ContactWhereInput;
  if (a.mode === 'none') where = { id: { in: added } };
  else if (a.mode === 'ids') where = { id: { in: [...(a.ids ?? []), ...added] } };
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
    if (added.length) where = { OR: [where, { id: { in: added } }] };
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
  return applyRemoved(resolveAudience(contacts, {
    include: a.include,
    optedOut: new Set(opt.filter((o) => o.reason !== 'bounce').map((o) => o.email)),
    rejected: new Set(opt.filter((o) => o.reason === 'bounce').map((o) => o.email)),
  }), a.removed ?? []);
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
    select: { id: true, name: true, status: true, languages: true, updatedAt: true, createdById: true, audience: true, sentAt: true, _count: { select: { sends: true } } },
  });
  res.json({ items: items.map(({ _count, ...c }) => ({ ...c, recipients: _count.sends })) });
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
  const checks = checkCampaign({ name: c.name, senderName: c.senderName, senderEmail: c.senderEmail, replyTo: c.replyTo, languages: c.languages as Lang[], content: c.content as CampaignContent, eligible: sim.counts.eligible, byLanguage: sim.counts.byLanguage, noAudience: (c.audience as Audience).mode === 'none' && !(c.audience as Audience).added?.length });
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
  if (cur.status !== 'draft') throw new HttpError(409, 'Cette campagne est envoyée (ou en cours d’envoi) : elle ne se modifie plus. Dupliquez-la pour une relance.');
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
  // on choisit ce qu'on reprend : le mail (objet, texte, mise en page) et/ou les destinataires
  const o = z.object({ content: z.boolean().default(true), audience: z.boolean().default(false) }).parse(req.body ?? {});
  const languages = c.languages as Lang[];
  const content = o.content ? c.content : withBlocks(Object.fromEntries(languages.map((l) => [l, TEMPLATES.vierge!.content[l]])) as CampaignContent);
  const audience = o.audience ? c.audience : { mode: 'none', include: (c.audience as Audience).include ?? 'all' };
  const copy = await prisma.marketingCampaign.create({
    data: {
      name: `${c.name} (copie)`, audience: audience as Prisma.InputJsonValue, senderName: c.senderName, senderEmail: c.senderEmail, replyTo: c.replyTo, languages,
      content: content as Prisma.InputJsonValue, templateKey: o.content ? c.templateKey : 'vierge',
      createdById: req.user!.role === 'sales' ? req.user!.id : c.createdById, updatedById: req.user!.id,
    },
  });
  res.status(201).json({ campaign: { id: copy.id } });
}));

campaignsRouter.delete('/:id', requireAuth(...CAN), asyncHandler(async (req, res) => {
  const c = await getOwned(req.params.id!, req.user!);
  if (c.status === 'sending') throw new HttpError(409, 'Envoi en cours : la campagne ne peut pas être supprimée maintenant.');
  if (c.status === 'sent' && req.user!.role === 'sales') throw new HttpError(403, 'Une campagne envoyée garde l’historique des envois : seul le bureau peut la supprimer.');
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


/* ------------------------------------------------------------------ envoi (Brevo) */
// Un mail personnalisé par destinataire, à un rythme doux (≈ 4 / s). Chaque adresse a sa ligne MarketingSend
// (unique par campagne) : un double clic, un redémarrage du serveur ou une reprise n'envoient jamais deux fois.

const sendingNow = new Set<string>();

async function recipientCtx(c: { createdById: string | null }, r: { email: string; contactName: string; firstName: string | null; lastName: string | null }, campaignId: string) {
  const token = unsubscribeToken(r.email, campaignId);
  return { ctx: { ...(await salesContext(c.createdById)), company: r.contactName, firstName: r.firstName, lastName: r.lastName, unsubscribeUrl: unsubscribePageUrl(token) }, token };
}

async function runCampaign(campaignId: string) {
  if (sendingNow.has(campaignId)) return;
  sendingNow.add(campaignId);
  try {
    const c = await prisma.marketingCampaign.findUnique({ where: { id: campaignId } });
    if (!c || c.status !== 'sending') return;
    const content = withBlocks(c.content as CampaignContent);
    const sales = await salesContext(c.createdById);
    for (;;) {
      const batch = await prisma.marketingSend.findMany({ where: { campaignId, status: 'queued' }, take: 20, orderBy: { createdAt: 'asc' } });
      if (!batch.length) break;
      for (const s of batch) {
        // désinscrit ou rejeté entre-temps : on saute
        if (await prisma.marketingOptOut.findUnique({ where: { email: s.email } })) { await prisma.marketingSend.update({ where: { id: s.id }, data: { status: 'failed', error: 'Désinscrit ou adresse rejetée avant l’envoi' } }); continue; }
        const lc = content[s.language as Lang] ?? content[c.languages[0] as Lang];
        if (!lc) { await prisma.marketingSend.update({ where: { id: s.id }, data: { status: 'failed', error: `Pas de version ${s.language.toUpperCase()}` } }); continue; }
        const token = unsubscribeToken(s.email, campaignId);
        const contact = s.contactId ? await prisma.contact.findUnique({ where: { id: s.contactId }, select: { name: true } }) : null;
        const out = renderEmail(lc as LangContent, s.language as Lang, { ...sales, company: contact?.name ?? null, firstName: s.firstName, lastName: s.lastName, unsubscribeUrl: unsubscribePageUrl(token) });
        let tries = 0;
        for (;;) {
          try {
            const id = await brevoSend({ from: { name: c.senderName, email: c.senderEmail }, to: { email: s.email, name: s.name }, replyTo: c.replyTo, subject: out.subject, html: out.html, text: out.text, unsubscribeUrl: unsubscribePageUrl(token), oneClickUrl: unsubscribeOneClickUrl(token), tag: `campagne-${campaignId}` });
            await prisma.marketingSend.update({ where: { id: s.id }, data: { status: 'sent', providerId: id || null, sentAt: new Date(), error: null } });
            break;
          } catch (e) {
            const err = e as BrevoError;
            if (err.retryable && tries < 4) { tries++; await new Promise((r) => setTimeout(r, 2000 * tries)); continue; }
            await prisma.marketingSend.update({ where: { id: s.id }, data: { status: 'failed', error: (err.message ?? 'Erreur').slice(0, 300) } });
            // clé invalide, compte bloqué, expéditeur non validé : inutile d'insister sur les suivants
            if (err.status === 401 || err.status === 403) { await prisma.marketingCampaign.update({ where: { id: campaignId }, data: { status: 'draft' } }); await prisma.marketingSend.updateMany({ where: { campaignId, status: 'queued' }, data: { status: 'failed', error: 'Envoi interrompu : ' + err.message.slice(0, 200) } }); return; }
            break;
          }
        }
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    // l'envoi est noté sur chaque fiche (dernier échange, statut « en cours »)
    const sent = await prisma.marketingSend.findMany({ where: { campaignId, status: 'sent' }, select: { contactId: true, email: true } });
    const byContact = new Map<string, string[]>();
    for (const x of sent) if (x.contactId) byContact.set(x.contactId, [...(byContact.get(x.contactId) ?? []), x.email]);
    const now = new Date();
    for (const [contactId, emails] of byContact) {
      await prisma.crmActivity.create({ data: { contactId, kind: 'email', at: now, note: `Campagne « ${c.name} » envoyée (${emails.join(', ')})`, authorId: c.sentById, authorName: 'Campagne' } }).catch(() => undefined);
      const p = await prisma.crmProfile.findUnique({ where: { contactId }, select: { status: true } });
      if (p) await prisma.crmProfile.update({ where: { contactId }, data: { lastInteractionAt: now, ...(p.status === 'to_prospect' ? { status: 'in_progress' } : {}) } });
    }
    await prisma.marketingCampaign.update({ where: { id: campaignId }, data: { status: 'sent', sentAt: new Date() } });
  } catch (e) {
    console.error('[campagne] envoi', campaignId, e);
  } finally {
    sendingNow.delete(campaignId);
  }
}

/** Au démarrage du serveur : reprend les envois interrompus (redémarrage pendant un envoi). */
export async function resumeCampaignSends() {
  const list = await prisma.marketingCampaign.findMany({ where: { status: 'sending' }, select: { id: true } });
  for (const c of list) void runCampaign(c.id);
}

campaignsRouter.get('/sending/status', requireAuth(...CAN), asyncHandler(async (_req, res) => {
  const st = await brevoStatus();
  res.json({ ...st, webhookUrl: st.configured ? brevoWebhookUrl() : null });
}));

/** Envoi d'essai : le mail tel qu'un vrai destinataire le recevra, à une adresse interne (la sienne par défaut). */
campaignsRouter.post('/:id/test', requireAuth(...CAN), asyncHandler(async (req, res) => {
  const d = z.object({ lang: z.enum(LANGS), to: z.string().trim().email().max(200), recipientEmail: z.string().optional() }).parse(req.body);
  const c = await getOwned(req.params.id!, req.user!);
  const lc = withBlocks(c.content as CampaignContent)[d.lang];
  if (!lc) throw new HttpError(422, `Pas de version ${d.lang.toUpperCase()}.`);
  const sim = await simulate(c.audience as Audience, req.user!.id);
  const r = (d.recipientEmail ? sim.recipients.find((x) => x.email === normEmail(d.recipientEmail)) : null) ?? sim.recipients.find((x) => x.language === d.lang) ?? null;
  const { ctx, token } = r ? await recipientCtx(c, r, c.id) : { ctx: { ...(await salesContext(c.createdById)), unsubscribeUrl: '#' }, token: '' };
  const out = renderEmail(lc as LangContent, d.lang, ctx);
  try {
    await brevoSend({ from: { name: c.senderName, email: c.senderEmail }, to: { email: d.to }, replyTo: c.replyTo, subject: `[TEST] ${out.subject}`, html: out.html, text: out.text, unsubscribeUrl: token ? unsubscribePageUrl(token) : publicBase(), oneClickUrl: token ? unsubscribeOneClickUrl(token) : publicBase(), tag: 'campagne-test' });
  } catch (e) { throw new HttpError(502, e instanceof Error ? e.message : 'Envoi impossible.'); }
  res.json({ ok: true, as: r ? { email: r.email, name: r.name ?? r.contactName } : null });
}));

/** Lance l'envoi. Refusé s'il reste une erreur dans les contrôles, si Brevo n'est pas prêt ou si la version a changé. */
campaignsRouter.post('/:id/send', requireAuth(...CAN), asyncHandler(async (req, res) => {
  const d = z.object({ version: z.number().int(), confirm: z.literal(true) }).parse(req.body);
  const c = await getOwned(req.params.id!, req.user!);
  if (c.status === 'sending') return res.status(202).json({ status: 'sending' });
  if (c.status !== 'draft') throw new HttpError(409, 'Cette campagne a déjà été envoyée. Dupliquez-la pour un nouvel envoi.');
  if (c.version !== d.version) throw new HttpError(409, 'La campagne a été modifiée entre-temps : rechargez-la et relisez l’aperçu avant d’envoyer.');
  const st = await brevoStatus();
  if (!st.configured || !st.ok) throw new HttpError(422, st.configured ? `Brevo : ${'error' in st ? st.error : 'injoignable'}` : 'L’envoi n’est pas encore branché (Paramètres → Envoi des campagnes).');
  if (st.senders?.length && !st.senders.some((s) => s.email === c.senderEmail.toLowerCase() && s.active)) throw new HttpError(422, `L’adresse ${c.senderEmail} n’est pas validée chez Brevo (Expéditeurs). Validez-la ou choisissez une autre adresse.`);
  const sim = await simulate(c.audience as Audience, req.user!.id);
  const content = c.content as CampaignContent;
  const checks = checkCampaign({ name: c.name, senderName: c.senderName, senderEmail: c.senderEmail, replyTo: c.replyTo, languages: c.languages as Lang[], content: withBlocks(content), eligible: sim.counts.eligible, byLanguage: sim.counts.byLanguage, noAudience: (c.audience as Audience).mode === 'none' && !(c.audience as Audience).added?.length });
  const errs = checks.filter((x) => x.level === 'error');
  if (errs.length) throw new HttpError(422, `À corriger avant l’envoi : ${errs.map((x) => x.message).join(' ')}`);
  // passage atomique brouillon → envoi (un second clic ne relance rien)
  const flipped = await prisma.marketingCampaign.updateMany({ where: { id: c.id, status: 'draft', version: d.version }, data: { status: 'sending', sentById: req.user!.id, sendStartedAt: new Date() } });
  if (!flipped.count) return res.status(202).json({ status: 'sending' });
  await prisma.marketingSend.createMany({
    data: sim.recipients.map((r) => ({ campaignId: c.id, email: r.email, name: r.name ?? null, firstName: r.firstName, lastName: r.lastName, contactId: r.contactId, personId: r.personId, language: c.languages.includes(r.language) ? r.language : c.languages[0]! })),
    skipDuplicates: true,
  });
  await prisma.auditLog.create({ data: { actorId: req.user!.id, action: 'campaign_sent', entity: 'marketingCampaign', entityId: c.id, meta: { name: c.name, recipients: sim.recipients.length } } });
  void runCampaign(c.id);
  res.status(202).json({ status: 'sending', recipients: sim.recipients.length });
}));

/** Résultats d'une campagne envoyée : compteurs et une ligne par destinataire. */
campaignsRouter.get('/:id/sends', requireAuth(...CAN), asyncHandler(async (req, res) => {
  const c = await getOwned(req.params.id!, req.user!);
  const rows = await prisma.marketingSend.findMany({ where: { campaignId: c.id }, orderBy: [{ status: 'asc' }, { email: 'asc' }], select: { email: true, name: true, contactId: true, language: true, status: true, error: true, sentAt: true, openedAt: true, clickedAt: true } });
  const count = (f: (r: (typeof rows)[number]) => boolean) => rows.filter(f).length;
  res.json({
    status: c.status, sentAt: c.sentAt, sendStartedAt: c.sendStartedAt,
    stats: {
      total: rows.length, queued: count((r) => r.status === 'queued'),
      sent: count((r) => ['sent', 'delivered', 'unsubscribed'].includes(r.status)), delivered: count((r) => r.status === 'delivered'),
      failed: count((r) => r.status === 'failed'), bounced: count((r) => r.status === 'bounced'), complaints: count((r) => r.status === 'complaint'),
      unsubscribed: count((r) => r.status === 'unsubscribed'), opened: count((r) => !!r.openedAt), clicked: count((r) => !!r.clickedAt),
    },
    rows,
  });
}));

/* ------------------------------------------------------------------ webhook Brevo (livré, rejeté, ouvert, cliqué, plainte…) */

export const brevoHookRouter = Router();
brevoHookRouter.post('/:token', asyncHandler(async (req, res) => {
  const want = webhookToken();
  const got = String(req.params.token ?? '');
  if (got.length !== want.length || !timingSafeEqual(Buffer.from(got), Buffer.from(want))) return res.status(404).end();
  const events = (Array.isArray(req.body) ? req.body : [req.body]) as Record<string, unknown>[];
  for (const ev of events) {
    const kind = String(ev.event ?? '');
    const email = normEmail(String(ev.email ?? ''));
    const mid = String(ev['message-id'] ?? ev.messageId ?? '').replace(/^<|>$/g, '');
    if (!email) continue;
    const send = mid ? await prisma.marketingSend.findFirst({ where: { providerId: mid } }) : null;
    const at = ev.date ? new Date(String(ev.date)) : new Date();
    const upd = (data: Prisma.MarketingSendUpdateInput) => (send ? prisma.marketingSend.update({ where: { id: send.id }, data }) : Promise.resolve(null));
    const optOut = (reason: string, note: string) => prisma.marketingOptOut.upsert({ where: { email }, create: { email, reason, source: note }, update: {} });
    switch (kind) {
      case 'delivered': if (send?.status === 'sent') await upd({ status: 'delivered' }); break;
      case 'opened': case 'unique_opened': case 'proxy_open': if (send && !send.openedAt) await upd({ openedAt: at }); break;
      case 'click': if (send && !send.clickedAt) await upd({ clickedAt: at, ...(send.openedAt ? {} : { openedAt: at }) }); break;
      case 'hard_bounce': case 'invalid_email': case 'blocked':
        await upd({ status: 'bounced', error: String(ev.reason ?? kind).slice(0, 300) });
        if (kind !== 'blocked') await optOut('bounce', `Adresse rejetée (${kind}) — Brevo`);
        break;
      case 'soft_bounce': case 'deferred': await upd({ error: `Retardé : ${String(ev.reason ?? kind).slice(0, 250)}` }); break;
      case 'spam': case 'complaint': await upd({ status: 'complaint' }); await optOut('complaint', 'Signalé comme indésirable — Brevo'); break;
      case 'unsubscribed': await upd({ status: 'unsubscribed' }); await optOut('unsubscribe', 'Désinscription — Brevo'); break;
    }
  }
  res.json({ ok: true });
}));

/* ------------------------------------------------------------------ réglage de la clé Brevo (bureau / direction) */

campaignsRouter.put('/sending/key', requireAuth('admin', 'office'), asyncHandler(async (req, res) => {
  const { key } = z.object({ key: z.string().trim().max(200).nullable() }).parse(req.body);
  await setBrevoKey(key || null);
  await prisma.auditLog.create({ data: { actorId: req.user!.id, action: key ? 'brevo_key_set' : 'brevo_key_removed', entity: 'setting', entityId: 'brevo' } });
  const st = await brevoStatus();
  res.json({ ...st, webhookUrl: st.configured ? brevoWebhookUrl() : null });
}));

import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db.js';
import { asyncHandler } from '../lib/http.js';
import { sendMail } from '../lib/mail.js';
import { readUnsubscribeToken } from '../lib/brevo.js';

export const publicRouter = Router();

const contactSchema = z.object({
  name: z.string().trim().min(2).max(120),
  company: z.string().trim().max(160).optional().or(z.literal('')),
  email: z.string().trim().email().max(160),
  phone: z.string().trim().max(60).optional().or(z.literal('')),
  type: z.string().trim().max(60).optional().or(z.literal('')),
  location: z.string().trim().max(200).optional().or(z.literal('')),
  message: z.string().trim().min(5).max(4000),
  website: z.string().max(200).optional(), // honeypot : doit rester vide (rempli => bot)
});

// throttle mémoire simple : 5 requêtes / 10 min / IP
const hits = new Map<string, number[]>();
function throttled(ip: string): boolean {
  const now = Date.now();
  const win = (hits.get(ip) ?? []).filter((t) => now - t < 10 * 60_000);
  win.push(now);
  hits.set(ip, win);
  return win.length > 5;
}

publicRouter.post(
  '/contact',
  asyncHandler(async (req, res) => {
    const parsed = contactSchema.safeParse(req.body);
    if (!parsed.success) return res.status(422).json({ error: 'Formulaire incomplet' });
    const d = parsed.data;

    // honeypot rempli ou trop de requêtes -> on répond OK sans rien créer
    const ip = req.ip || 'unknown';
    if (d.website || throttled(ip)) return res.json({ ok: true });

    const title = `${d.type ? `${d.type} — ` : ''}${d.name}${d.company ? ` (${d.company})` : ''}`;
    const noteLines = [
      `Demande via le site jjd-consult.be`,
      d.type && `Type : ${d.type}`,
      `Nom : ${d.name}`,
      d.company && `Société : ${d.company}`,
      `E-mail : ${d.email}`,
      d.phone && `Téléphone : ${d.phone}`,
      d.location && `Localisation : ${d.location}`,
      '',
      d.message,
    ].filter(Boolean);

    const opp = await prisma.crmOpportunity.create({
      data: {
        title: title.slice(0, 180),
        stage: 'to_prospect',
        source: 'site',
        nextActionOn: new Date(),
        note: noteLines.join('\n'),
      },
    });

    await sendMail(
      'info@jjd-consult.be',
      `Nouvelle demande site — ${title}`,
      noteLines.join('\n') + `\n\nPipeline : opportunité ${opp.id}`,
    );

    res.json({ ok: true });
  }),
);

/* ------------------------------------------------------------------ désinscription des campagnes */

/** Ce que la page de désinscription affiche (adresse masquée, déjà désinscrit ou non). */
publicRouter.get(
  '/unsubscribe/:token',
  asyncHandler(async (req, res) => {
    const t = readUnsubscribeToken(req.params.token!);
    if (!t) return res.status(404).json({ error: 'Lien de désinscription invalide.' });
    const done = await prisma.marketingOptOut.findUnique({ where: { email: t.email } });
    const [user, domain] = t.email.split('@');
    res.json({ email: `${user!.slice(0, 2)}${'•'.repeat(Math.max(1, user!.length - 2))}@${domain}`, unsubscribed: !!done });
  }),
);

/** Désinscription (bouton de la page, ou « en un clic » depuis Gmail / Outlook : POST List-Unsubscribe=One-Click). */
publicRouter.post(
  '/unsubscribe/:token',
  asyncHandler(async (req, res) => {
    const t = readUnsubscribeToken(req.params.token!);
    if (!t) return res.status(404).json({ error: 'Lien de désinscription invalide.' });
    const camp = t.campaignId ? await prisma.marketingCampaign.findUnique({ where: { id: t.campaignId }, select: { name: true } }) : null;
    await prisma.marketingOptOut.upsert({
      where: { email: t.email },
      create: { email: t.email, reason: 'unsubscribe', source: camp ? `Lien de désinscription — campagne « ${camp.name} »` : 'Lien de désinscription' },
      update: {},
    });
    if (t.campaignId) await prisma.marketingSend.updateMany({ where: { campaignId: t.campaignId, email: t.email }, data: { status: 'unsubscribed' } });
    res.json({ ok: true });
  }),
);

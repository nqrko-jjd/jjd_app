/**
 * « Boîte IA » — passe en revue les suggestions détectées par lib/lead-mailbox.ts sur la boîte
 * mail principale. Rien n'est jamais créé automatiquement : chaque suggestion reste "pending"
 * jusqu'à validation explicite (POST /:id/apply, qui crée le vrai enregistrement) ou rejet
 * (PATCH /:id, status: 'dismissed').
 */
import { Router } from 'express';
import { prisma } from '../db.js';
import { asyncHandler, HttpError } from '../lib/http.js';
import { requireAuth, OFFICE } from '../lib/auth.js';
import { nextWorksiteRef } from '../db.js';
import { refreshWorksiteStatus } from '../lib/worksite-status.js';
import { guessWorksiteFromText } from '../lib/worksite-guess.js';
import { recordWorksiteMail } from '../lib/worksite-mails.js';
import { MAIL_SUGGESTION_KINDS, type MailExtraction, fetchMailSource, fetchMailAttachment } from '../lib/lead-mailbox.js';

export const mailSuggestionsRouter = Router();

mailSuggestionsRouter.get(
  '/',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const { status, kind } = req.query as Record<string, string>;
    const where: Record<string, unknown> = { kind: { not: null } };
    where.status = status && status !== 'all' ? status : 'pending';
    if (kind && (MAIL_SUGGESTION_KINDS as readonly string[]).includes(kind)) where.kind = kind;
    const include = { worksite: { select: { id: true, ref: true, title: true } } };
    let items = await prisma.mailSuggestion.findMany({ where, orderBy: { receivedAt: 'desc' }, take: 300, include });
    // suggestions en attente sans chantier : on tente de le retrouver (sujet, résumé, nom cité) ; jamais imposé, corrigeable à la validation
    const missing = items.filter((s) => s.status === 'pending' && !s.worksiteId);
    if (missing.length) {
      let found = 0;
      for (const s of missing) {
        const hint = (s.extracted as { companyOrWorksiteHint?: string | null } | null)?.companyOrWorksiteHint;
        const worksiteId = await guessWorksiteFromText([s.subject, s.summary, hint]);
        if (worksiteId) { await prisma.mailSuggestion.update({ where: { id: s.id }, data: { worksiteId } }); found++; }
      }
      if (found) items = await prisma.mailSuggestion.findMany({ where, orderBy: { receivedAt: 'desc' }, take: 300, include });
    }
    res.json({ items });
  }),
);

/** Compte des suggestions en attente par catégorie — pour la pastille de menu. */
mailSuggestionsRouter.get(
  '/counts',
  requireAuth(...OFFICE),
  asyncHandler(async (_req, res) => {
    const rows = await prisma.mailSuggestion.groupBy({ by: ['kind'], where: { status: 'pending' }, _count: true });
    const byKind = Object.fromEntries(rows.map((r) => [r.kind, r._count]));
    res.json({ total: rows.reduce((s, r) => s + r._count, 0), byKind });
  }),
);

/** Relit le mail d'origine (IMAP, à la demande) — pour vérifier le contenu réel avant de valider. */
mailSuggestionsRouter.get(
  '/:id/source',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const s = await prisma.mailSuggestion.findUnique({ where: { id: req.params.id } });
    if (!s) throw new HttpError(404, 'Suggestion introuvable');
    const source = await fetchMailSource(s.messageId);
    if (!source) throw new HttpError(404, 'Mail introuvable sur le serveur (déplacé, supprimé, ou boîte indisponible).');
    res.json(source);
  }),
);

/** Télécharge/affiche une pièce jointe du mail d'origine (à la demande, jamais stockée). */
mailSuggestionsRouter.get(
  '/:id/attachment/:index',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const s = await prisma.mailSuggestion.findUnique({ where: { id: req.params.id } });
    if (!s) throw new HttpError(404, 'Suggestion introuvable');
    const index = Number(req.params.index);
    if (!Number.isInteger(index) || index < 0) throw new HttpError(422, 'Index invalide');
    const att = await fetchMailAttachment(s.messageId, index);
    if (!att) throw new HttpError(404, 'Pièce jointe introuvable (mail déplacé/supprimé, ou index invalide).');
    res.setHeader('Content-Type', att.contentType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `inline; filename="${att.filename.replace(/[^\w.-]/g, '_')}"`);
    res.send(att.content);
  }),
);

/** Rejette (ou rouvre) une suggestion — ne crée jamais rien. */
mailSuggestionsRouter.patch(
  '/:id',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const existing = await prisma.mailSuggestion.findUnique({ where: { id: req.params.id } });
    if (!existing || !existing.kind) throw new HttpError(404, 'Suggestion introuvable');
    const status = req.body?.status === 'pending' ? 'pending' : 'dismissed';
    const updated = await prisma.mailSuggestion.update({
      where: { id: existing.id },
      data: { status, resolvedNote: typeof req.body?.resolvedNote === 'string' ? req.body.resolvedNote : existing.resolvedNote },
    });
    res.json({ suggestion: updated });
  }),
);

/**
 * Valide une suggestion : crée le vrai enregistrement, avec les valeurs éventuellement
 * corrigées par l'utilisateur (body) plutôt que l'extraction brute — jamais l'inverse.
 */
mailSuggestionsRouter.post(
  '/:id/apply',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const s = await prisma.mailSuggestion.findUnique({ where: { id: req.params.id } });
    if (!s || !s.kind) throw new HttpError(404, 'Suggestion introuvable');
    if (s.status === 'applied') throw new HttpError(409, 'Déjà validée');
    const extracted = (s.extracted as unknown as MailExtraction | null) ?? null;
    const b = req.body as Record<string, unknown>;
    let resultRef: string | null = null;

    if (s.kind === 'lead') {
      const fromEmailMatch = (s.fromAddress ?? '').match(/<([^>]+)>/);
      const fromEmail = fromEmailMatch ? fromEmailMatch[1] : ((s.fromAddress ?? '').includes('@') ? s.fromAddress : null);
      const contact = fromEmail ? await prisma.contact.findFirst({ where: { email: fromEmail } }) : null;
      const title = typeof b.title === 'string' && b.title.trim() ? b.title.trim() : (s.summary ?? `Demande reçue par mail — ${extracted?.requesterName ?? s.fromAddress}`).slice(0, 120);
      // une demande de devis a toujours son R- : on rattache la piste à un chantier existant, ou on en crée un (« devis à rédiger »)
      const chosenId = typeof b.worksiteId === 'string' && b.worksiteId ? b.worksiteId : null;
      let leadWorksiteId: string | null = null;
      if (chosenId) {
        const w = await prisma.worksite.findUnique({ where: { id: chosenId }, select: { id: true } });
        if (!w) throw new HttpError(422, 'Chantier introuvable.');
        const taken = await prisma.crmOpportunity.findFirst({ where: { worksiteId: w.id }, select: { id: true } });
        leadWorksiteId = taken ? null : w.id; // une piste par chantier : sinon le mail est quand même rangé dans le suivi du chantier
        if (taken) b.worksiteLinkSkipped = true;
        b.keepWorksiteId = w.id;
      } else if (b.createWorksite !== false) {
        const ref = await nextWorksiteRef();
        const created = await prisma.worksite.create({
          data: {
            ref, title: title.slice(0, 160), status: 'quote_needed', clientId: contact?.id ?? null, source: 'email-ia',
            description: [s.summary, s.subject ? `Mail : ${s.subject}` : null, s.fromAddress ? `De : ${s.fromAddress}` : null].filter(Boolean).join('\n'),
          },
        });
        leadWorksiteId = created.id; b.keepWorksiteId = created.id;
      }
      const opp = await prisma.crmOpportunity.create({
        data: {
          title,
          stage: 'to_prospect',
          worksiteId: leadWorksiteId,
          source: 'email-ia',
          contactId: contact?.id ?? null,
          problemType: typeof b.problemType === 'string' ? b.problemType : extracted?.problemType ?? null,
          urgent: typeof b.urgent === 'boolean' ? b.urgent : !!extracted?.urgent,
          urgency: (typeof b.urgent === 'boolean' ? b.urgent : extracted?.urgent) ? 'urgent' : null,
          onSiteContactName: typeof b.requesterName === 'string' ? b.requesterName : extracted?.requesterName ?? null,
          onSiteContactPhone: typeof b.requesterPhone === 'string' ? b.requesterPhone : extracted?.requesterPhone ?? null,
          accessNotes: typeof b.note === 'string' ? b.note : null,
          ownerId: req.user!.id,
          note: `📧 Piste créée depuis un mail (validée manuellement).\nDe : ${s.fromAddress}\nSujet : ${s.subject}${fromEmail && !contact ? `\n(aucun contact existant avec l'adresse ${fromEmail})` : ''}`,
        },
      });
      resultRef = opp.id;
      if (typeof b.keepWorksiteId === 'string') {
        await recordWorksiteMail({ worksiteId: b.keepWorksiteId, messageId: s.messageId, subject: s.subject, fromAddress: s.fromAddress, receivedAt: s.receivedAt, summary: s.summary, note: typeof b.note === 'string' && b.note.trim() ? b.note.trim() : 'Demande reçue par mail : piste créée dans le pipeline.', userId: req.user!.id });
      }
    } else if (s.kind === 'appointment') {
      const worksiteId = typeof b.worksiteId === 'string' && b.worksiteId ? b.worksiteId : s.worksiteId;
      if (!worksiteId) throw new HttpError(422, 'Choisis le chantier concerné par ce rendez-vous.');
      const ws = await prisma.worksite.findUnique({ where: { id: worksiteId }, select: { id: true } });
      if (!ws) throw new HttpError(422, 'Chantier introuvable.');
      const startAt = new Date(typeof b.startAt === 'string' ? b.startAt : extracted?.proposedDate ?? Date.now());
      if (Number.isNaN(startAt.getTime())) throw new HttpError(422, 'Date de rendez-vous invalide.');
      const durationMin = typeof b.durationMin === 'number' && b.durationMin > 0 ? b.durationMin : 60;
      const endAt = new Date(startAt.getTime() + durationMin * 60000);
      const ev = await prisma.planningEvent.create({
        data: {
          worksiteId,
          title: typeof b.title === 'string' && b.title.trim() ? b.title.trim() : (s.summary ?? 'Rendez-vous').slice(0, 120),
          startAt, endAt,
          status: 'tentative', // "à confirmer" — proposé par l'IA, pas encore un créneau garanti
          kind: 'meeting',
          meetingOnSite: true,
          note: `📧 Proposé depuis un mail — à confirmer.\nDe : ${s.fromAddress}\nSujet : ${s.subject}${typeof b.note === 'string' && b.note ? `\n${b.note}` : ''}`,
          createdById: req.user!.id,
        },
      });
      resultRef = ev.id;
      await recordWorksiteMail({ worksiteId, messageId: s.messageId, subject: s.subject, fromAddress: s.fromAddress, receivedAt: s.receivedAt, summary: s.summary, note: 'Rendez-vous proposé au planning (à confirmer).', userId: req.user!.id });
    } else if (s.kind === 'worksite_note') {
      const worksiteId = typeof b.worksiteId === 'string' && b.worksiteId ? b.worksiteId : s.worksiteId;
      if (!worksiteId) throw new HttpError(422, 'Choisis le chantier concerné par cette note.');
      const ws = await prisma.worksite.findUnique({ where: { id: worksiteId }, select: { id: true } });
      if (!ws) throw new HttpError(422, 'Chantier introuvable.');
      const text = (typeof b.body === 'string' && b.body.trim() ? b.body.trim() : s.summary ?? '').slice(0, 4000);
      if (b.asIntervention === true) {
        // l'information du mail devient une intervention au planning du chantier, « à confirmer » (rien n'est garanti tant qu'on ne l'a pas confirmée)
        const startAt = new Date(typeof b.startAt === 'string' ? b.startAt : NaN);
        const endAt = new Date(typeof b.endAt === 'string' ? b.endAt : NaN);
        if (Number.isNaN(startAt.getTime()) || Number.isNaN(endAt.getTime()) || endAt <= startAt) throw new HttpError(422, 'Date et horaire de l’intervention invalides.');
        const ev = await prisma.planningEvent.create({
          data: {
            worksiteId, startAt, endAt, status: 'tentative', kind: 'intervention',
            title: (typeof b.title === 'string' && b.title.trim() ? b.title.trim() : (s.summary ?? 'Intervention')).slice(0, 120),
            tasksNote: text ? `${text}\n(proposé depuis un mail de ${s.fromAddress ?? '—'} — à confirmer)` : null,
            createdById: req.user!.id,
          },
        });
        await refreshWorksiteStatus(worksiteId, 'event');
        resultRef = ev.id;
        // le mail et la note vont dans le suivi du chantier (bureau), pas dans le fil que lisent les équipes
        await recordWorksiteMail({ worksiteId, messageId: s.messageId, subject: s.subject, fromAddress: s.fromAddress, receivedAt: s.receivedAt, summary: s.summary, note: text ? `Intervention proposée au planning (à confirmer).\n${text}` : 'Intervention proposée au planning (à confirmer).', userId: req.user!.id });
      } else {
        if (!text) throw new HttpError(422, 'Note vide.');
        const rec = await recordWorksiteMail({ worksiteId, messageId: s.messageId, subject: s.subject, fromAddress: s.fromAddress, receivedAt: s.receivedAt, summary: s.summary, note: text, userId: req.user!.id });
        resultRef = rec.id;
      }
    }
    // payment_reminder / other : pas de cible de création dédiée — valider = "pris en compte"

    const updated = await prisma.mailSuggestion.update({
      where: { id: s.id },
      data: { status: 'applied', resultRef, worksiteId: (typeof b.keepWorksiteId === 'string' ? b.keepWorksiteId : null) ?? ((typeof b.worksiteId === 'string' && b.worksiteId) ? b.worksiteId : s.worksiteId) },
    });
    res.json({ suggestion: updated, resultRef });
  }),
);

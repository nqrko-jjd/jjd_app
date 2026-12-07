import { createHash, randomUUID } from 'node:crypto';
import { notifyMessage } from '../lib/native-push.js';
import { withTranslations } from '../lib/translate.js';
import { reactionsFor, toggleReaction } from '../lib/reactions.js';
import { refreshWorksiteStatus } from '../lib/worksite-status.js';
import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import { unzipSync } from 'fflate';
import { prisma } from '../db.js';
import { asyncHandler, HttpError } from '../lib/http.js';
import { requireAuth, STAFF, FIELD_OFFICE, OFFICE } from '../lib/auth.js';
import { storeImage, storeFile } from '../lib/media.js';
import { parseWhatsAppChat, buildWhatsAppAuthorMatcher, WHATSAPP_SKIP_BODY } from '../lib/whatsapp-import.js';
import { extractDocumentInfo } from '../lib/document-extract.js';
import { processMentions, mentionNamesFor } from '../lib/mentions.js';

export const threadRouter = Router({ mergeParams: true });
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });
const uploadZip = multer({ storage: multer.memoryStorage(), limits: { fileSize: 500 * 1024 * 1024 } });

function deriveYM(date: Date) {
  const m = date.getMonth() + 1;
  return { year: date.getFullYear(), month: String(m), quarter: `T${Math.ceil(m / 3)}` };
}

async function ensureThread(worksiteId: string) {
  const ws = await prisma.worksite.findUnique({ where: { id: worksiteId } });
  if (!ws) throw new HttpError(404, 'Chantier introuvable');
  return prisma.thread.upsert({
    where: { worksiteId },
    create: { worksiteId },
    update: {},
  });
}

async function authorName(userId: string): Promise<string> {
  const u = await prisma.user.findUnique({ where: { id: userId }, include: { person: true } });
  return u?.person?.displayName || u?.person?.firstName || u?.email || 'Inconnu';
}

/** Qui peut lire le fil interne de ce chantier : le bureau (admin/office) toujours, plus les
 *  autres membres de l'équipe qui "sont sur ce chantier" (même règle que la liste Messagerie
 *  et que "Mes chantiers" — pointage ou affectation planning). */
async function readableByFor(worksiteId: string): Promise<{ id: string; name: string }[]> {
  const users = await prisma.user.findMany({
    where: {
      active: true,
      role: { in: STAFF },
      OR: [
        { role: { in: OFFICE } },
        { person: { timeEntries: { some: { worksiteId } } } },
        { person: { eventAssignments: { some: { event: { worksiteId } } } } },
      ],
    },
    include: { person: { select: { firstName: true, lastName: true, displayName: true } } },
  });
  return users
    .map((u) => ({ id: u.id, name: u.person?.displayName || `${u.person?.firstName ?? ''} ${u.person?.lastName ?? ''}`.trim() || u.email }))
    .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
}

/** Le fil complet d'un chantier. */
threadRouter.get(
  '/',
  requireAuth(...STAFF),
  asyncHandler(async (req, res) => {
    const worksiteId = req.params.worksiteId!;
    const thread = await ensureThread(worksiteId);
    const [messages, participants, readableBy] = await Promise.all([
      prisma.message.findMany({
        where: { threadId: thread.id, audience: 'internal' },
        orderBy: { createdAt: 'asc' },
        include: { author: { select: { id: true, locale: true } }, mentions: { select: { userId: true } } },
      }),
      prisma.threadParticipant.findMany({
        where: { threadId: thread.id },
        include: { person: { select: { id: true, displayName: true, firstName: true } } },
      }),
      readableByFor(worksiteId),
    ]);
    const mentionNames = await mentionNamesFor(messages);
    const reactions = await reactionsFor(messages.map((m) => m.id), req.user!.id);
    res.json({
      thread,
      messages: await withTranslations(messages.map((m) => ({ ...m, mentions: undefined, mentionedNames: mentionNames.get(m.id) ?? [], reactions: reactions.get(m.id) ?? [] })), req.user!.locale),
      participants: participants.map((p) => p.person),
      readableBy,
    });
  }),
);

/** Marque le fil interne (ou client) comme lu pour l'utilisateur courant — alimente les
 *  compteurs "non lus" de la messagerie unifiée. */
threadRouter.post(
  '/read',
  requireAuth(...STAFF),
  asyncHandler(async (req, res) => {
    const worksiteId = req.params.worksiteId!;
    const thread = await ensureThread(worksiteId);
    const audience = req.body?.audience === 'client' ? 'client' : 'internal';
    if (audience === 'client' && req.user!.role !== 'admin' && req.user!.role !== 'office') throw new HttpError(403, 'Accès refusé');
    await prisma.threadRead.upsert({
      where: { threadId_audience_userId: { threadId: thread.id, audience, userId: req.user!.id } },
      create: { threadId: thread.id, audience, userId: req.user!.id },
      update: { lastReadAt: new Date() },
    });
    res.json({ ok: true });
  }),
);

/** Poste un message texte. */
threadRouter.post(
  '/messages',
  requireAuth(...STAFF),
  asyncHandler(async (req, res) => {
    const worksiteId = req.params.worksiteId!;
    const thread = await ensureThread(worksiteId);
    const body = String(req.body.body ?? '').trim();
    const kind = req.body.kind === 'status' ? 'status' : 'text';
    if (!body) throw new HttpError(422, 'Message vide');
    const author = await authorName(req.user!.id);
    const msg = await prisma.message.create({
      data: { threadId: thread.id, authorId: req.user!.id, authorName: author, kind, body, audience: 'internal' },
    });
    if (kind === 'text') await processMentions(msg.id, body, req.user!.id, author, `/app/messagerie?worksite=${worksiteId}`).catch(() => {});
    void notifyMessage(req.user!.id, req.params.worksiteId!, msg).catch(() => {});
    res.status(201).json({ message: msg });
  }),
);

/** Poste une photo (multipart : champ « file »). */
threadRouter.post(
  '/photos',
  requireAuth(...STAFF),
  upload.single('file'),
  asyncHandler(async (req, res) => {
    const worksiteId = req.params.worksiteId!;
    if (!req.file) throw new HttpError(422, 'Aucun fichier');
    const thread = await ensureThread(worksiteId);
    const img = await storeImage(req.file.buffer);
    const msg = await prisma.message.create({
      data: {
        threadId: thread.id,
        authorId: req.user!.id,
        authorName: await authorName(req.user!.id),
        kind: 'photo',
        body: String(req.body.caption ?? '').trim() || null,
        fileUrl: img.url,
        thumbUrl: img.thumbUrl,
        audience: 'internal',
      },
    });
    void notifyMessage(req.user!.id, req.params.worksiteId!, msg).catch(() => {});
    res.status(201).json({ message: msg });
  }),
);

/** Poste une note vocale (multipart : champ « file », enregistrée depuis le navigateur). */
threadRouter.post(
  '/voice',
  requireAuth(...STAFF),
  upload.single('file'),
  asyncHandler(async (req, res) => {
    const worksiteId = req.params.worksiteId!;
    if (!req.file) throw new HttpError(422, 'Aucun fichier');
    const thread = await ensureThread(worksiteId);
    const requestId = req.body.requestId;
    if (requestId && (typeof requestId !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(requestId))) throw new HttpError(422, 'Identifiant vocal invalide');
    const messageId = requestId ? `voice-${createHash('sha256').update(`${req.user!.id}:${thread.id}:${requestId}`).digest('hex')}` : undefined;
    if (messageId) {
      const existing = await prisma.message.findUnique({ where: { id: messageId } });
      if (existing) { res.status(200).json({ message: existing }); return; }
    }
    const url = storeFile(req.file.buffer, req.file.originalname || 'note-vocale.webm', 'voice');
    const msg = await prisma.message.create({
      data: {
        threadId: thread.id, authorId: req.user!.id, authorName: await authorName(req.user!.id),
        id: messageId, kind: 'audio', fileUrl: url, audience: 'internal',
      },
    });
    void notifyMessage(req.user!.id, req.params.worksiteId!, msg).catch(() => {});
    res.status(201).json({ message: msg });
  }),
);

type WaKind = 'photo' | 'video' | 'audio' | 'file';
/** Range un média WhatsApp au bon moment du fil et renvoie son type. */
async function storeWhatsappMedia(threadId: string, authorName: string, attach: string, buf: Uint8Array, createdAt: Date): Promise<WaKind> {
  const ext = attach.toLowerCase().split('.').pop() ?? '';
  if (['jpg', 'jpeg', 'png', 'webp'].includes(ext)) {
    const img = await storeImage(Buffer.from(buf));
    await prisma.message.create({ data: { threadId, authorName, kind: 'photo', fileUrl: img.url, thumbUrl: img.thumbUrl, source: 'whatsapp', audience: 'internal', createdAt } });
    return 'photo';
  }
  const kind: WaKind = ['mp4', 'mov', '3gp'].includes(ext) ? 'video' : ['opus', 'ogg', 'm4a', 'mp3', 'wav', 'aac', 'amr'].includes(ext) ? 'audio' : 'file';
  const url = storeFile(Buffer.from(buf), attach, 'whatsapp');
  await prisma.message.create({ data: { threadId, authorName, kind, fileUrl: url, body: kind === 'file' ? attach : undefined, source: 'whatsapp', audience: 'internal', createdAt } });
  return kind;
}

/**
 * Import WhatsApp en plusieurs envois, pour les exports trop lourds pour un seul envoi (> 500 Mo) :
 * le navigateur lit le zip lui-même et envoie d'abord la discussion (.txt), puis chaque média un par un.
 * Même adresse que l'import classique (?step=start|media|finish), donc mêmes réglages côté proxy.
 */
interface WaSession {
  worksiteId: string; threadId: string; expires: number;
  pending: Map<string, { author: string; createdAt: Date }>;
  counts: { texts: number; photos: number; videos: number; audios: number; files: number; skipped: number };
  warnings: string[];
}
const waSessions = new Map<string, WaSession>();
function waSession(worksiteId: string, importId: string): WaSession {
  const s = waSessions.get(importId);
  if (!s || s.worksiteId !== worksiteId || s.expires < Date.now()) throw new HttpError(404, 'Import expiré : relance-le.');
  s.expires = Date.now() + 6 * 3600_000;
  return s;
}

async function stagedWhatsappImport(req: Request, res: Response) {
  const worksiteId = req.params.worksiteId!;
  const step = String(req.query.step);
  for (const [k, v] of waSessions) if (v.expires < Date.now()) waSessions.delete(k);

  if (step === 'start') {
    if (!req.file) throw new HttpError(422, 'Discussion (.txt) manquante.');
    const thread = await ensureThread(worksiteId);
    const msgs = parseWhatsAppChat(req.file.buffer.toString('utf8'));
    const people = await prisma.person.findMany({ where: { active: true }, select: { id: true, firstName: true, lastName: true, displayName: true } });
    const matchAuthor = buildWhatsAppAuthorMatcher(people);
    await prisma.message.deleteMany({ where: { threadId: thread.id, source: 'whatsapp' } });
    const s: WaSession = { worksiteId, threadId: thread.id, expires: Date.now() + 6 * 3600_000, pending: new Map(), counts: { texts: 0, photos: 0, videos: 0, audios: 0, files: 0, skipped: 0 }, warnings: [] };
    const texts: { threadId: string; authorName: string; kind: string; body: string; source: string; audience: string; createdAt: Date }[] = [];
    let lastAt = 0;
    for (const msg of msgs) {
      if (!msg.author) continue;
      const body = msg.body.trim();
      if (!msg.attach && (WHATSAPP_SKIP_BODY.has(body) || body === '')) continue;
      const who = matchAuthor(msg.author);
      const at = Math.max(msg.at.getTime(), lastAt + 1);
      lastAt = at;
      if (body) texts.push({ threadId: thread.id, authorName: who.label, kind: 'text', body, source: 'whatsapp', audience: 'internal', createdAt: new Date(at) });
      if (msg.attach) {
        if (body) lastAt = at + 1;
        s.pending.set(msg.attach.toLowerCase(), { author: who.label, createdAt: new Date(lastAt) });
      }
    }
    for (let i = 0; i < texts.length; i += 500) await prisma.message.createMany({ data: texts.slice(i, i + 500) });
    s.counts.texts = texts.length;
    const importId = randomUUID();
    waSessions.set(importId, s);
    res.status(201).json({ importId, media: [...s.pending.keys()] });
    return;
  }

  const importId = String(req.query.importId ?? '');
  const s = waSession(worksiteId, importId);
  if (step === 'media') {
    if (!req.file) throw new HttpError(422, 'Média manquant.');
    const original = req.file.originalname.split('/').pop()!;
    const p = s.pending.get(original.toLowerCase());
    if (!p) { res.json({ ok: true, ignored: true }); return; }
    s.pending.delete(original.toLowerCase());
    try {
      const kind = await storeWhatsappMedia(s.threadId, p.author, original, req.file.buffer, p.createdAt);
      s.counts[`${kind}s` as 'photos' | 'videos' | 'audios' | 'files']++;
    } catch {
      s.counts.skipped++; s.warnings.push(`${original} — média illisible`);
    }
    res.json({ ok: true });
    return;
  }
  if (step === 'finish') {
    for (const name of s.pending.keys()) { s.counts.skipped++; s.warnings.push(`${name} — média absent du zip`); }
    waSessions.delete(importId);
    res.json({ imported: s.counts, warnings: s.warnings.slice(0, 30) });
    return;
  }
  throw new HttpError(400, 'Étape inconnue.');
}

/**
 * Importe un export WhatsApp (zip contenant le .txt de discussion + les
 * médias) directement dans le fil de ce chantier : les messages vont dans
 * le chat, les photos/vidéos/fichiers dans les pièces jointes. Idempotent :
 * relance l'import écrase le précédent (messages source "whatsapp" du fil).
 */
threadRouter.post(
  '/import-whatsapp',
  requireAuth(...FIELD_OFFICE),
  (req, res, next) => uploadZip.single(req.query.step ? 'file' : 'zip')(req, res, (err) => {
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') return next(new HttpError(413, 'ZIP trop volumineux : 500 Mo maximum.'));
    next(err);
  }),
  asyncHandler(async (req, res) => {
    if (req.query.step) return stagedWhatsappImport(req, res);
    const worksiteId = req.params.worksiteId!;
    if (!req.file) throw new HttpError(422, 'Aucun fichier');
    const thread = await ensureThread(worksiteId);

    let entries: Record<string, Uint8Array>;
    try {
      entries = unzipSync(new Uint8Array(req.file.buffer));
    } catch {
      throw new HttpError(422, 'Fichier zip illisible.');
    }

    const fileNames = Object.keys(entries).filter((n) => !n.endsWith('/'));
    const txtCandidates = fileNames.filter((n) => n.toLowerCase().endsWith('.txt'));
    const txtName = txtCandidates.find((n) => /chat|discussion/i.test(n)) ?? txtCandidates[0];
    if (!txtName) throw new HttpError(422, 'Aucun fichier .txt trouvé dans le zip (export de discussion WhatsApp attendu).');

    const text = Buffer.from(entries[txtName]!).toString('utf8');
    const msgs = parseWhatsAppChat(text);

    const byBasename = new Map<string, Uint8Array>();
    for (const n of fileNames) byBasename.set(n.split('/').pop()!.toLowerCase(), entries[n]!);

    const people = await prisma.person.findMany({
      where: { active: true },
      select: { id: true, firstName: true, lastName: true, displayName: true },
    });
    const matchAuthor = buildWhatsAppAuthorMatcher(people);

    // idempotent : un nouvel import remplace le précédent pour ce fil
    await prisma.message.deleteMany({ where: { threadId: thread.id, source: 'whatsapp' } });

    let texts = 0, photos = 0, videos = 0, audios = 0, files = 0, skipped = 0;
    const warnings: string[] = [];
    let lastAt = 0; // garantit un ordre chronologique strict même en cas de rafale à la même minute

    for (const msg of msgs) {
      if (!msg.author) continue; // ligne système (création de groupe, chiffrement…)
      const body = msg.body.trim();
      if (!msg.attach && (WHATSAPP_SKIP_BODY.has(body) || body === '')) continue;
      const who = matchAuthor(msg.author);
      const at = Math.max(msg.at.getTime(), lastAt + 1);
      lastAt = at;
      let createdAt = new Date(at);

      if (!msg.attach) {
        await prisma.message.create({ data: { threadId: thread.id, authorName: who.label, kind: 'text', body, source: 'whatsapp', audience: 'internal', createdAt } });
        texts++;
        continue;
      }
      const buf = byBasename.get(msg.attach.toLowerCase());
      if (!buf) { skipped++; warnings.push(`${msg.attach} — média absent du zip`); continue; }
      // légende d'une photo/vidéo (export iPhone) : message texte juste avant le média
      if (body) {
        await prisma.message.create({ data: { threadId: thread.id, authorName: who.label, kind: 'text', body, source: 'whatsapp', audience: 'internal', createdAt } });
        texts++;
        lastAt = at + 1;
        createdAt = new Date(lastAt);
      }
      const ext = msg.attach.toLowerCase().split('.').pop() ?? '';
      try {
        if (['jpg', 'jpeg', 'png', 'webp'].includes(ext)) {
          const img = await storeImage(Buffer.from(buf));
          await prisma.message.create({ data: { threadId: thread.id, authorName: who.label, kind: 'photo', fileUrl: img.url, thumbUrl: img.thumbUrl, source: 'whatsapp', audience: 'internal', createdAt } });
          photos++;
        } else if (['mp4', 'mov', '3gp'].includes(ext)) {
          const url = storeFile(Buffer.from(buf), msg.attach, 'whatsapp');
          await prisma.message.create({ data: { threadId: thread.id, authorName: who.label, kind: 'video', fileUrl: url, source: 'whatsapp', audience: 'internal', createdAt } });
          videos++;
        } else if (['opus', 'ogg', 'm4a', 'mp3', 'wav', 'aac', 'amr'].includes(ext)) {
          const url = storeFile(Buffer.from(buf), msg.attach, 'whatsapp');
          await prisma.message.create({ data: { threadId: thread.id, authorName: who.label, kind: 'audio', fileUrl: url, source: 'whatsapp', audience: 'internal', createdAt } });
          audios++;
        } else {
          const url = storeFile(Buffer.from(buf), msg.attach, 'whatsapp');
          await prisma.message.create({ data: { threadId: thread.id, authorName: who.label, kind: 'file', fileUrl: url, body: msg.attach, source: 'whatsapp', audience: 'internal', createdAt } });
          files++;
        }
      } catch {
        skipped++;
        warnings.push(`${msg.attach} — média illisible`);
      }
    }

    res.status(201).json({ imported: { texts, photos, videos, audios, files, skipped }, warnings: warnings.slice(0, 30) });
  }),
);

/** Gère les participants (les ouvriers concernés). */
threadRouter.put(
  '/participants',
  requireAuth(...STAFF),
  asyncHandler(async (req, res) => {
    const worksiteId = req.params.worksiteId!;
    const thread = await ensureThread(worksiteId);
    const ids: string[] = Array.isArray(req.body.personIds) ? req.body.personIds : [];
    await prisma.threadParticipant.deleteMany({ where: { threadId: thread.id } });
    if (ids.length) {
      await prisma.threadParticipant.createMany({
        data: ids.map((personId) => ({ threadId: thread.id, personId })),
      });
    }
    res.json({ ok: true });
  }),
);

/** Clôture / réouvre le fil (= chantier terminé côté terrain). */
threadRouter.post(
  '/close',
  requireAuth(...STAFF),
  asyncHandler(async (req, res) => {
    const worksiteId = req.params.worksiteId!;
    const thread = await ensureThread(worksiteId);
    const closing = req.body.reopen !== true;
    await prisma.thread.update({ where: { id: thread.id }, data: { closedAt: closing ? new Date() : null } });
    await prisma.message.create({
      data: {
        threadId: thread.id,
        authorId: req.user!.id,
        authorName: await authorName(req.user!.id),
        kind: 'status',
        body: closing ? 'Chantier signalé terminé' : 'Fil réouvert',
        audience: 'internal',
      },
    });
    if (closing) {
      await prisma.worksite.update({ where: { id: worksiteId }, data: { status: 'done' } });
      await refreshWorksiteStatus(worksiteId, 'field-done'); // terminé → à facturer (ou facturé / clôturé si déjà réglé)
    }
    res.json({ ok: true });
  }),
);

/* -------------------------------------------------------------- fil client */

/** Le fil client de ce chantier (ce que le client voit/poste depuis le portail). */
threadRouter.get(
  '/client',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const worksiteId = req.params.worksiteId!;
    const thread = await ensureThread(worksiteId);
    const messages = await prisma.message.findMany({
      // ce que le client voit vraiment dans son portail : les messages qui lui sont
      // destinés + les photos/vidéos internes explicitement partagées (voir portal.ts)
      where: { threadId: thread.id, OR: [{ audience: 'client' }, { sharedWithClient: true }] },
      orderBy: { createdAt: 'asc' },
    });
    res.json({ thread, messages });
  }),
);

/** Le bureau répond au client depuis l'app (pas besoin du portail). */
threadRouter.post(
  '/client/messages',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const worksiteId = req.params.worksiteId!;
    const thread = await ensureThread(worksiteId);
    const body = String(req.body.body ?? '').trim();
    if (!body) throw new HttpError(422, 'Message vide');
    const msg = await prisma.message.create({
      data: { threadId: thread.id, authorId: req.user!.id, authorName: await authorName(req.user!.id), kind: 'text', body, audience: 'client' },
    });
    res.status(201).json({ message: msg });
  }),
);

/** Classe d'un coup plusieurs photos/vidéos dans le dossier d'un étage / lot (ou les retire de tout dossier : unitId null). */
threadRouter.patch(
  '/messages/unit-bulk',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const thread = await ensureThread(req.params.worksiteId!);
    const ids = Array.isArray(req.body?.ids) ? (req.body.ids as unknown[]).map(String).slice(0, 5000) : [];
    if (!ids.length) throw new HttpError(422, 'Aucune photo sélectionnée');
    const unitId = req.body?.unitId ? String(req.body.unitId) : null;
    if (unitId) {
      const ws = await prisma.worksite.findUnique({ where: { id: req.params.worksiteId }, select: { acpId: true } });
      const unit = await prisma.buildingUnit.findUnique({ where: { id: unitId }, select: { acpId: true } });
      if (!unit || !ws?.acpId || unit.acpId !== ws.acpId) throw new HttpError(422, 'Ce lot n’appartient pas à l’immeuble du chantier');
    }
    const r = await prisma.message.updateMany({ where: { id: { in: ids }, threadId: thread.id, kind: { in: ['photo', 'video'] } }, data: { unitId } });
    res.json({ updated: r.count, unitId });
  }),
);

/** Partage (ou retire) d'un coup plusieurs photos/vidéos dans la galerie du client (sélection multiple côté bureau). */
threadRouter.patch(
  '/messages/share-bulk',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const thread = await ensureThread(req.params.worksiteId!);
    const ids = Array.isArray(req.body?.ids) ? (req.body.ids as unknown[]).map(String).slice(0, 5000) : [];
    if (!ids.length) throw new HttpError(422, 'Aucune photo sélectionnée');
    const shared = req.body?.shared !== false;
    const r = await prisma.message.updateMany({
      where: { id: { in: ids }, threadId: thread.id, kind: { in: ['photo', 'video'] } },
      data: { sharedWithClient: shared },
    });
    res.json({ updated: r.count, shared });
  }),
);

/** Partage (ou retire) une photo/vidéo interne dans la galerie visible du client. */
threadRouter.patch(
  '/messages/:id/share',
  requireAuth(...OFFICE),
  asyncHandler(async (req, res) => {
    const worksiteId = req.params.worksiteId!;
    const thread = await ensureThread(worksiteId);
    const msg = await prisma.message.findFirst({ where: { id: req.params.id, threadId: thread.id } });
    if (!msg) throw new HttpError(404, 'Message introuvable');
    if (msg.kind !== 'photo' && msg.kind !== 'video') throw new HttpError(422, 'Seules les photos/vidéos peuvent être partagées.');
    const shared = req.body?.shared !== false;
    const updated = await prisma.message.update({ where: { id: msg.id }, data: { sharedWithClient: shared } });
    res.json({ message: updated });
  }),
);

/**
 * Envoie une facture depuis le fil (photo ou PDF) : jointe au fil interne ET
 * loggée en brouillon dans les achats (source "chat") pour vérification par le
 * bureau — jamais publiée telle quelle, juste une piste de dépense à confirmer.
 */
threadRouter.post(
  '/invoice',
  requireAuth(...STAFF),
  upload.single('file'),
  asyncHandler(async (req, res) => {
    const worksiteId = req.params.worksiteId!;
    if (!req.file) throw new HttpError(422, 'Aucun fichier');
    const thread = await ensureThread(worksiteId);
    const isImage = /^image\/(jpe?g|png|webp|heic)$/.test(req.file.mimetype);
    const isPdf = req.file.mimetype === 'application/pdf';
    if (!isImage && !isPdf) throw new HttpError(422, 'Format accepté : photo ou PDF.');

    let fileUrl: string;
    let thumbUrl: string | undefined;
    if (isImage) {
      const img = await storeImage(req.file.buffer);
      fileUrl = img.url;
      thumbUrl = img.thumbUrl;
    } else {
      fileUrl = storeFile(req.file.buffer, req.file.originalname || 'facture.pdf', 'expenses');
    }

    const extraction = isPdf ? await extractDocumentInfo(req.file.buffer, req.file.mimetype) : null;
    const date = extraction?.issuedOn ? new Date(extraction.issuedOn) : new Date();
    const ht = extraction?.totalHt ?? (extraction?.totalTtc != null ? Math.round((extraction.totalTtc / (1 + (extraction.vatRate ?? 0.21))) * 100) / 100 : 0);
    const expense = await prisma.ledgerEntry.create({
      data: {
        ...deriveYM(date),
        date,
        dueDate: extraction?.dueOn ? new Date(extraction.dueOn) : null,
        direction: 'purchase',
        docType: "Facture d'achat",
        docNumber: extraction?.docNumber ?? null,
        worksiteId,
        contactId: extraction?.contactId ?? null,
        ht,
        ttc: extraction?.totalTtc ?? null,
        vatRate: extraction?.vatRate ?? null,
        pdfPath: fileUrl,
        paymentStatus: 'Non payé',
        source: 'chat',
        createdById: req.user!.id,
      },
    });

    const msg = await prisma.message.create({
      data: {
        threadId: thread.id,
        authorId: req.user!.id,
        authorName: await authorName(req.user!.id),
        kind: isImage ? 'photo' : 'file',
        body: isImage
          ? 'Facture envoyée — ajoutée aux achats, à vérifier'
          : (req.file.originalname || 'Facture') + ' — ajoutée aux achats, à vérifier',
        fileUrl,
        thumbUrl,
        audience: 'internal',
      },
    });
    res.status(201).json({ message: msg, expenseId: expense.id });
  }),
);

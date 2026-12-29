import { assertLoginAllowed, recordLoginFailure, clearLoginFailures } from '../lib/login-throttle.js';
import { randomInt } from 'node:crypto';
import { hashPassword, verifyPassword } from '../lib/auth.js';
import { Router, type Request, type Response } from 'express';
import path from 'node:path';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { once } from 'node:events';
import sharp from 'sharp';
import { Zip, ZipPassThrough } from 'fflate';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import jwt from 'jsonwebtoken';
import { requestBriefInput, portalStatusLabel } from '@jjd/shared';
import multer from 'multer';
import {
  WORKSITE_STATUS_LABEL, WORKSITE_PRIORITY_LABEL, DOC_KIND_LABEL, WORKSITE_PROGRESS_PCT,
  INTERVENTION_PROBLEM_TYPES, INTERVENTION_PROBLEM_TYPE_LABEL,
  type WorksiteStatus, type WorksitePriority,
} from '@jjd/shared';
import { prisma } from '../db.js';
import { insensitive } from '../lib/search.js';
import { env } from '../env.js';
import { asyncHandler, HttpError } from '../lib/http.js';
import { sendMail } from '../lib/mail.js';
import { attachPortalUser, requirePortal, signPortalToken, demoPortalBlocked, demoShortcutAllowed, worksiteScope, buildingScope, portalFull, type PortalUser } from '../lib/portal.js';
import { unitDisplay } from '../lib/units.js';
import { renderPvPdf } from './pv.js';
import { UPLOADS_DIR, storeImage, storeFile } from '../lib/media.js';
import { LOCALES, translateUiStrings } from '../lib/translate.js';
import { getCompany, creditedTtcMap } from '../lib/documents.js';
import { documentDueTtc } from '../lib/figures.js';
import { sanitizeLineHtml } from '../lib/sanitize.js';
import { renderEpcQrDataUrl, isValidBelgianIban } from '../lib/epc-qr.js';
import { getDocPdfBuffer } from './documents.js';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

export const portalRouter = Router();
portalRouter.use(attachPortalUser);

// Voir la note dans routes/documents.ts : dérivé de UPLOADS_DIR, pas d'un chemin relatif
// au fichier compilé (qui ne pointe pas au même endroit en dist/ qu'en dev).
const PORTAL_PDF_DIR = path.join(UPLOADS_DIR, 'documents');
const pdfBasename = (n: string) => path.basename(n);
const portalPdfPath = (safe: string) => path.join(PORTAL_PDF_DIR, safe);

// « En cours » pour le client = travaux pas encore finis (des travaux terminés mais pas encore facturés n'y sont plus)
const OPEN_STATUSES: WorksiteStatus[] = ['to_plan', 'scheduled', 'in_progress', 'on_hold'];
// les onglets de la liste des interventions regroupent les statuts internes comme le client les voit
const STATUS_GROUPS: Record<string, WorksiteStatus[]> = {
  open: OPEN_STATUSES,
  done: ['done', 'to_invoice'],
  invoiced: ['invoiced', 'closed'],
  lead: ['lead', 'quote_needed', 'quote_sent'],
};

// statut côté client : son parcours (demande → devis → travaux → facture à régler → réglé), jamais le
// vocabulaire interne (« À facturer », « Devis à faire »)
const wsLabel = (s: string, invoiceStatus?: string | null) => portalStatusLabel(s, invoiceStatus);
// travaux finis côté client : plus rien d'« urgent » à lui signaler
const CLIENT_DONE = ['done', 'to_invoice', 'invoiced', 'closed', 'refused', 'cancelled'];
const prioLabel = (p: string) => WORKSITE_PRIORITY_LABEL[p as WorksitePriority] ?? p;
const managerName = (m: { displayName: string | null; firstName: string } | null) =>
  m ? (m.displayName || m.firstName) : null;
const mSel = { select: { displayName: true, firstName: true } } as const;

/** Parcours vu par le client, en 5 étapes : 0 Demandée · 1 Devis · 2 Planifiée · 3 En cours · 4 Terminée (-1 = abandonné). */
function clientStage(status: string): number {
  if (status === 'lead' || status === 'quote_needed') return 0;
  if (status === 'quote_sent') return 1;
  if (status === 'to_plan' || status === 'scheduled') return 2;
  if (status === 'in_progress' || status === 'on_hold') return 3;
  if (status === 'done' || status === 'to_invoice' || status === 'invoiced' || status === 'closed') return 4;
  return -1;
}
/** Avancement réel d'un chantier en cours : part des tâches terminées, sinon des journées planifiées déjà passées, sinon le repère du statut. */
function realProgress(status: string, events: { startAt: Date; endAt: Date }[], tasks?: { done: number; total: number }): number {
  const base = WORKSITE_PROGRESS_PCT[status as WorksiteStatus] ?? 0;
  if (status !== 'in_progress') return base;
  if (tasks && tasks.total > 0) return Math.max(10, Math.min(95, Math.round((tasks.done / tasks.total) * 100)));
  if (events.length === 0) return base;
  const now = Date.now();
  const total = events.reduce((n, e) => n + Math.max(1, e.endAt.getTime() - e.startAt.getTime()), 0);
  const done = events.reduce((n, e) => n + Math.max(0, Math.min(now, e.endAt.getTime()) - e.startAt.getTime()), 0);
  return Math.max(10, Math.min(95, Math.round((done / total) * 100)));
}
const isInvoice = (k: string) => k === 'invoice' || k === 'deposit_invoice';

/** Les étapes du chantier telles que le client peut les suivre : les phases (pas les tâches internes), faites / en cours / à venir. */
async function clientPhases(worksiteId: string) {
  const phases = await prisma.worksiteTaskPhase.findMany({ where: { worksiteId }, orderBy: { position: 'asc' }, include: { tasks: { select: { status: true, dueOn: true } } } });
  let current = false;
  return phases.filter((p) => p.tasks.length > 0).map((p) => {
    const done = p.tasks.every((t) => t.status === 'done');
    const started = p.tasks.some((t) => t.status !== 'todo');
    const state: 'done' | 'current' | 'todo' = done ? 'done' : !current ? ((current = true), 'current') : 'todo';
    const due = p.tasks.map((t) => t.dueOn?.getTime() ?? 0).filter(Boolean);
    return { name: p.name, state, started, dueOn: due.length ? new Date(Math.max(...due)) : null };
  });
}

// Court repère "et maintenant ?" affiché sous l'avancement, comme la maquette
// ("Prochaine étape : contrôle des finitions") — dérivé du statut, pas d'un
// champ dédié (on n'a pas d'étapes datées en base pour l'instant).
const NEXT_STEP_LABEL: Partial<Record<WorksiteStatus, string>> = {
  lead: 'Étude de votre demande',
  quote_needed: 'Envoi du devis',
  quote_sent: 'Votre décision sur le devis',
  to_plan: 'Planification de l’intervention',
  scheduled: 'Début des travaux',
  in_progress: 'Poursuite des travaux',
  on_hold: 'Reprise des travaux',
  done: 'Contrôle des finitions',
  to_invoice: 'Envoi de la facture',
};

/** Compte client actif qui a le droit de se connecter (les comptes de démonstration sont refusés en production). */
async function findClient(email: string) {
  if (demoPortalBlocked(email)) return null;
  return prisma.user.findFirst({ where: { email, role: 'client', active: true } });
}

/* ---------------------------------------------------- connexion (lien magique) */

portalRouter.post(
  '/request-link',
  asyncHandler(async (req, res) => {
    const email = z.string().trim().email().parse(req.body?.email).toLowerCase();
    // anti mail-bombing : quelques demandes par adresse et par visiteur
    assertLoginAllowed(`portal:${email}`, req.ip || 'unknown');
    recordLoginFailure(`portal:${email}`, req.ip || 'unknown');
    const user = await findClient(email);
    // réponse identique que le compte existe ou non (anti-énumération)
    let devToken: string | undefined;
    if (user) {
      const token = nanoid(40);
      await prisma.loginToken.create({
        data: { token, email, expiresAt: new Date(Date.now() + 30 * 60_000) },
      });
      const link = `${env.webUrl}/portail/connexion?token=${token}`;
      await sendMail(
        email,
        'Votre accès à l’espace client JJD Consult',
        `Bonjour,\n\nVoici votre lien de connexion (valable 30 minutes) :\n${link}\n\nJJD Consult`,
      );
      // raccourci de connexion : en dev, ou pour les comptes de démonstration
      // (jamais pour un vrai client — eux reçoivent le lien par e-mail).
      if (process.env.NODE_ENV !== 'production' || demoShortcutAllowed(email)) devToken = token;
    }
    res.json({ ok: true, devToken });
  }),
);

/** Connexion réussie au portail : date de dernière connexion + une ligne dans le Journal d'activité (qui, quand, comment). */
async function markPortalLogin(userId: string, method: 'lien' | 'code' | 'mot de passe') {
  await prisma.user.update({ where: { id: userId }, data: { lastLoginAt: new Date() } });
  await prisma.auditLog.create({ data: { actorId: userId, action: 'portal.login', entity: 'portail', entityId: userId, meta: { method } } }).catch(() => undefined);
}

portalRouter.post(
  '/verify',
  asyncHandler(async (req, res) => {
    const token = String(req.body?.token ?? '');
    const row = await prisma.loginToken.findUnique({ where: { token } });
    if (!row || row.usedAt || row.expiresAt < new Date()) throw new HttpError(400, 'Lien invalide ou expiré');
    const user = await findClient(row.email);
    if (!user) throw new HttpError(400, 'Compte introuvable');
    await prisma.loginToken.update({ where: { token }, data: { usedAt: new Date() } });
    await markPortalLogin(user.id, 'lien');
    res.json({ token: signPortalToken(user.id) });
  }),
);

/* --------------------------------------- connexion par code à 6 chiffres (appli mobile) */

// Un lien de 40 caractères est inutilisable dans une appli : on envoie un code court, stocké dans
// la table LoginToken existante (token = `code:<email>:<code>`), valable 10 minutes, à usage unique.
portalRouter.post(
  '/request-code',
  asyncHandler(async (req, res) => {
    const email = z.string().trim().email().parse(req.body?.email).toLowerCase();
    assertLoginAllowed(`portal:${email}`, req.ip || 'unknown');
    recordLoginFailure(`portal:${email}`, req.ip || 'unknown');
    const user = await findClient(email);
    // réponse identique que le compte existe ou non (anti-énumération)
    let devCode: string | undefined;
    if (user) {
      // les anciens codes encore valables de cette adresse ne servent plus
      await prisma.loginToken.updateMany({
        where: { email, usedAt: null, token: { startsWith: `code:${email}:` } },
        data: { usedAt: new Date() },
      });
      let code = '';
      for (let i = 0; i < 5; i++) {
        code = String(randomInt(0, 1_000_000)).padStart(6, '0');
        if (!(await prisma.loginToken.findUnique({ where: { token: `code:${email}:${code}` } }))) break;
      }
      await prisma.loginToken.create({
        data: { token: `code:${email}:${code}`, email, expiresAt: new Date(Date.now() + 10 * 60_000) },
      });
      await sendMail(
        email,
        'Votre code de connexion JJD Consult',
        `Bonjour,\n\nVotre code de connexion JJD : ${code} (valable 10 minutes).\n\nSi vous n’êtes pas à l’origine de cette demande, ignorez ce message.\n\nJJD Consult`,
      );
      // comptes de démonstration uniquement (pas de vraie boîte mail), même en production
      if (demoShortcutAllowed(email)) devCode = code;
    }
    res.json({ ok: true, devCode });
  }),
);

portalRouter.post(
  '/verify-code',
  asyncHandler(async (req, res) => {
    const email = z.string().trim().email().parse(req.body?.email).toLowerCase();
    const code = String(req.body?.code ?? '').trim();
    const ip = req.ip || 'unknown';
    assertLoginAllowed(`portalcode:${email}`, ip);
    const invalid = () => { recordLoginFailure(`portalcode:${email}`, ip); return new HttpError(400, 'Code invalide ou expiré'); };
    if (!/^\d{6}$/.test(code)) throw invalid();
    const token = `code:${email}:${code}`;
    const row = await prisma.loginToken.findUnique({ where: { token } });
    if (!row || row.usedAt || row.expiresAt < new Date()) throw invalid();
    const user = await findClient(email);
    if (!user) throw invalid();
    // usage unique, même si deux requêtes arrivent en même temps
    const claimed = await prisma.loginToken.updateMany({ where: { token, usedAt: null }, data: { usedAt: new Date() } });
    if (claimed.count !== 1) throw invalid();
    clearLoginFailures(`portalcode:${email}`);
    await markPortalLogin(user.id, 'code');
    res.json({ token: signPortalToken(user.id) });
  }),
);

/* ------------------------------------------------------- connexion par mot de passe */

// Les comptes clients ont un hash aléatoire tant qu'aucun mot de passe n'a été choisi ; les mots de passe
// choisis ici font au moins 10 caractères. Impossible de savoir sans migration si un mot de passe a été défini.
portalRouter.post(
  '/login',
  asyncHandler(async (req, res) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    const password = String(req.body?.password ?? '');
    const ip = req.ip || 'unknown';
    assertLoginAllowed(`portalpwd:${email}`, ip);
    const user = email && password.length <= 200
      ? await findClient(email)
      : null;
    const ok = user ? await verifyPassword(password, user.passwordHash) : false;
    if (!user || !ok) {
      recordLoginFailure(`portalpwd:${email}`, ip);
      throw new HttpError(401, 'Identifiant ou mot de passe incorrect');
    }
    clearLoginFailures(`portalpwd:${email}`);
    await markPortalLogin(user.id, 'mot de passe');
    res.json({ token: signPortalToken(user.id), hasPassword: true });
  }),
);

portalRouter.post(
  '/password',
  requirePortal,
  asyncHandler(async (req, res) => {
    const u = req.portalUser!;
    const ip = req.ip || 'unknown';
    assertLoginAllowed(`portalpwdset:${u.id}`, ip);
    const input = z.object({
      password: z.string().min(10, 'Au moins 10 caractères').max(200),
      currentPassword: z.string().max(200).optional(),
    }).parse(req.body);
    // un ancien mot de passe fourni doit être le bon ; sans lui (après connexion par code), on accepte
    if (input.currentPassword) {
      const row = await prisma.user.findUnique({ where: { id: u.id }, select: { passwordHash: true } });
      if (!row || !(await verifyPassword(input.currentPassword, row.passwordHash))) {
        recordLoginFailure(`portalpwdset:${u.id}`, ip);
        throw new HttpError(403, 'Mot de passe actuel incorrect');
      }
    } else {
      recordLoginFailure(`portalpwdset:${u.id}`, ip);
    }
    await prisma.user.update({ where: { id: u.id }, data: { passwordHash: await hashPassword(input.password) } });
    res.json({ ok: true });
  }),
);

portalRouter.get(
  '/me',
  requirePortal,
  asyncHandler(async (req, res) => {
    const u = req.portalUser!;
    res.json({
      user: {
        email: u.email, label: u.label, locale: u.locale,
        isSyndic: !!u.syndicId,
        isPromoter: !!u.promoterId,
        access: u.access,
        teamRole: u.teamRole,
        canValidate: u.canValidate,
        canRequest: u.canRequest,
        guestOnly: u.guestOnly,
        // peut ouvrir un dossier à quelqu'un d'autre (ex. le locataire)
        canInvite: !u.guestOnly && u.access === 'full',
        scopeLabel: u.guestOnly ? 'Accès invité' : u.buildingName ?? (u.syndicId || u.promoterId ? 'Portefeuille' : null),
        // syndic/promoteur : portefeuille d'immeubles/projets — building : résident d'un immeuble — client : particulier, projet(s) en direct
        scope: u.syndicId ? 'syndic' : u.promoterId ? 'promoter' : u.buildingId ? 'building' : 'client',
      },
    });
  }),
);

/* ------------------------------------------------------------- vue d'ensemble */

portalRouter.get(
  '/dashboard',
  requirePortal,
  asyncHandler(async (req, res) => {
    const u = req.portalUser!;
    const scope = worksiteScope(u);

    const scopeKind = u.syndicId ? 'syndic' : u.promoterId ? 'promoter' : u.buildingId ? 'building' : 'client';
    // syndic ET promoteur ont tous les deux une vue "portefeuille" (plusieurs immeubles/projets
    // en avant sur l'accueil, cf. maquette) — seul "building" (résident) et "client" (projet en
    // direct) n'en ont pas.
    const isPortfolio = scopeKind === 'syndic' || scopeKind === 'promoter';
    const [buildingCount, worksites, quotes, events, docs, portfolioBuildings] = await Promise.all([
      prisma.contact.count({ where: buildingScope(u) }),
      prisma.worksite.findMany({
        where: scope,
        orderBy: { updatedAt: 'desc' },
        include: {
          acp: { select: { id: true, name: true, photoThumbUrl: true, address: true, city: true } },
          manager: mSel,
          // dernière facture émise : sert à afficher payé/impayé à côté du statut chantier
          // ("Facturé" ou "Clôturé" ne dit pas au syndic si l'argent est vraiment arrivé)
          documents: { where: { kind: { in: ['invoice', 'deposit_invoice'] }, number: { not: null } }, orderBy: { issuedOn: 'desc' }, take: 1, select: { status: true } },
        },
      }),
      prisma.document.findMany({
        where: { kind: 'quote', status: 'sent', number: { not: null }, worksite: scope },
        orderBy: { issuedOn: 'desc' },
        include: { worksite: { select: { id: true, ref: true, acp: { select: { name: true } } } } },
      }),
      prisma.planningEvent.findMany({
        where: { worksite: scope, endAt: { gte: startOfWeek(new Date()) }, startAt: { lt: addDays(startOfWeek(new Date()), 21) } },
        orderBy: { startAt: 'asc' },
        include: { worksite: { select: { id: true, ref: true, acp: { select: { name: true } } } } },
      }),
      prisma.document.findMany({
        where: { number: { not: null }, worksite: scope },
        orderBy: [{ issuedOn: 'desc' }, { createdAt: 'desc' }],
        take: 6,
        include: { worksite: { select: { acp: { select: { name: true } } } } },
      }),
      // portefeuille avec photos, en avant sur l'accueil comme la maquette — n'a de sens
      // que pour un syndic/promoteur gérant plusieurs immeubles/projets (cf. nav portfolio: true).
      isPortfolio ? prisma.contact.findMany({
        where: buildingScope(u),
        orderBy: { name: 'asc' },
        take: 4,
        include: { acpWorksites: { where: scope, select: { id: true, status: true } } },
      }) : Promise.resolve([]),
    ]);

    const full0 = portalFull(u);
    // ce qui attend une action du client : devis à accepter, factures à régler, signalements de résidents (syndic)
    const [unpaid, newRequests, wsEvents] = await Promise.all([
      full0 ? prisma.document.findMany({
        where: { kind: { in: ['invoice', 'deposit_invoice'] }, number: { not: null }, status: { in: ['sent', 'overdue', 'partial'] }, worksite: scope },
        orderBy: { dueOn: 'asc' }, take: 6,
        include: { worksite: { select: { id: true, ref: true, title: true, acp: { select: { name: true } } } } },
      }) : Promise.resolve([]),
      u.syndicId || u.promoterId ? prisma.crmOpportunity.findMany({
        where: { source: 'portail', stage: 'to_prospect', worksiteId: null, acpId: { in: (await prisma.contact.findMany({ where: buildingScope(u), select: { id: true } })).map((b) => b.id) } },
        orderBy: { createdAt: 'desc' }, take: 5, include: { acp: { select: { name: true } } },
      }) : Promise.resolve([]),
      // tous les passages planifiés des chantiers ouverts : prochain passage + avancement réel
      prisma.planningEvent.findMany({
        where: { worksite: { AND: [scope, { status: { in: ['to_plan', 'scheduled', 'in_progress', 'on_hold', 'done'] } }] } },
        select: { worksiteId: true, startAt: true, endAt: true, allDay: true, title: true },
        orderBy: { startAt: 'asc' },
      }),
    ]);
    const creditedUnpaid = await creditedTtcMap(unpaid.map((d) => d.id));
    const evBy = new Map<string, { startAt: Date; endAt: Date; allDay: boolean; title: string | null }[]>();
    for (const e of wsEvents) if (e.worksiteId) { const l = evBy.get(e.worksiteId) ?? []; l.push(e); evBy.set(e.worksiteId, l); }
    const nextVisit = (id: string) => {
      const e = (evBy.get(id) ?? []).find((x) => x.endAt.getTime() >= Date.now());
      return e ? { startAt: e.startAt, endAt: e.endAt, allDay: e.allDay } : null;
    };
    const todo = [
      ...quotes.map((d) => ({ kind: 'quote' as const, id: d.id, title: d.title ?? `Devis ${d.number}`, building: d.worksite?.acp?.name ?? null, amount: d.totalTtc, date: d.issuedOn, due: d.dueOn, href: `/portail/devis/${d.id}` })),
      ...unpaid.map((d) => ({ kind: 'invoice' as const, id: d.id, title: d.worksite?.title ?? `${DOC_KIND_LABEL[d.kind] ?? 'Facture'} ${d.number}`, number: d.number, building: d.worksite?.acp?.name ?? null, amount: documentDueTtc(d, creditedUnpaid.get(d.id) ?? 0), date: d.issuedOn, due: d.dueOn, overdue: d.status === 'overdue' || (!!d.dueOn && d.dueOn.getTime() < Date.now()), href: `/portail/documents?payer=${d.id}` })),
      ...newRequests.map((r) => ({ kind: 'request' as const, id: r.id, title: r.title, building: r.acp?.name ?? null, amount: null, date: r.createdAt, due: null, href: '/portail/interventions' })),
    ];

    const open = worksites.filter((w) => OPEN_STATUSES.includes(w.status as WorksiteStatus));
    const urgent = open.filter((w) => (w.priority === 'high' || w.priority === 'urgent') && !CLIENT_DONE.includes(w.status));
    const full = portalFull(u);
    // Client particulier (pas syndic, pas résident d'un immeuble) avec un seul chantier ouvert :
    // on met en avant sa progression, comme la maquette ("Avancement des travaux").
    // (un chantier fini mais pas encore facturé garde sa carte d'avancement, à 100 %)
    const followed = worksites.filter((w) => [...OPEN_STATUSES, 'done', 'to_invoice'].includes(w.status));
    const single = scopeKind === 'client' && followed.length === 1 ? followed[0]! : null;
    const covers = await coverByWorksite(worksites.slice(0, 6).map((w) => w.id).concat(single ? [single.id] : []));
    const singleProject = single ? {
      id: single.id, ref: single.ref, title: single.title,
      building: single.acp?.name ?? null,
      address: [single.acp?.address, single.acp?.city].filter(Boolean).join(', ') || null,
      photoThumbUrl: covers.get(single.id) ?? single.acp?.photoThumbUrl ?? null,
      status: single.status, statusLabel: wsLabel(single.status, single.documents[0]?.status),
      progressPct: realProgress(single.status, evBy.get(single.id) ?? [], await prisma.worksiteTask.groupBy({ by: ['status'], where: { worksiteId: single.id }, _count: true }).then((g) => ({ done: g.filter((x) => x.status === 'done').reduce((n, x) => n + x._count, 0), total: g.reduce((n, x) => n + x._count, 0) }))),
      nextStep: NEXT_STEP_LABEL[single.status as WorksiteStatus] ?? null,
      manager: managerName(single.manager),
      stage: clientStage(single.status),
      phases: await clientPhases(single.id),
      nextVisit: nextVisit(single.id),
      startedOn: single.startedOn ?? (evBy.get(single.id)?.[0]?.startAt ?? null),
      plannedEnd: (evBy.get(single.id) ?? []).at(-1)?.endAt ?? single.endedOn ?? null,
    } : null;

    return res.json({
      greeting: { name: u.label, isSyndic: !!u.syndicId, isPromoter: !!u.promoterId, access: u.access, scopeLabel: u.buildingName },
      singleProject,
      portfolio: portfolioBuildings.map((b) => ({
        id: b.id, name: b.name, city: b.city, lotCount: b.lotCount, photoThumbUrl: b.photoThumbUrl,
        open: b.acpWorksites.filter((w) => OPEN_STATUSES.includes(w.status as WorksiteStatus)).length,
      })),
      kpis: {
        buildings: buildingCount,
        interventionsActive: open.length,
        quotesToValidate: full ? quotes.length : null,
        urgent: urgent.length,
      },
      urgentItems: urgent.slice(0, 4).map((w) => ({
        id: w.id, ref: w.ref, title: w.title, building: w.acp?.name ?? null,
        statusLabel: wsLabel(w.status, w.documents[0]?.status), priority: w.priority,
      })),
      recentInterventions: worksites.slice(0, 6).map((w) => ({
        coverUrl: covers.get(w.id) ?? null,
        id: w.id, ref: w.ref, title: w.title, building: w.acp?.name ?? null,
        status: w.status, statusLabel: wsLabel(w.status, w.documents[0]?.status),
        priority: w.priority, priorityLabel: prioLabel(w.priority),
        manager: managerName(w.manager), updatedAt: w.updatedAt,
        invoiceStatus: w.documents[0]?.status ?? null,
        stage: clientStage(w.status), nextVisit: nextVisit(w.id),
      })),
      todo: full0 || todo.some((t) => t.kind === 'request') ? todo : [],
      weekPlanning: groupWeek(events),
      quotesToValidate: full ? quotes.slice(0, 4).map((d) => ({
        id: d.id, number: d.number, title: d.title, totalHt: d.totalHt,
        building: d.worksite?.acp?.name ?? null, worksiteId: d.worksite?.id ?? null,
        worksiteRef: d.worksite?.ref ?? null, issuedOn: d.issuedOn,
      })) : [],
      recentDocuments: full ? docs.map((d) => ({
        id: d.id, kind: d.kind, kindLabel: DOC_KIND_LABEL[d.kind] ?? d.kind, number: d.number,
        title: d.title, building: d.worksite?.acp?.name ?? null, issuedOn: d.issuedOn, hasPdf: true,
        status: d.status,
      })) : [],
    });
  }),
);

function startOfWeek(d: Date): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  const day = (x.getDay() + 6) % 7; // lundi = 0
  x.setDate(x.getDate() - day);
  return x;
}
function addDays(d: Date, n: number): Date {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}
type PEvt = {
  startAt: Date; endAt: Date; allDay: boolean; title: string | null;
  worksite: { id: string; ref: string; acp: { name: string | null } | null } | null;
};
function groupWeek(events: PEvt[]) {
  const week0 = startOfWeek(new Date());
  const days: { label: string; date: string; iso: string; items: unknown[] }[] = [];
  for (let i = 0; i < 7; i++) {
    const d = addDays(week0, i);
    days.push({
      label: d.toLocaleDateString('fr-BE', { weekday: 'short' }).replace('.', '').toUpperCase(),
      date: d.toLocaleDateString('fr-BE', { day: '2-digit', month: '2-digit' }),
      iso: d.toISOString().slice(0, 10),
      items: [],
    });
  }
  for (const e of events) {
    const iso = new Date(e.startAt).toISOString().slice(0, 10);
    const day = days.find((x) => x.iso === iso);
    if (!day) continue;
    day.items.push({
      time: e.allDay ? '' : new Date(e.startAt).toLocaleTimeString('fr-BE', { hour: '2-digit', minute: '2-digit' }),
      label: `${e.worksite?.acp?.name ?? e.worksite?.ref ?? ''}${e.title ? ` — ${e.title}` : ''}`.trim() || 'Intervention',
      worksiteId: e.worksite?.id ?? null,
    });
  }
  return { weekStart: week0.toISOString().slice(0, 10), days };
}

/* --------------------------------------------------------- listes de portefeuille */

portalRouter.get(
  '/interventions',
  requirePortal,
  asyncHandler(async (req, res) => {
    const u = req.portalUser!;
    const { status, buildingId, q: qRaw } = z.object({ status: z.string().max(40).optional(), buildingId: z.string().max(60).optional(), q: z.string().max(100).optional() }).parse(req.query);
    const q = qRaw?.toLowerCase();
    const extra: Record<string, unknown> = {};
    if (status && STATUS_GROUPS[status]) extra.status = { in: STATUS_GROUPS[status] };
    else if (status) extra.status = status;
    if (buildingId) extra.acpId = buildingId;
    if (q) extra.OR = [{ ref: { contains: q, ...insensitive } }, { title: { contains: q, ...insensitive } }];
    // la portée du client et les filtres se cumulent (ils ne s'écrasent plus)
    const where = { AND: [worksiteScope(u), extra] };
    const items = await prisma.worksite.findMany({
      where,
      orderBy: [{ updatedAt: 'desc' }],
      take: 300,
      include: { acp: { select: { id: true, name: true } }, manager: { select: { displayName: true, firstName: true } } },
    });
    const covers = await coverByWorksite(items.map((w) => w.id));
    res.json({
      items: items.map((w) => ({
        coverUrl: covers.get(w.id) ?? null,
        id: w.id, ref: w.ref, title: w.title,
        status: w.status, statusLabel: wsLabel(w.status),
        priority: w.priority, priorityLabel: prioLabel(w.priority),
        building: w.acp, manager: managerName(w.manager),
        startedOn: w.startedOn, endedOn: w.endedOn, updatedAt: w.updatedAt,
      })),
    });
  }),
);

portalRouter.get(
  '/quotes',
  requirePortal,
  asyncHandler(async (req, res) => {
    const u = req.portalUser!;
    if (!portalFull(u)) throw new HttpError(403, 'Accès limité');
    const items = await prisma.document.findMany({
      where: { kind: 'quote', number: { not: null }, worksite: worksiteScope(u) },
      orderBy: { issuedOn: 'desc' },
      include: { worksite: { select: { id: true, ref: true, acp: { select: { name: true } } } } },
    });
    res.json({
      items: items.map((d) => ({
        id: d.id, number: d.number, title: d.title, status: d.status, hasPdf: true,
        totalHt: d.totalHt, totalTtc: d.totalTtc, issuedOn: d.issuedOn, dueOn: d.dueOn,
        worksiteId: d.worksite?.id ?? null, worksiteRef: d.worksite?.ref ?? null,
        building: d.worksite?.acp?.name ?? null,
      })),
    });
  }),
);

portalRouter.get(
  '/documents',
  requirePortal,
  asyncHandler(async (req, res) => {
    const u = req.portalUser!;
    if (!portalFull(u)) throw new HttpError(403, 'Accès limité');
    const { kind } = req.query as Record<string, string>;
    const where: Record<string, unknown> = { number: { not: null }, worksite: worksiteScope(u) };
    // une facture d'acompte reste une facture pour le client
    if (kind) where.kind = kind === 'invoice' ? { in: ['invoice', 'deposit_invoice'] } : kind;
    const items = await prisma.document.findMany({
      where,
      orderBy: [{ issuedOn: 'desc' }, { createdAt: 'desc' }],
      take: 200,
      include: { worksite: { select: { id: true, ref: true, acp: { select: { name: true } } } } },
    });
    res.json({
      items: items.map((d) => ({
        id: d.id, kind: d.kind, kindLabel: DOC_KIND_LABEL[d.kind] ?? d.kind, number: d.number, title: d.title,
        status: d.status, totalTtc: d.totalTtc, issuedOn: d.issuedOn, hasPdf: true,
        worksiteId: d.worksite?.id ?? null, building: d.worksite?.acp?.name ?? null,
      })),
    });
  }),
);

portalRouter.get(
  '/planning',
  requirePortal,
  asyncHandler(async (req, res) => {
    const u = req.portalUser!;
    const from = startOfWeek(new Date());
    // 2 semaines plutôt que 6 (avant) : sur un gros portefeuille (plusieurs immeubles), 6
    // semaines d'interventions à plat rendait la page interminable, impossible à faire défiler
    // jusqu'en bas — voir aussi le plafond de hauteur par jour côté page (portal.css).
    const events = await prisma.planningEvent.findMany({
      where: { worksite: worksiteScope(u), endAt: { gte: from }, startAt: { lt: addDays(from, 14) } },
      orderBy: { startAt: 'asc' },
      take: 500,
      include: {
        worksite: { select: { id: true, ref: true, title: true, acp: { select: { name: true } } } },
        team: { select: { name: true } },
        assignments: { include: { person: { select: { displayName: true, firstName: true } } } },
      },
    });
    res.json({
      items: events.map((e) => ({
        id: e.id, startAt: e.startAt, endAt: e.endAt, allDay: e.allDay, title: e.title,
        worksiteId: e.worksite?.id ?? null, worksiteRef: e.worksite?.ref ?? null,
        worksiteTitle: e.worksite?.title ?? null, building: e.worksite?.acp?.name ?? null,
        team: e.team?.name ?? null,
        people: e.assignments.map((a) => managerName(a.person)).filter(Boolean),
      })),
    });
  }),
);

/* ------------------------------------------------------------- immeubles / ACP */

portalRouter.get(
  '/buildings',
  requirePortal,
  asyncHandler(async (req, res) => {
    const u = req.portalUser!;
    const buildings = await prisma.contact.findMany({
      where: buildingScope(u),
      orderBy: { name: 'asc' },
      include: {
        syndic: { select: { name: true } },
        promoter: { select: { name: true } },
        acpWorksites: {
          where: worksiteScope(u),
          select: { id: true, ref: true, title: true, status: true, endedOn: true, updatedAt: true, manager: mSel },
          orderBy: { updatedAt: 'desc' },
        },
      },
    });
    res.json({
      buildings: buildings.map((b) => ({
        id: b.id,
        name: b.name,
        address: [b.address, b.city].filter(Boolean).join(', '),
        city: b.city,
        syndic: b.syndic?.name ?? b.promoter?.name ?? null,
        lotCount: b.lotCount,
        photoThumbUrl: b.photoThumbUrl,
        // « Interlocuteur JJD » façon maquette : le chef de chantier du dossier le plus
        // récent (acpWorksites déjà trié par updatedAt desc) — un immeuble n'a pas un seul
        // responsable fixe, mais on montre le contact le plus pertinent du moment.
        manager: managerName(b.acpWorksites.find((w) => w.manager)?.manager ?? null),
        open: b.acpWorksites.filter((w) => OPEN_STATUSES.includes(w.status as WorksiteStatus)).length,
        worksites: b.acpWorksites,
      })),
    });
  }),
);

/* ----------------------------------------------------------------- chantiers */

/** Dernière photo partagée de chaque chantier (vignette, image de tête) : uniquement ce que le client a le droit de voir. */
async function coverByWorksite(ids: string[]): Promise<Map<string, string>> {
  const covers = new Map<string, string>();
  if (!ids.length) return covers;
  const rows = await prisma.message.findMany({
    where: { kind: 'photo', fileUrl: { not: null }, thread: { worksiteId: { in: ids } }, OR: [{ audience: 'client' }, { sharedWithClient: true }] },
    orderBy: { createdAt: 'desc' },
    select: { fileUrl: true, thumbUrl: true, thread: { select: { worksiteId: true } } },
  });
  for (const m of rows) {
    const id = m.thread.worksiteId;
    if (id && !covers.has(id)) covers.set(id, m.thumbUrl ?? m.fileUrl!);
  }
  return covers;
}

async function loadWorksite(u: PortalUser, id: string) {
  const w = await prisma.worksite.findFirst({
    where: { id, ...worksiteScope(u) },
    include: {
      acp: { select: { id: true, name: true } },
      manager: { select: { displayName: true, firstName: true, phone: true } },
      documents: { orderBy: { issuedOn: 'desc' } },
      reports: { where: { status: 'signed' }, orderBy: { date: 'desc' }, include: { photos: true, reserves: { orderBy: { position: 'asc' } }, unit: { select: { contactId: true } } } },
      thread: {
        include: {
          // seuls les messages destinés au client, + les photos/vidéos internes
          // explicitement partagées (jamais le fil interne de l'équipe)
          messages: { where: { OR: [{ audience: 'client' }, { sharedWithClient: true }] }, orderBy: { createdAt: 'asc' }, include: { unit: { select: { contactId: true, label: true, floor: true, door: true, occupantName: true, contact: { select: { name: true } } } } } },
        },
      },
    },
  });
  if (!w) throw new HttpError(404, 'Chantier introuvable');
  // Chantier à plusieurs lots (un rapport signé par étage) : l'occupant d'un lot ne voit que les rapports de SON lot
  // (+ ceux du chantier entier). Le client qui paie, l'ACP, le syndic et le promoteur voient tout.
  const seesAll = !!(u.syndicId || u.promoterId) || (!!u.contactId && (w.clientId === u.contactId || w.acpId === u.contactId));
  if (!seesAll) {
    w.reports = w.reports.filter((r) => !r.unitId || (!!u.contactId && r.unit?.contactId === u.contactId));
    // même règle pour les photos classées dans le dossier d'un étage
    if (w.thread) w.thread.messages = w.thread.messages.filter((m) => !m.unitId || (!!u.contactId && m.unit?.contactId === u.contactId));
  }
  return w;
}

portalRouter.get(
  '/worksites',
  requirePortal,
  asyncHandler(async (req, res) => {
    const u = req.portalUser!;
    const items = await prisma.worksite.findMany({
      where: worksiteScope(u),
      orderBy: { updatedAt: 'desc' },
      include: { acp: { select: { id: true, name: true } } },
    });
    res.json({
      items: items.map((w) => ({
        id: w.id,
        ref: w.ref,
        title: w.title,
        status: w.status,
        statusLabel: wsLabel(w.status),
        building: w.acp,
        endedOn: w.endedOn,
        // « à suivre » pour le client : intervention urgente pas encore terminée (jamais « à facturer », interne)
        urgent: (w.priority === 'urgent' || w.priority === 'high') && !CLIENT_DONE.includes(w.status),
      })),
    });
  }),
);

portalRouter.get(
  '/worksites/:id',
  requirePortal,
  asyncHandler(async (req, res) => {
    const u = req.portalUser!;
    const w = await loadWorksite(u, req.params.id!);
    const messages = w.thread?.messages ?? [];
    const full = portalFull(u);
    res.json({
      worksite: {
        id: w.id, ref: w.ref, title: w.title, status: w.status,
        statusLabel: wsLabel(w.status, w.documents.find((d) => (d.kind === 'invoice' || d.kind === 'deposit_invoice') && d.number)?.status),
        address: [w.address, w.city].filter(Boolean).join(', '),
        building: w.acp, startedOn: w.startedOn, endedOn: w.endedOn,
        description: w.description,
        coverUrl: [...messages].reverse().find((m) => m.kind === 'photo' && m.fileUrl)?.fileUrl ?? null,
        nextStep: NEXT_STEP_LABEL[w.status as WorksiteStatus] ?? null,
        stage: clientStage(w.status),
      },
      phases: await clientPhases(w.id),
      nextVisit: await prisma.planningEvent.findFirst({ where: { worksiteId: w.id, endAt: { gte: new Date() } }, orderBy: { startAt: 'asc' }, select: { startAt: true, endAt: true, allDay: true } }),
      manager: w.manager ? { name: managerName(w.manager), phone: w.manager.phone } : null,
      access: u.access,
      quotes: !full ? [] : w.documents.filter((d) => d.kind === 'quote' && d.number).map((d) => ({
        id: d.id, number: d.number, title: d.title, status: d.status, hasPdf: true,
        totalHt: d.totalHt, totalTtc: d.totalTtc, issuedOn: d.issuedOn, dueOn: d.dueOn,
      })),
      invoices: !full ? [] : w.documents.filter((d) => (d.kind === 'invoice' || d.kind === 'deposit_invoice') && d.number).map((d) => ({
        id: d.id, number: d.number, status: d.status, hasPdf: true,
        totalTtc: d.totalTtc, paidAmount: d.paidAmount, issuedOn: d.issuedOn, dueOn: d.dueOn,
      })),
      photos: messages.filter((m) => (m.kind === 'photo' || m.kind === 'video') && m.fileUrl).map((m) => ({
        id: m.id, url: m.fileUrl, thumbUrl: m.thumbUrl, caption: m.body, createdAt: m.createdAt, video: m.kind === 'video',
        unitLabel: m.unit ? unitDisplay(m.unit) : null,
      })),
      reports: w.reports.map((r) => ({
        id: r.id, date: r.date, authorName: r.authorName, workDone: r.workDone, notes: r.notes,
        clientName: r.clientName, signedAt: r.signedAt, unitLabel: r.unitLabel,
        kind: r.kind, receptionResult: r.receptionResult,
        reserves: r.kind === 'reception' ? r.reserves.map((x) => ({ id: x.id, description: x.description, liftedAt: x.liftedAt })) : [],
        photos: r.photos.map((p) => ({ id: p.id, url: p.url, thumbUrl: p.thumbUrl, caption: p.caption })),
      })),
      messages: messages.filter((m) => m.kind !== 'photo' && m.kind !== 'video').map((m) => ({
        id: m.id, body: m.body, kind: m.kind, fileUrl: m.fileUrl, thumbUrl: m.thumbUrl,
        authorName: m.authorName, createdAt: m.createdAt,
        // un message du client n'a jamais d'auteur interne (compte User) —
        // seul le bureau (réponse depuis l'app) ou le client (portail) postent ici
        fromClient: !m.authorId,
      })),
      threadClosed: !!w.thread?.closedAt,
      threadId: w.thread?.id ?? null,
    });
  }),
);

/** PDF d'un PV de réception signé (ou de levée des réserves) — uniquement s'il est visible pour ce client (même règle d'étage). */
portalRouter.get(
  '/worksites/:id/pv/:pvId/pdf',
  requirePortal,
  asyncHandler(async (req, res) => {
    const w = await loadWorksite(req.portalUser!, req.params.id!);
    const pv = w.reports.find((r) => r.id === req.params.pvId && r.kind === 'reception');
    if (!pv) throw new HttpError(404, 'PV introuvable');
    const { pdf, filename } = await renderPvPdf(pv.id, req.query.lifted === '1');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    res.send(pdf);
  }),
);

/**
 * Téléchargement des photos/vidéos d'un chantier par le client (une, plusieurs ou toutes, comme sur WhatsApp).
 * 1) POST …/media/download { ids? } → lien temporaire (15 min) ;  2) GET /media/:token → le fichier ou un zip
 * construit à la volée (rien n'est stocké). Le lien évite de charger un gros zip en mémoire dans le navigateur :
 * c'est le navigateur qui télécharge directement, avec sa barre de progression.
 * Les photos (stockées en .webp) sont rendues en .jpg, lisible partout.
 */
interface MediaFile { path: string; name: string; toJpg: boolean; size: number; at: Date }
const mediaLinks = new Map<string, { files: MediaFile[]; zipName: string; expires: number }>();
const ZIP_MAX = 3.9 * 1024 ** 3; // le zip sans ZIP64 plafonne à 4 Go

portalRouter.post(
  '/worksites/:id/media/download',
  requirePortal,
  asyncHandler(async (req, res) => {
    const u = req.portalUser!;
    const w = await loadWorksite(u, req.params.id!);
    const want = Array.isArray(req.body?.ids) ? new Set((req.body.ids as unknown[]).map(String)) : null;
    const items = [
      ...w.reports.flatMap((r) => r.photos.map((p) => ({ id: p.id, url: p.url, at: r.date, video: false }))),
      ...(w.thread?.messages ?? []).filter((m) => (m.kind === 'photo' || m.kind === 'video') && m.fileUrl)
        .map((m) => ({ id: m.id, url: m.fileUrl!, at: m.createdAt, video: m.kind === 'video' })),
    ].filter((i) => !want || want.has(i.id));
    const root = path.resolve(UPLOADS_DIR);
    const pad = (n: number) => String(n).padStart(2, '0');
    const used = new Map<string, number>();
    const files: MediaFile[] = [];
    for (const i of items) {
      if (!i.url.startsWith('/uploads/')) continue;
      const abs = path.resolve(root, i.url.slice('/uploads/'.length));
      if (!abs.startsWith(root + path.sep) || !existsSync(abs)) continue;
      const ext0 = path.extname(abs).toLowerCase();
      const toJpg = !i.video && ext0 === '.webp';
      const d = new Date(i.at);
      // date et heure de Bruxelles dans le nom : les fichiers se rangent dans l'ordre du chantier
      const local = new Date(d.toLocaleString('en-US', { timeZone: 'Europe/Brussels' }));
      const base = `${w.ref}_${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}_${pad(local.getHours())}h${pad(local.getMinutes())}`;
      const n = (used.get(base) ?? 0) + 1;
      used.set(base, n);
      files.push({ path: abs, name: `${base}${n > 1 ? `_${n}` : ''}${toJpg ? '.jpg' : ext0}`, toJpg, size: statSync(abs).size, at: d });
    }
    if (!files.length) throw new HttpError(422, 'Aucune photo à télécharger.');
    if (files.length > 1 && files.reduce((t, f) => t + f.size, 0) > ZIP_MAX) {
      throw new HttpError(413, 'Trop volumineux pour un seul fichier (plus de 4 Go) : sélectionnez une partie des photos et vidéos.');
    }
    for (const [k, v] of mediaLinks) if (v.expires < Date.now()) mediaLinks.delete(k);
    const token = nanoid(32);
    mediaLinks.set(token, { files, zipName: `${w.ref}_photos.zip`, expires: Date.now() + 15 * 60_000 });
    res.json({ url: `/jjd-api/api/portal/media/${token}`, count: files.length });
  }),
);

portalRouter.get(
  '/media/:token',
  asyncHandler(async (req, res) => {
    const link = mediaLinks.get(req.params.token!);
    if (!link || link.expires < Date.now()) {
      res.status(410).type('text/plain; charset=utf-8').send('Lien expiré : relancez le téléchargement depuis le portail.');
      return;
    }
    const disposition = (name: string) => `attachment; filename="${name.replace(/[^\w.-]/g, '_')}"`;
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('Cache-Control', 'no-store');
    if (link.files.length === 1) {
      const f = link.files[0]!;
      res.setHeader('Content-Disposition', disposition(f.name));
      if (f.toJpg) {
        res.type('image/jpeg').send(await sharp(f.path).jpeg({ quality: 92 }).toBuffer());
      } else {
        res.type(path.extname(f.name)).setHeader('Content-Length', String(f.size));
        createReadStream(f.path).pipe(res);
      }
      return;
    }
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', disposition(link.zipName));
    let aborted = false;
    req.on('close', () => { if (!res.writableEnded) aborted = true; });
    const zip = new Zip((err, chunk, final) => {
      if (err) { res.destroy(err); return; }
      res.write(chunk);
      if (final) res.end();
    });
    for (const f of link.files) {
      if (aborted) break;
      try {
        // conversion avant d'ouvrir l'entrée : une photo illisible est sautée sans laisser d'entrée cassée dans le zip
        const jpg = f.toJpg ? new Uint8Array(await sharp(f.path).jpeg({ quality: 92 }).toBuffer()) : null;
        const entry = new ZipPassThrough(f.name); // stocké sans recompression : photos et vidéos sont déjà compressées
        entry.mtime = f.at; // date de la photo, pas celle du téléchargement
        zip.add(entry);
        if (jpg) {
          entry.push(jpg, true);
        } else {
          for await (const chunk of createReadStream(f.path)) {
            entry.push(new Uint8Array(chunk as Buffer));
            if (res.writableNeedDrain) await once(res, 'drain');
            if (aborted) break;
          }
          entry.push(new Uint8Array(0), true);
        }
        if (res.writableNeedDrain) await once(res, 'drain');
      } catch {
        // fichier illisible : on passe au suivant plutôt que de casser tout le zip
      }
    }
    if (aborted) { res.destroy(); return; }
    zip.end();
  }),
);

portalRouter.post(
  '/worksites/:id/messages',
  requirePortal,
  asyncHandler(async (req, res) => {
    const u = req.portalUser!;
    const w = await loadWorksite(u, req.params.id!);
    const body = String(req.body?.body ?? '').trim();
    if (!body) throw new HttpError(422, 'Message vide');
    const thread = w.thread ?? (await prisma.thread.create({ data: { worksiteId: w.id } }));
    const msg = await prisma.message.create({
      data: { threadId: thread.id, authorName: u.label, kind: 'text', body, audience: 'client' },
    });
    res.status(201).json({ message: { id: msg.id, body: msg.body, createdAt: msg.createdAt } });
  }),
);

/* -------------------------------------------------------------------- messagerie */

// Avant cette date, pas de suivi de lecture : on ne remonte pas des années d'historique
// importé comme "non lu" au premier chargement (même logique que messagerie.ts côté staff).
const PORTAL_READ_TRACKING_LAUNCHED_AT = new Date('2026-09-17T00:00:00.000Z');

/** Écrit depuis le portail : adressé au client et sans compte interne. */
const fromClient = (m: { authorId: string | null; audience: string }) => !m.authorId && m.audience === 'client';
const messagePreview = (m: { body: string | null; kind: string }) =>
  gifBody(m.body) ? 'GIF' : m.body || ({ photo: 'Photo', video: 'Vidéo', audio: 'Note vocale', file: 'Fichier' }[m.kind] ?? '');
const gifBody = (body: string | null) => !!body && body.startsWith('[gif]');

/** Toutes les conversations visibles par ce client, tous chantiers confondus (boîte de réception).
 *  `?all=1` ajoute les interventions sans message, pour pouvoir ouvrir une conversation. */
portalRouter.get(
  '/messages',
  requirePortal,
  asyncHandler(async (req, res) => {
    const u = req.portalUser!;
    const msgFilter = { OR: [{ audience: 'client' }, { sharedWithClient: true }] };
    const threads = await prisma.thread.findMany({
      where: { kind: 'worksite', worksite: worksiteScope(u), messages: { some: msgFilter } },
      include: {
        worksite: { select: { id: true, ref: true, title: true, status: true, acp: { select: { name: true } } } },
        messages: { where: msgFilter, orderBy: { createdAt: 'desc' }, take: 1 },
      },
    });
    const reads = await prisma.threadRead.findMany({
      where: { userId: u.id, audience: 'client', threadId: { in: threads.map((t) => t.id) } },
    });
    const readMap = new Map(reads.map((r) => [r.threadId, r.lastReadAt]));
    const unreadCounts = await Promise.all(threads.map((t) => prisma.message.count({
      where: {
        threadId: t.id, ...msgFilter,
        authorId: { not: null }, // seuls les messages de JJD comptent comme non lus, jamais les siens
        createdAt: { gt: readMap.get(t.id) ?? PORTAL_READ_TRACKING_LAUNCHED_AT },
      },
    })));
    const items = threads
      .map((t, i) => ({ t, unread: unreadCounts[i]! }))
      .filter(({ t }) => t.worksite)
      .map(({ t, unread }) => {
        const w = t.worksite!;
        const last = t.messages[0];
        return {
          threadId: t.id as string | null,
          worksiteId: w.id,
          ref: w.ref,
          title: w.acp?.name ?? w.title,
          subject: w.title,
          building: w.acp?.name ?? null,
          statusLabel: wsLabel(w.status),
          lastMessage: last ? messagePreview(last) : '',
          lastFromClient: !!last && fromClient(last),
          lastAt: last?.createdAt.toISOString() ?? null,
          unread,
        };
      })
      .sort((a, b) => (b.lastAt ?? '').localeCompare(a.lastAt ?? ''));
    if (req.query.all === '1') {
      const others = await prisma.worksite.findMany({
        where: { AND: [worksiteScope(u), { id: { notIn: items.map((i) => i.worksiteId) } }] },
        orderBy: { updatedAt: 'desc' },
        take: 200,
        select: { id: true, ref: true, title: true, status: true, acp: { select: { name: true } } },
      });
      items.push(...others.map((w) => ({
        threadId: null, worksiteId: w.id, ref: w.ref, title: w.acp?.name ?? w.title, subject: w.title,
        building: w.acp?.name ?? null, statusLabel: wsLabel(w.status), lastMessage: '', lastFromClient: false, lastAt: null, unread: 0,
      })));
    }
    res.json({ items });
  }),
);

/** La conversation d'une intervention : messages au client + photos/fichiers partagés, dans l'ordre. */
portalRouter.get(
  '/worksites/:id/messages',
  requirePortal,
  asyncHandler(async (req, res) => {
    const u = req.portalUser!;
    const w = await prisma.worksite.findFirst({
      where: { id: req.params.id!, ...worksiteScope(u) },
      select: {
        id: true, ref: true, title: true, status: true,
        acp: { select: { name: true } },
        manager: { select: { displayName: true, firstName: true } },
        thread: { select: { id: true, messages: { where: { OR: [{ audience: 'client' }, { sharedWithClient: true }] }, orderBy: { createdAt: 'asc' } } } },
      },
    });
    if (!w) throw new HttpError(404, 'Chantier introuvable');
    res.json({
      worksite: { id: w.id, ref: w.ref, title: w.title, building: w.acp?.name ?? null, statusLabel: wsLabel(w.status) },
      manager: managerName(w.manager),
      threadId: w.thread?.id ?? null,
      messages: (w.thread?.messages ?? []).map((m) => ({
        id: m.id, body: m.body, kind: m.kind, fileUrl: m.fileUrl, thumbUrl: m.thumbUrl,
        authorName: m.authorName, createdAt: m.createdAt, fromClient: fromClient(m),
      })),
    });
  }),
);

/** Marque un fil comme lu pour ce client (badge non-lu de la messagerie portail). */
portalRouter.post(
  '/messages/:threadId/read',
  requirePortal,
  asyncHandler(async (req, res) => {
    const u = req.portalUser!;
    const thread = await prisma.thread.findFirst({ where: { id: req.params.threadId!, worksite: worksiteScope(u) } });
    if (!thread) throw new HttpError(404, 'Conversation introuvable');
    await prisma.threadRead.upsert({
      where: { threadId_audience_userId: { threadId: thread.id, audience: 'client', userId: u.id } },
      create: { threadId: thread.id, audience: 'client', userId: u.id },
      update: { lastReadAt: new Date() },
    });
    res.json({ ok: true });
  }),
);

/* ------------------------------------------------------------ accepter un devis */

portalRouter.get(
  '/documents/:id/pdf',
  requirePortal,
  asyncHandler(async (req, res) => {
    const u = req.portalUser!;
    if (!portalFull(u)) throw new HttpError(403, 'Accès limité');
    const doc = await prisma.document.findFirst({
      where: { id: req.params.id!, number: { not: null }, worksite: worksiteScope(u) },
      select: { id: true, originalPdf: true, number: true },
    });
    if (!doc) throw new HttpError(404, 'PDF indisponible');
    const file = doc.originalPdf ? portalPdfPath(pdfBasename(doc.originalPdf)) : null;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${doc.number}.pdf"`);
    if (file && existsSync(file)) { createReadStream(file).pipe(res); return; }
    // pas de PDF d'origine (document créé dans l'app) : même mise en page que le bureau, générée à la volée
    const { buffer } = await getDocPdfBuffer(doc.id);
    res.end(buffer);
  }),
);

/** Accepte ou décline un devis depuis le portail — la note du client (facultative) est
 *  postée dans le fil interne du chantier, là où le bureau la verra, plutôt que stockée
 *  dans un champ à part (le document n'a pas de champ "note client" dédié). */
async function respondToQuote(req: Request, res: Response, decision: 'accepted' | 'declined') {
  const u = req.portalUser!;
  if (!portalFull(u)) throw new HttpError(403, 'Accès limité — seul un accès complet permet de répondre à un devis');
  if (!u.canValidate) throw new HttpError(403, 'Vous n’avez pas le droit de valider un devis. Demandez à votre gérant.');
  const doc = await prisma.document.findFirst({
    where: { id: req.params.id!, kind: 'quote', worksite: worksiteScope(u) },
    include: { worksite: { select: { id: true, ref: true } } },
  });
  if (!doc) throw new HttpError(404, 'Devis introuvable');
  if (doc.status === decision) return res.json({ ok: true });
  const note = String(req.body?.note ?? '').trim().slice(0, 1000);
  await prisma.document.update({ where: { id: doc.id }, data: { status: decision, ...(decision === 'accepted' ? { acceptedOn: new Date() } : {}) } });
  if (doc.worksite) {
    const thread = await prisma.thread.upsert({
      where: { worksiteId: doc.worksite.id },
      create: { worksiteId: doc.worksite.id },
      update: {},
    });
    const verb = decision === 'accepted' ? 'accepté' : 'décliné';
    await prisma.message.create({
      data: {
        threadId: thread.id, authorName: u.label, kind: 'status',
        body: `Devis ${doc.number} ${verb} en ligne par le client${note ? ` — note : ${note}` : ''}`,
      },
    });
    await prisma.auditLog.create({
      data: { action: `quote_${decision}_portal`, entity: 'document', entityId: doc.id, meta: { by: u.label, note: note || null } },
    });
  }
  res.json({ ok: true });
}

portalRouter.post('/quotes/:id/accept', requirePortal, asyncHandler((req, res) => respondToQuote(req, res, 'accepted')));
portalRouter.post('/quotes/:id/decline', requirePortal, asyncHandler((req, res) => respondToQuote(req, res, 'declined')));

/* ----------------------------------------------- demande de nouvelle intervention */

portalRouter.get('/requests/context', requirePortal, asyncHandler(async (req, res) => {
  const u = req.portalUser!;
  const id = String(req.query.buildingId ?? '');
  const building = await prisma.contact.findFirst({ where: { AND: [buildingScope(u), { id }] }, include: {
    acpKeyContacts: { include: { contact: true } }, acpUnits: { include: { contact: true } }, residents: true,
    acpWorksites: { where: worksiteScope(u), select: { id: true, ref: true, title: true }, orderBy: { updatedAt: 'desc' }, take: 50 },
  } });
  if (!building) throw new HttpError(403, 'Immeuble non accessible.');
  const canPrefill = !!(u.syndicId || u.promoterId);
  const persons = canPrefill ? [...building.acpKeyContacts.map(r => r.contact), ...building.acpUnits.map(r => r.contact), ...building.residents].filter((c): c is NonNullable<typeof c> => !!c) : [];
  res.json({ units: canPrefill ? building.acpUnits.map(r => ({ label: r.label })) : [], contacts: persons.filter((c, i) => persons.findIndex(p => p.id === c.id) === i).map(c => ({ id: c.id, name: c.name, phone: c.phone ?? '', email: c.email ?? '' })), worksites: building.acpWorksites });
}));

portalRouter.get('/requests', requirePortal, asyncHandler(async (req, res) => {
  const u = req.portalUser!;
  const buildings = await prisma.contact.findMany({ where: buildingScope(u), select: { id: true } });
  const rows = await prisma.crmOpportunity.findMany({ where: { source: 'portail', OR: [{ acpId: { in: buildings.map(b => b.id) } }, { acpId: null }, ...(u.contactId ? [{ contactId: u.contactId }] : [])] }, orderBy: { createdAt: 'desc' }, take: 500, include: { acp: { select: { name: true } }, worksite: { select: { id: true, status: true } } } });
  // Une demande sans immeuble connu n'est montrée qu'à son auteur (ou au contact auquel elle est liée).
  const known = new Set(buildings.map(b => b.id));
  const brief = (r: (typeof rows)[number]) => r.requestBrief as { requesterId?: string; newBuilding?: { name?: string; address: string } | null } | null;
  const visible = rows.filter(r => {
    if (brief(r)?.requesterId === u.id) return true;
    const linked = (!!r.acpId && known.has(r.acpId)) || (!!u.contactId && r.contactId === u.contactId);
    return linked && !!(u.syndicId || u.promoterId);
  });
  res.json({ items: visible.map(r => ({ id: r.id, title: r.title, reference: `INT-${r.createdAt.getFullYear()}-${r.id.slice(-5).toUpperCase()}`, building: r.acp?.name ?? (brief(r)?.newBuilding?.name || brief(r)?.newBuilding?.address || null), createdAt: r.createdAt, unit: r.unitLabel, worksiteId: r.worksite?.id ?? null, stage: r.worksite ? Math.max(2, clientStage(r.worksite.status)) : r.stage === 'to_prospect' ? 0 : r.stage === 'lost' ? -1 : 1, statusLabel: r.worksiteId ? 'Intervention créée' : r.stage === 'to_prospect' ? 'Reçue · à examiner' : r.stage === 'lost' ? 'Clôturée' : 'En cours d’étude' })) });
}));

portalRouter.post('/requests/attachments', requirePortal, upload.single('file'), asyncHandler(async (req, res) => {
  const file = req.file;
  if (!file || file.mimetype !== 'application/pdf' || file.buffer.subarray(0, 5).toString() !== '%PDF-') throw new HttpError(422, 'Choisissez un fichier PDF valide (15 Mo maximum).');
  const url = storeFile(file.buffer, 'document.pdf', 'request-documents');
  const token = jwt.sign({ kind: 'request-pdf', url }, env.jwtSecret, { subject: req.portalUser!.id, expiresIn: '24h' });
  res.status(201).json({ url, name: file.originalname.slice(0, 255), mime: 'application/pdf', token });
}));

/** Upload d'une photo pendant le parcours "Nouvelle demande" (étape Problème) — l'opportunité
 *  n'existe pas encore à ce stade, donc pas d'attache immédiate : le client reçoit juste
 *  l'URL, à renvoyer dans la liste `photos` du POST /requests final. */
portalRouter.post(
  '/requests/photos',
  requirePortal,
  upload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) throw new HttpError(422, 'Aucun fichier');
    const img = await storeImage(req.file.buffer);
    res.status(201).json({ url: img.url, thumbUrl: img.thumbUrl });
  }),
);

portalRouter.post(
  '/requests',
  requirePortal,
  asyncHandler(async (req, res) => {
    const u = req.portalUser!;
    if (!u.canRequest) throw new HttpError(403, 'Vous n’avez pas le droit d’introduire une demande. Demandez à votre gérant.');
    const input = z.object({
      title: z.string().trim().min(3),
      requestKey: z.string().uuid().optional(),
      requestBrief: requestBriefInput.optional(),
      buildingId: z.string().nullish(),
      unitLabel: z.string().trim().nullish(),
      details: z.string().trim().nullish(),
      urgent: z.boolean().default(false),
      // niveau d'urgence à 3 choix (parcours §4) ; `urgent` reste accepté pour les anciens clients
      urgency: z.enum(['normal', 'soon', 'urgent']).nullish(),
      problemType: z.enum(INTERVENTION_PROBLEM_TYPES).nullish(),
      onSiteContactName: z.string().trim().nullish(),
      onSiteContactPhone: z.string().trim().nullish(),
      accessNotes: z.string().trim().nullish(),
      visitPreference: z.string().trim().nullish(),
      photos: z.array(z.object({ url: z.string(), thumbUrl: z.string().nullish() })).default([]),
    }).parse(req.body);
    // Un immeuble existant et un « nouvel immeuble » s'excluent.
    if (input.buildingId && input.requestBrief) input.requestBrief.newBuilding = null;
    if (input.requestBrief) delete input.requestBrief.sav;
    // Scope checks apply to every submitted ID, not only to the UI picker.
    if (input.buildingId && !await prisma.contact.findFirst({ where: { AND: [buildingScope(u), { id: input.buildingId }] } })) throw new HttpError(403, 'Immeuble non accessible.');
    if (input.requestBrief?.relatedWorksiteId && !await prisma.worksite.findFirst({ where: { AND: [worksiteScope(u), { id: input.requestBrief.relatedWorksiteId, acpId: input.buildingId ?? null }] } })) throw new HttpError(403, 'Dossier non accessible pour cet immeuble.');
    const key = input.requestKey ? `${u.id}:${input.requestKey}` : null;
    if (key) {
      const existing = await prisma.crmOpportunity.findUnique({ where: { portalRequestKey: key } });
      if (existing) { res.status(201).json({ id: existing.id, reference: `INT-${existing.createdAt.getFullYear()}-${existing.id.slice(-5).toUpperCase()}` }); return; }
    }
    if (input.requestBrief) {
      for (const c of input.requestBrief.contacts) {
        if (!c.contactId) continue;
        if (!input.buildingId || !(u.syndicId || u.promoterId)) throw new HttpError(403, 'Contact non accessible.');
        const allowed = await prisma.contact.findFirst({ where: { id: c.contactId, OR: [{ linkedAcpId: input.buildingId }, { buildingContacts: { some: { acpId: input.buildingId } } }, { buildingUnits: { some: { acpId: input.buildingId } } }] } });
        if (!allowed) throw new HttpError(403, 'Contact non accessible pour cet immeuble.');
        c.name = allowed.name; c.phone = allowed.phone ?? ''; c.email = allowed.email ?? '';
      }
      for (const file of input.requestBrief.attachments) {
        try { const claim = jwt.verify(file.token ?? '', env.jwtSecret) as { sub: string; kind: string; url: string }; if (claim.sub !== u.id || claim.kind !== 'request-pdf' || claim.url !== file.url) throw Error(); }
        catch { throw new HttpError(400, 'Pièce jointe invalide ou expirée. Ajoutez le PDF à nouveau.'); }
        delete file.token;
      }
    }
    const urgency = input.urgency ?? (input.urgent ? 'urgent' : 'normal');
    const isUrgent = urgency === 'urgent';

    const opp = await prisma.crmOpportunity.create({
      data: {
        title: input.title,
        portalRequestKey: key,
        requestBrief: input.requestBrief ? { ...input.requestBrief, requesterId: u.id } : { requesterId: u.id },
        stage: 'to_prospect',
        contactId: u.contactId,
        acpId: input.buildingId ?? null,
        source: 'portail',
        nextActionOn: new Date(),
        nextActionNote: isUrgent ? 'Demande client — URGENT' : urgency === 'soon' ? 'Demande client — à traiter cette semaine' : 'Demande client (portail)',
        note: input.details ?? null,
        problemType: input.problemType ?? null,
        unitLabel: input.unitLabel ?? null,
        urgent: isUrgent,
        urgency,
        onSiteContactName: input.onSiteContactName ?? null,
        onSiteContactPhone: input.onSiteContactPhone ?? null,
        accessNotes: input.accessNotes ?? null,
        visitPreference: input.visitPreference ?? null,
        photos: { create: input.photos.map((p) => ({ url: p.url, thumbUrl: p.thumbUrl ?? null })) },
      },
    });
    await sendMail(
      'info@jjd-consult.be',
      `Nouvelle demande — ${u.label}`,
      [
        `${u.label} a déposé une demande via le portail :`,
        '',
        input.title,
        input.problemType ? `Type : ${INTERVENTION_PROBLEM_TYPE_LABEL[input.problemType]}` : null,
        input.requestBrief?.newBuilding ? `NOUVEL IMMEUBLE à enregistrer : ${[input.requestBrief.newBuilding.name, input.requestBrief.newBuilding.address].filter(Boolean).join(' — ')}` : null,
        input.unitLabel ? `Lot / zone : ${input.unitLabel}` : null,
        input.details ?? null,
        input.onSiteContactName ? `Contact sur place : ${input.onSiteContactName}${input.onSiteContactPhone ? ` (${input.onSiteContactPhone})` : ''}` : null,
        input.accessNotes ? `Accès : ${input.accessNotes}` : null,
        input.visitPreference ? `Préférence de passage : ${input.visitPreference}` : null,
        input.photos.length ? `${input.photos.length} photo(s) jointe(s)` : null,
        input.requestBrief ? 'La demande structurée complète (contacts, lots, historique, documents attendus) est disponible dans le Pipeline JJD.' : null,
        urgency === 'soon' ? '\nÀ traiter cette semaine' : null,
        isUrgent ? '\n⚠️ URGENT' : null,
      ].filter(Boolean).join('\n'),
    ).catch((error: unknown) => console.error('Notification demande portail non envoyée', error));
    // référence lisible, dérivée de l'id (stable, rien à stocker) : INT-2026-AB12C
    const reference = `INT-${opp.createdAt.getFullYear()}-${opp.id.slice(-5).toUpperCase()}`;
    res.status(201).json({ id: opp.id, reference });
  }),
);

/* ------------------------------------------------------- service après-vente */

/** Un SAV se demande sur des travaux terminés ; pendant le chantier, le client passe par la messagerie. */
const SAV_STATUSES = ['done', 'to_invoice', 'invoiced', 'closed'];

portalRouter.get('/sav', requirePortal, asyncHandler(async (req, res) => {
  const u = req.portalUser!;
  const mine = await prisma.worksite.findMany({
    where: worksiteScope(u),
    orderBy: [{ endedOn: 'desc' }, { updatedAt: 'desc' }],
    select: { id: true, ref: true, title: true, status: true, endedOn: true, acp: { select: { name: true } } },
  });
  const ids = new Set(mine.map((w) => w.id));
  const rows = await prisma.crmOpportunity.findMany({
    where: { source: 'portail', title: { startsWith: 'SAV ' } },
    orderBy: { createdAt: 'desc' },
    take: 500,
  });
  const requests = rows.flatMap((r) => {
    const brief = r.requestBrief as { requesterId?: string; sav?: { worksiteId: string; ref: string; title: string } } | null;
    if (!brief?.sav || !ids.has(brief.sav.worksiteId)) return [];
    // même règle que les autres demandes : le syndic / promoteur voit tout, les autres voient les leurs
    if (!(u.syndicId || u.promoterId) && brief.requesterId !== u.id) return [];
    return [{
      id: r.id, reference: `SAV-${r.createdAt.getFullYear()}-${r.id.slice(-5).toUpperCase()}`,
      worksiteId: brief.sav.worksiteId, ref: brief.sav.ref, title: brief.sav.title,
      description: r.note ?? '', createdAt: r.createdAt,
      statusLabel: r.worksiteId ? 'Intervention créée' : r.stage === 'to_prospect' ? 'Reçue · à examiner' : r.stage === 'lost' ? 'Clôturée' : 'En cours d’étude',
    }];
  });
  res.json({
    worksites: mine.filter((w) => SAV_STATUSES.includes(w.status)).map((w) => ({ id: w.id, ref: w.ref, title: w.title, building: w.acp?.name ?? null, endedOn: w.endedOn })),
    requests,
  });
}));

portalRouter.post('/worksites/:id/sav', requirePortal, asyncHandler(async (req, res) => {
  const u = req.portalUser!;
  if (!u.canRequest) throw new HttpError(403, 'Vous n’avez pas le droit d’introduire une demande. Demandez à votre gérant.');
  const input = z.object({
    description: z.string().trim().min(10, 'Décrivez le problème en quelques mots.').max(4000),
    urgency: z.enum(['normal', 'soon', 'urgent']).default('normal'),
    contactName: z.string().trim().max(200).default(''),
    contactPhone: z.string().trim().max(100).default(''),
    requestKey: z.string().uuid().optional(),
    // uniquement des photos envoyées par /requests/photos
    photos: z.array(z.object({ url: z.string().startsWith('/uploads/media/'), thumbUrl: z.string().startsWith('/uploads/media/').nullish() })).max(10).default([]),
  }).parse(req.body);
  const w = await prisma.worksite.findFirst({
    where: { id: req.params.id!, ...worksiteScope(u) },
    select: { id: true, ref: true, title: true, status: true, acpId: true, unitLabel: true, thread: { select: { id: true } } },
  });
  if (!w) throw new HttpError(404, 'Chantier introuvable');
  if (!SAV_STATUSES.includes(w.status)) throw new HttpError(422, 'Ce chantier est encore en cours : écrivez à l’équipe par la messagerie.');
  const reference = (o: { id: string; createdAt: Date }) => `SAV-${o.createdAt.getFullYear()}-${o.id.slice(-5).toUpperCase()}`;
  const key = input.requestKey ? `${u.id}:${input.requestKey}` : null;
  if (key) {
    const existing = await prisma.crmOpportunity.findUnique({ where: { portalRequestKey: key } });
    if (existing) { res.status(201).json({ id: existing.id, reference: reference(existing) }); return; }
  }
  const isUrgent = input.urgency === 'urgent';
  const opp = await prisma.crmOpportunity.create({
    data: {
      title: `SAV ${w.ref} · ${w.title}`,
      portalRequestKey: key,
      requestBrief: { ...requestBriefInput.parse({}), sav: { worksiteId: w.id, ref: w.ref, title: w.title }, requesterId: u.id },
      stage: 'to_prospect',
      contactId: u.contactId,
      acpId: w.acpId,
      source: 'portail',
      nextActionOn: new Date(),
      nextActionNote: isUrgent ? 'SAV — URGENT' : input.urgency === 'soon' ? 'SAV — à traiter cette semaine' : 'SAV à examiner',
      note: input.description,
      unitLabel: w.unitLabel,
      urgent: isUrgent,
      urgency: input.urgency,
      onSiteContactName: input.contactName || null,
      onSiteContactPhone: input.contactPhone || null,
      photos: { create: input.photos.map((p) => ({ url: p.url, thumbUrl: p.thumbUrl ?? null })) },
    },
  });
  // trace dans le fil interne du chantier, pour l'équipe qui l'a réalisé
  const thread = w.thread ?? (await prisma.thread.create({ data: { worksiteId: w.id } }));
  await prisma.message.create({
    data: { threadId: thread.id, authorName: u.label, kind: 'status', body: `Demande de SAV introduite par le client : ${input.description.slice(0, 500)}` },
  });
  await sendMail(
    'info@jjd-consult.be',
    `Demande de SAV ${w.ref} — ${u.label}`,
    [
      `${u.label} demande un service après-vente via le portail.`,
      '',
      `Chantier : ${w.ref} · ${w.title}`,
      input.description,
      input.contactName || input.contactPhone ? `Contact : ${[input.contactName, input.contactPhone].filter(Boolean).join(' · ')}` : null,
      input.photos.length ? `${input.photos.length} photo(s) jointe(s)` : null,
      input.urgency === 'soon' ? '\nÀ traiter cette semaine' : null,
      isUrgent ? '\n⚠️ URGENT' : null,
      '\nÀ retrouver dans le Pipeline JJD.',
    ].filter((l) => l !== null).join('\n'),
  ).catch((error: unknown) => console.error('Notification SAV non envoyée', error));
  res.status(201).json({ id: opp.id, reference: reference(opp) });
}));

/** Langue de l'espace client (fr, nl, en, pt-BR) — choisie par le client lui-même. */
portalRouter.put(
  '/me/locale',
  requirePortal,
  asyncHandler(async (req, res) => {
    const { locale } = z.object({ locale: z.enum(LOCALES) }).parse(req.body);
    await prisma.user.update({ where: { id: req.portalUser!.id }, data: { locale } });
    res.json({ locale });
  }),
);

/** Traduction à la volée des textes d'interface du portail hors dictionnaire (même cache que le bureau). */
portalRouter.post(
  '/translate/ui',
  requirePortal,
  asyncHandler(async (req, res) => {
    const i = z.object({ locale: z.enum(LOCALES), strings: z.array(z.string().max(300)).max(80) }).parse(req.body);
    res.json({ translations: await translateUiStrings(i.strings, i.locale) });
  }),
);

/* ------------------------------------------------- devis lisible + paiement d'une facture */

/** Un devis, ligne par ligne, tel que le client doit pouvoir le lire avant de l'accepter. */
portalRouter.get(
  '/quotes/:id',
  requirePortal,
  asyncHandler(async (req, res) => {
    const u = req.portalUser!;
    if (!portalFull(u)) throw new HttpError(403, 'Les devis de votre immeuble sont validés par le syndic.');
    const d = await prisma.document.findFirst({
      where: { id: req.params.id!, kind: 'quote', number: { not: null }, worksite: worksiteScope(u) },
      include: {
        lines: { orderBy: { position: 'asc' } },
        worksite: { select: { id: true, ref: true, title: true, status: true, address: true, city: true, acp: { select: { name: true } }, manager: mSel } },
      },
    });
    if (!d) throw new HttpError(404, 'Devis introuvable');
    const company = await getCompany();
    const validUntil = d.validUntil ?? d.dueOn ?? (d.issuedOn ? new Date(d.issuedOn.getTime() + 30 * 86400000) : null);
    res.json({
      quote: {
        id: d.id, number: d.number, title: d.title, status: d.status, intro: d.intro, acceptedOn: d.acceptedOn,
        issuedOn: d.issuedOn, validUntil, expired: d.status === 'sent' && !!validUntil && validUntil.getTime() < Date.now(),
        totalHt: d.totalHt, totalVat: d.totalVat, totalTtc: d.totalTtc,
        terms: d.terms || company.quoteTerms,
        lines: d.lines.map((l) => ({ id: l.id, kind: l.kind, label: sanitizeLineHtml(l.label), description: l.description ? sanitizeLineHtml(l.description) : null, qty: l.qty, unit: l.unit, unitPriceHt: l.unitPriceHt, totalHt: l.totalHt, vatRate: l.vatRate, optional: l.optional })),
      },
      worksite: d.worksite ? {
        id: d.worksite.id, ref: d.worksite.ref, title: d.worksite.title, stage: clientStage(d.worksite.status),
        address: [d.worksite.address, d.worksite.city].filter(Boolean).join(', '), building: d.worksite.acp?.name ?? null,
        manager: managerName(d.worksite.manager),
      } : null,
      company: { name: company.name, phone: company.phone, email: company.email },
    });
  }),
);

/** Question du client sur un devis : arrive dans le fil client du chantier, comme un message. */
portalRouter.post(
  '/quotes/:id/question',
  requirePortal,
  asyncHandler(async (req, res) => {
    const u = req.portalUser!;
    if (!portalFull(u)) throw new HttpError(403, 'Accès limité');
    const body = z.object({ body: z.string().trim().min(2).max(2000) }).parse(req.body).body;
    const d = await prisma.document.findFirst({ where: { id: req.params.id!, kind: 'quote', worksite: worksiteScope(u) }, select: { number: true, worksiteId: true } });
    if (!d?.worksiteId) throw new HttpError(404, 'Devis introuvable');
    const thread = await prisma.thread.upsert({ where: { worksiteId: d.worksiteId }, create: { worksiteId: d.worksiteId }, update: {} });
    await prisma.message.create({ data: { threadId: thread.id, authorName: u.label, kind: 'text', body: `Question sur le devis ${d.number} : ${body}`, audience: 'client' } });
    res.status(201).json({ ok: true });
  }),
);

/** De quoi payer une facture depuis son téléphone : IBAN, montant restant, communication et QR de virement. */
portalRouter.get(
  '/invoices/:id/payment',
  requirePortal,
  asyncHandler(async (req, res) => {
    const u = req.portalUser!;
    if (!portalFull(u)) throw new HttpError(403, 'Accès limité');
    const d = await prisma.document.findFirst({
      where: { id: req.params.id!, number: { not: null }, kind: { in: ['invoice', 'deposit_invoice'] }, worksite: worksiteScope(u) },
      select: { id: true, kind: true, number: true, totalTtc: true, paidAmount: true, status: true, dueOn: true, structuredComm: true, worksite: { select: { title: true } } },
    });
    if (!d || !isInvoice(d.kind)) throw new HttpError(404, 'Facture introuvable');
    const company = await getCompany();
    // facture annulée par une note de crédit : plus rien à payer
    // reste dû = total − payé − notes de crédit émises dessus (règle commune, lib/figures.ts)
    const amount = documentDueTtc(d, (await creditedTtcMap([d.id])).get(d.id) ?? 0);
    const iban = company.iban;
    const communication = d.structuredComm || d.number;
    const qr = amount > 0 && isValidBelgianIban(iban)
      ? await renderEpcQrDataUrl({ beneficiaryName: company.name, iban, amount, structuredComm: d.structuredComm }).catch(() => null)
      : null;
    res.json({ number: d.number, title: d.worksite?.title ?? null, amount, paid: d.status === 'paid' || amount === 0, dueOn: d.dueOn, beneficiary: company.name, iban, communication, structured: !!d.structuredComm, qr });
  }),
);


/* ------------------------------------------------------------ équipe du syndic / promoteur (gérant) */

/** Seul un gérant (désigné par JJD) gère l'équipe ; elle est rattachée à son syndic ou promoteur. */
function requireGerant(u: PortalUser) {
  if (u.teamRole !== 'gerant') throw new HttpError(403, 'Réservé au gérant du compte.');
}
const teamOwner = (u: PortalUser) => (u.syndicId ? { syndicId: u.syndicId } : { promoterId: u.promoterId });

const memberInput = z.object({
  name: z.string().trim().max(120).optional(),
  access: z.enum(['full', 'limited']).default('full'),
  canValidate: z.boolean().default(false),
  canRequest: z.boolean().default(true),
  buildingIds: z.array(z.string()).max(500).default([]),
});

/** N'accepte que des immeubles du portefeuille du gérant. */
async function ownBuildingIds(u: PortalUser, ids: string[]) {
  if (!ids.length) return [];
  const rows = await prisma.contact.findMany({ where: { AND: [buildingScope(u), { id: { in: ids } }] }, select: { id: true } });
  return rows.map((r) => r.id);
}

function shapeMember(m: { id: string; email: string; portalName: string | null; active: boolean; portalAccess: string; portalCanValidate: boolean; portalCanRequest: boolean; lastLoginAt: Date | null; portalBuildings: { buildingId: string }[] }) {
  return {
    id: m.id, email: m.email, name: m.portalName ?? '', active: m.active, access: m.portalAccess === 'limited' ? 'limited' : 'full',
    canValidate: m.portalCanValidate, canRequest: m.portalCanRequest, lastLoginAt: m.lastLoginAt,
    buildingIds: m.portalBuildings.map((b) => b.buildingId),
  };
}

portalRouter.get('/team', requirePortal, asyncHandler(async (req, res) => {
  const u = req.portalUser!;
  requireGerant(u);
  const [members, buildings] = await Promise.all([
    prisma.user.findMany({ where: { role: 'client', portalRole: 'gestionnaire', ...teamOwner(u) }, orderBy: { createdAt: 'asc' }, include: { portalBuildings: { select: { buildingId: true } } } }),
    prisma.contact.findMany({ where: buildingScope(u), select: { id: true, name: true }, orderBy: { name: 'asc' }, take: 1000 }),
  ]);
  res.json({ members: members.map(shapeMember), buildings });
}));

portalRouter.post('/team', requirePortal, asyncHandler(async (req, res) => {
  const u = req.portalUser!;
  requireGerant(u);
  const input = memberInput.extend({ email: z.string().trim().email() }).parse(req.body);
  const email = input.email.toLowerCase();
  if (await prisma.user.findUnique({ where: { email } })) throw new HttpError(409, 'Cette adresse e-mail a déjà un compte.');
  const ids = await ownBuildingIds(u, input.buildingIds);
  const member = await prisma.user.create({
    data: {
      email, passwordHash: await hashPassword(nanoid(24)), role: 'client',
      ...teamOwner(u), portalRole: 'gestionnaire', portalName: input.name || null, portalAccess: input.access,
      portalCanValidate: input.canValidate, portalCanRequest: input.canRequest, invitedById: u.id,
      portalBuildings: { create: ids.map((buildingId) => ({ buildingId })) },
    },
    include: { portalBuildings: { select: { buildingId: true } } },
  });
  await prisma.auditLog.create({ data: { action: 'portal_team_add', entity: 'user', entityId: member.id, meta: { by: u.label, email } } });
  await sendMail(
    email,
    'Votre accès à l’espace client JJD Consult',
    `Bonjour${input.name ? ` ${input.name}` : ''},\n\n${u.label} vous a ouvert un accès à l’espace client JJD Consult.\n\nPour vous connecter, rendez-vous sur ${env.webUrl}/portail/connexion et saisissez votre adresse e-mail : un lien de connexion vous sera envoyé.\n\nJJD Consult`,
  ).catch(() => undefined);
  res.status(201).json({ member: shapeMember(member) });
}));

async function ownMember(u: PortalUser, id: string) {
  const m = await prisma.user.findFirst({ where: { id, role: 'client', portalRole: 'gestionnaire', ...teamOwner(u) }, include: { portalBuildings: { select: { buildingId: true } } } });
  if (!m) throw new HttpError(404, 'Gestionnaire introuvable');
  return m;
}

portalRouter.patch('/team/:id', requirePortal, asyncHandler(async (req, res) => {
  const u = req.portalUser!;
  requireGerant(u);
  const m = await ownMember(u, req.params.id!);
  const input = memberInput.partial().extend({ active: z.boolean().optional() }).parse(req.body);
  const data: Record<string, unknown> = {};
  if (input.name !== undefined) data.portalName = input.name || null;
  if (input.access !== undefined) data.portalAccess = input.access;
  if (input.canValidate !== undefined) data.portalCanValidate = input.canValidate;
  if (input.canRequest !== undefined) data.portalCanRequest = input.canRequest;
  if (input.active !== undefined) data.active = input.active;
  if (input.buildingIds) {
    const ids = await ownBuildingIds(u, input.buildingIds);
    await prisma.portalUserBuilding.deleteMany({ where: { userId: m.id } });
    await prisma.portalUserBuilding.createMany({ data: ids.map((buildingId) => ({ userId: m.id, buildingId })) });
  }
  if (Object.keys(data).length) await prisma.user.update({ where: { id: m.id }, data });
  const fresh = await ownMember(u, m.id);
  await prisma.auditLog.create({ data: { action: 'portal_team_update', entity: 'user', entityId: m.id, meta: { by: u.label } } });
  res.json({ member: shapeMember(fresh) });
}));

/** Retire l'accès : le compte est désactivé (réactivable) plutôt que supprimé. */
portalRouter.delete('/team/:id', requirePortal, asyncHandler(async (req, res) => {
  const u = req.portalUser!;
  requireGerant(u);
  const m = await ownMember(u, req.params.id!);
  await prisma.user.update({ where: { id: m.id }, data: { active: false } });
  await prisma.auditLog.create({ data: { action: 'portal_team_remove', entity: 'user', entityId: m.id, meta: { by: u.label } } });
  res.json({ ok: true });
}));

/* ------------------------------------------------------------------ accès invités à une intervention */
// Le gestionnaire (ou le client) ouvre un dossier à quelqu'un d'autre — typiquement le locataire de l'appartement :
// l'invité voit ce dossier (avancement, photos, rapports, messages), jamais les montants, devis ni factures.

async function guestManageable(u: PortalUser, worksiteId: string) {
  if (u.guestOnly) throw new HttpError(403, 'Un accès invité ne peut pas inviter d’autres personnes.');
  if (!portalFull(u)) throw new HttpError(403, 'Votre accès ne permet pas de gérer les invités.');
  const w = await prisma.worksite.findFirst({ where: { AND: [worksiteScope(u), { id: worksiteId }] }, select: { id: true, ref: true, title: true } });
  if (!w) throw new HttpError(404, 'Intervention introuvable');
  return w;
}

function shapeGuest(g: { createdAt: Date; grantedById: string | null; user: { id: string; email: string; portalName: string | null; active: boolean; lastLoginAt: Date | null; portalRole: string | null } }, names: Map<string, string>) {
  return { id: g.user.id, email: g.user.email, name: g.user.portalName ?? '', active: g.user.active, lastLoginAt: g.user.lastLoginAt, since: g.createdAt, grantedBy: g.grantedById ? names.get(g.grantedById) ?? null : null, guestOnly: g.user.portalRole === 'invite' };
}

async function listGuests(worksiteId: string) {
  const rows = await prisma.portalWorksiteGuest.findMany({ where: { worksiteId }, orderBy: { createdAt: 'asc' }, include: { user: { select: { id: true, email: true, portalName: true, active: true, lastLoginAt: true, portalRole: true } } } });
  const by = [...new Set(rows.map((r) => r.grantedById).filter(Boolean) as string[])];
  const users = by.length ? await prisma.user.findMany({ where: { id: { in: by } }, select: { id: true, portalName: true, email: true, contact: { select: { name: true } }, syndic: { select: { name: true } } } }) : [];
  const names = new Map(users.map((x) => [x.id, x.portalName ?? x.contact?.name ?? x.email]));
  return rows.map((r) => shapeGuest(r, names));
}

portalRouter.get('/interventions/:id/guests', requirePortal, asyncHandler(async (req, res) => {
  const w = await guestManageable(req.portalUser!, req.params.id!);
  res.json({ guests: await listGuests(w.id) });
}));

portalRouter.post('/interventions/:id/guests', requirePortal, asyncHandler(async (req, res) => {
  const u = req.portalUser!;
  const w = await guestManageable(u, req.params.id!);
  const d = z.object({ email: z.string().trim().email().max(200), name: z.string().trim().max(120).optional() }).parse(req.body);
  const email = d.email.toLowerCase();
  let guest = await prisma.user.findUnique({ where: { email } });
  if (guest && guest.role !== 'client') throw new HttpError(409, 'Cette adresse appartient à un compte de l’équipe JJD.');
  if (!guest) {
    guest = await prisma.user.create({
      data: {
        email, passwordHash: await hashPassword(nanoid(24)), role: 'client',
        portalRole: 'invite', portalName: d.name || null, portalAccess: 'limited',
        portalCanValidate: false, portalCanRequest: false, invitedById: u.id,
      },
    });
  } else if (!guest.active && guest.portalRole === 'invite') {
    guest = await prisma.user.update({ where: { id: guest.id }, data: { active: true, ...(d.name ? { portalName: d.name } : {}) } });
  }
  await prisma.portalWorksiteGuest.upsert({ where: { userId_worksiteId: { userId: guest.id, worksiteId: w.id } }, create: { userId: guest.id, worksiteId: w.id, grantedById: u.id }, update: {} });
  await prisma.auditLog.create({ data: { action: 'portal_guest_add', entity: 'worksite', entityId: w.id, meta: { by: u.label, email } } });
  await sendMail(
    email,
    `Suivi de l’intervention ${w.ref} — JJD Consult`,
    `Bonjour${d.name ? ` ${d.name}` : ''},\n\n${u.label} vous a donné accès au suivi de l’intervention « ${w.title} » (${w.ref}) sur l’espace client JJD Consult : avancement, photos et rapports.\n\nPour vous connecter, rendez-vous sur ${env.webUrl}/portail/connexion et saisissez votre adresse e-mail : un lien de connexion vous sera envoyé.\n\nJJD Consult`,
  ).catch(() => undefined);
  res.status(201).json({ guests: await listGuests(w.id) });
}));

/** Retire l'accès à cette intervention ; un compte invité qui n'a plus aucun dossier est désactivé. */
portalRouter.delete('/interventions/:id/guests/:userId', requirePortal, asyncHandler(async (req, res) => {
  const u = req.portalUser!;
  const w = await guestManageable(u, req.params.id!);
  const g = await prisma.portalWorksiteGuest.findUnique({ where: { userId_worksiteId: { userId: req.params.userId!, worksiteId: w.id } }, include: { user: { select: { id: true, portalRole: true } } } });
  if (!g) throw new HttpError(404, 'Invité introuvable');
  await prisma.portalWorksiteGuest.delete({ where: { id: g.id } });
  if (g.user.portalRole === 'invite' && !(await prisma.portalWorksiteGuest.count({ where: { userId: g.user.id } }))) await prisma.user.update({ where: { id: g.user.id }, data: { active: false } });
  await prisma.auditLog.create({ data: { action: 'portal_guest_remove', entity: 'worksite', entityId: w.id, meta: { by: u.label, userId: g.user.id } } });
  res.json({ guests: await listGuests(w.id) });
}));

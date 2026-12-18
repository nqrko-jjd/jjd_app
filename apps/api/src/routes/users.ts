import { Router } from 'express';
import { ROLES, INTERNAL_ROLES } from '@jjd/shared';
import { prisma } from '../db.js';
import { asyncHandler, HttpError } from '../lib/http.js';
import { requireAuth, hashPassword } from '../lib/auth.js';
import { parseNewLogin, newSecret, accountLogin } from '../lib/accounts.js';
import { loginLabel } from '@jjd/shared';

export const usersRouter = Router();

function label(u: {
  email: string;
  portalName?: string | null;
  person: { firstName: string; lastName: string | null; displayName: string | null } | null;
  contact: { name: string } | null;
  syndic: { name: string } | null;
  residentOf: { name: string } | null;
}) {
  if (u.person) return u.person.displayName || `${u.person.firstName} ${u.person.lastName ?? ''}`.trim();
  // compte portail renommé (ex. « François Sanchez » plutôt que « Baltimo (syndic) ») : nom + société
  if (u.portalName) return u.syndic ? `${u.portalName} (${u.syndic.name})` : u.portalName;
  if (u.contact) return u.contact.name;
  if (u.syndic) return `${u.syndic.name} (syndic)`;
  if (u.residentOf) return `${u.residentOf.name} (résident)`;
  return loginLabel(u.email);
}

/** Liste tous les comptes de connexion (équipe + portail) pour la gestion centralisée. */
usersRouter.get(
  '/',
  requireAuth('admin'),
  asyncHandler(async (_req, res) => {
    const users = await prisma.user.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        person: { select: { id: true, firstName: true, lastName: true, displayName: true, photoThumbUrl: true } },
        contact: { select: { id: true, name: true, photoThumbUrl: true } },
        syndic: { select: { id: true, name: true } },
        residentOf: { select: { id: true, name: true } },
      },
    });
    res.json({
      items: users.map((u) => ({
        id: u.id,
        email: u.email,
        login: loginLabel(u.email),
        role: u.role,
        active: u.active,
        portalAccess: u.portalAccess,
        portalRole: u.portalRole,
        portalName: u.portalName,
        isPortfolio: !!(u.syndicId || u.promoterId),
        lastLoginAt: u.lastLoginAt,
        createdAt: u.createdAt,
        label: label(u),
        photoThumbUrl: u.person?.photoThumbUrl ?? u.contact?.photoThumbUrl ?? null,
        personId: u.person?.id ?? null,
        link: u.person ? `/app/equipe/${u.person.id}` : u.contact ? `/app/contacts/${u.contact.id}` : u.residentOf ? `/app/immeubles/${u.residentOf.id}` : null,
      })),
    });
  }),
);

/** Crée un compte de connexion (équipe bureau/terrain) — optionnellement lié à une fiche
 *  Équipe existante (`personId`), sinon un compte autonome (ex. un admin sans fiche Équipe). */
usersRouter.post(
  '/',
  requireAuth('admin'),
  asyncHandler(async (req, res) => {
    const { email: rawEmail, role, personId } = req.body as { email?: string; role?: string; personId?: string };
    const { email, phone } = parseNewLogin(rawEmail);
    if (await prisma.user.findUnique({ where: { email } })) throw new HttpError(409, phone ? 'Ce numéro de GSM est déjà utilisé' : 'Cet e-mail est déjà pris');
    if (!role || !INTERNAL_ROLES.includes(role as (typeof INTERNAL_ROLES)[number])) throw new HttpError(422, 'Rôle invalide');

    let resolvedPersonId: string | null = null;
    if (personId) {
      const person = await prisma.person.findUnique({ where: { id: personId }, include: { user: true } });
      if (!person) throw new HttpError(404, 'Fiche équipe introuvable');
      if (person.user) throw new HttpError(409, 'Un compte existe déjà pour cette personne');
      resolvedPersonId = person.id;
    }

    const password = newSecret(phone);
    const user = await prisma.user.create({
      data: { email, passwordHash: await hashPassword(password), role, personId: resolvedPersonId },
    });
    res.status(201).json({ ...accountLogin(user.email), password });
  }),
);

/** Change le rôle et/ou active/désactive un compte. */
usersRouter.patch(
  '/:id',
  requireAuth('admin'),
  asyncHandler(async (req, res) => {
    const { role, active, portalAccess, personId, portalRole, email: rawEmail, portalName } = req.body as { role?: string; active?: boolean; portalAccess?: string; personId?: string | null; portalRole?: string | null; email?: string; portalName?: string | null };
    if (req.params.id === req.user!.id && (active === false || (role && role !== 'admin'))) {
      throw new HttpError(409, 'Impossible de te désactiver ou de changer ton propre rôle depuis cet écran.');
    }
    const data: Record<string, unknown> = {};
    if (role !== undefined) {
      if (!ROLES.includes(role as (typeof ROLES)[number])) throw new HttpError(422, 'Rôle invalide');
      data.role = role;
    }
    if (active !== undefined) data.active = !!active;
    // nom affiché du compte (dans la liste des comptes, le journal et le portail)
    if (portalName !== undefined) data.portalName = String(portalName ?? '').trim().slice(0, 80) || null;
    // changer l'identifiant (e-mail ou GSM) — ex. remplacer une adresse de démo par la vraie adresse du client
    if (rawEmail !== undefined) {
      const { email, phone } = parseNewLogin(rawEmail);
      const taken = await prisma.user.findUnique({ where: { email }, select: { id: true } });
      if (taken && taken.id !== req.params.id) throw new HttpError(409, phone ? 'Ce numéro de GSM est déjà utilisé' : 'Cet e-mail est déjà pris');
      data.email = email;
    }
    if (portalAccess !== undefined) data.portalAccess = portalAccess === 'limited' ? 'limited' : 'full';
    // « gérant » : désigné ici par JJD, uniquement pour un compte syndic / promoteur (il gère ensuite ses gestionnaires)
    if (portalRole !== undefined) {
      const target = await prisma.user.findUnique({ where: { id: req.params.id }, select: { role: true, syndicId: true, promoterId: true, portalRole: true } });
      if (!target) throw new HttpError(404, 'Compte introuvable');
      if (portalRole === 'gerant') {
        if (target.role !== 'client' || !(target.syndicId || target.promoterId)) throw new HttpError(422, 'Seul un compte syndic ou promoteur peut être gérant.');
        if (target.portalRole === 'gestionnaire') throw new HttpError(422, 'Ce compte est un gestionnaire : retirez-le de l’équipe avant de le nommer gérant.');
        data.portalRole = 'gerant';
        data.portalAccess = 'full';
      } else if (portalRole === null) {
        if (target.portalRole === 'gerant') data.portalRole = null;
      } else throw new HttpError(422, 'Rôle portail invalide');
    }
    // relier le compte à sa fiche Équipe (ou le détacher : null) — ex. compte melvina@ ↔ fiche Melvina
    if (personId !== undefined) {
      if (personId) {
        const person = await prisma.person.findUnique({ where: { id: personId }, include: { user: true } });
        if (!person) throw new HttpError(404, 'Fiche équipe introuvable');
        if (person.user && person.user.id !== req.params.id) throw new HttpError(409, 'Cette personne a déjà un autre compte');
      }
      data.personId = personId || null;
    }
    const user = await prisma.user.update({ where: { id: req.params.id }, data });
    res.json({ user: { id: user.id, email: user.email, portalName: user.portalName, login: loginLabel(user.email), role: user.role, active: user.active, portalAccess: user.portalAccess, portalRole: user.portalRole } });
  }),
);

/** Nouveau mot de passe : celui choisi par l'admin (`password`), sinon un code provisoire généré, renvoyé une seule fois. */
usersRouter.post(
  '/:id/reset-password',
  requireAuth('admin'),
  asyncHandler(async (req, res) => {
    const target = await prisma.user.findUnique({ where: { id: req.params.id }, select: { email: true } });
    if (!target) throw new HttpError(404, 'Compte introuvable');
    const { phone } = accountLogin(target.email);
    const chosen = typeof req.body?.password === 'string' ? req.body.password.trim() : '';
    if (chosen && (chosen.length < 6 || chosen.length > 200)) throw new HttpError(422, 'Le mot de passe doit faire au moins 6 caractères');
    const password = chosen || newSecret(phone);
    const user = await prisma.user.update({ where: { id: req.params.id }, data: { passwordHash: await hashPassword(password) } });
    res.json({ ...accountLogin(user.email), password });
  }),
);

/** Supprime un compte de connexion (la fiche personne/contact liée n'est pas touchée). */
usersRouter.delete(
  '/:id',
  requireAuth('admin'),
  asyncHandler(async (req, res) => {
    if (req.params.id === req.user!.id) throw new HttpError(409, 'Impossible de supprimer ton propre compte.');
    await prisma.user.delete({ where: { id: req.params.id } });
    res.status(204).end();
  }),
);

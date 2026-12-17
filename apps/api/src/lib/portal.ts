import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../env.js';
import { prisma } from '../db.js';
import { HttpError } from './http.js';

export interface PortalUser {
  id: string;
  email: string;
  contactId: string | null;
  syndicId: string | null;
  promoterId: string | null;
  buildingId: string | null;
  buildingName: string | null;
  access: 'full' | 'limited';
  /** 'gerant' : désigné par JJD, gère l'équipe de son syndic/promoteur ; 'gestionnaire' : limité aux immeubles ci-dessous. */
  teamRole: 'gerant' | 'gestionnaire' | null;
  /** gestionnaire : immeubles attribués (null = pas de restriction). */
  buildingIds: string[] | null;
  canValidate: boolean;
  canRequest: boolean;
  /** interventions ouvertes à ce compte par un gestionnaire (accès invité) ; s'ajoutent à ce qu'il voit déjà. */
  guestWorksiteIds: string[];
  /** compte créé uniquement comme invité (ex. un locataire) : ne voit QUE ces interventions, sans montants. */
  guestOnly: boolean;
  label: string;
  locale: string;
}

/** true = accès complet (devis, factures, montants). */
export function portalFull(u: PortalUser): boolean {
  return u.access !== 'limited';
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      portalUser?: PortalUser;
    }
  }
}

/** Les comptes « @portail.demo » servent à David pour se mettre à la place d'un vrai client : ils se connectent
 *  en production, mais UNIQUEMENT avec leur mot de passe (privé, régénéré depuis Paramètres › Utilisateurs).
 *  Les raccourcis publics (code ou lien renvoyé directement dans la réponse) ne sont permis qu'hors production
 *  ou dans l'espace de démonstration séparé (JJD_STORE_REVIEW) : ils ouvraient de vraies données clients à n'importe qui. */
export function demoShortcutAllowed(email: string): boolean {
  return /@portail\.demo$/i.test(email) && (process.env.NODE_ENV !== 'production' || process.env.JJD_STORE_REVIEW === '1');
}

/** Plus aucun compte n'est refusé à la connexion par mot de passe (voir demoShortcutAllowed). */
export function demoPortalBlocked(_email: string): boolean {
  return false;
}

export function signPortalToken(userId: string): string {
  return jwt.sign({ sub: userId, portal: true }, env.jwtSecret, { expiresIn: '30d' });
}

export async function attachPortalUser(req: Request, _res: Response, next: NextFunction) {
  const h = req.headers.authorization;
  if (!h?.startsWith('Bearer ')) return next();
  try {
    // jeton du portail, ou jeton de connexion classique d'un compte CLIENT (appli mobile : un client connecté par
    // l'écran de l'équipe y bascule sur ses écrans client) — le rôle « client » est vérifié juste dessous
    const p = jwt.verify(h.slice(7), env.jwtSecret) as { sub: string; portal?: boolean };
    const u = await prisma.user.findUnique({ where: { id: p.sub }, include: { contact: true, syndic: true, promoter: true, residentOf: true, portalBuildings: { select: { buildingId: true } }, portalWorksites: { select: { worksiteId: true } } } });
    if (u && u.active && u.role === 'client' && !demoPortalBlocked(u.email)) {
      // le rôle d'équipe n'a de sens que pour un compte syndic / promoteur
      const teamRole = (u.syndicId || u.promoterId) && (u.portalRole === 'gerant' || u.portalRole === 'gestionnaire') ? u.portalRole : null;
      req.portalUser = {
        id: u.id,
        email: u.email,
        contactId: u.contactId,
        syndicId: u.syndicId,
        promoterId: u.promoterId,
        buildingId: u.residentOfId,
        buildingName: u.residentOf?.name ?? null,
        access: u.portalAccess === 'limited' || u.portalRole === 'invite' ? 'limited' : 'full',
        teamRole,
        buildingIds: teamRole === 'gestionnaire' ? u.portalBuildings.map((b) => b.buildingId) : null,
        canValidate: u.portalRole === 'invite' ? false : u.portalCanValidate,
        canRequest: u.portalRole === 'invite' ? false : u.portalCanRequest,
        guestWorksiteIds: u.portalWorksites.map((g) => g.worksiteId),
        guestOnly: u.portalRole === 'invite',
        label: u.portalName ?? u.syndic?.name ?? u.promoter?.name ?? u.contact?.name ?? u.residentOf?.name ?? u.email,
        locale: u.locale,
      };
    }
  } catch {
    /* token invalide */
  }
  next();
}

export function requirePortal(req: Request, _res: Response, next: NextFunction) {
  if (!req.portalUser) throw new HttpError(401, 'Connexion requise');
  next();
}

const ACP_KINDS = ['acp', 'developer'];

/** Clause Prisma : les chantiers visibles par ce client. */
export function worksiteScope(u: PortalUser): object {
  const base = baseWorksiteScope(u);
  if (!u.guestWorksiteIds?.length) return base;
  // toujours sous AND / OR : la clause est souvent étalée à côté d'un `id` (…worksiteScope(u)), qu'elle ne doit pas écraser
  const guest = { id: { in: u.guestWorksiteIds } };
  return u.guestOnly ? { AND: [guest] } : { OR: [base, guest] };
}

function baseWorksiteScope(u: PortalUser): object {
  if (u.guestOnly) return { id: '__aucun__' };
  if (u.buildingId) return { acpId: u.buildingId };
  if (u.buildingIds) return { acpId: { in: u.buildingIds }, acp: u.syndicId ? { syndicId: u.syndicId } : { promoterId: u.promoterId } };
  if (u.syndicId) return { acp: { syndicId: u.syndicId } };
  if (u.promoterId) return { acp: { promoterId: u.promoterId } };
  // client, ACP… et toute personne listée comme contact du chantier ou de l'immeuble (un gestionnaire de syndic
  // voit ainsi SES dossiers, pas tout le portefeuille du syndic)
  if (!u.contactId) return { id: '__aucun__' }; // compte sans aucun lien : ne voit rien
  return { OR: [{ clientId: u.contactId }, { acpId: u.contactId }, ...(u.contactId ? [{ contacts: { some: { contactId: u.contactId } } }, { acp: { acpKeyContacts: { some: { contactId: u.contactId } } } }] : [])] };
}

/** Clause Prisma (contre `Contact`) : les immeubles/ACP/projets visibles par ce client. */
export function buildingScope(u: PortalUser): object {
  // un invité voit l'immeuble de ses interventions (nom, adresse), rien d'autre
  if (u.guestOnly) return { acpWorksites: { some: { id: { in: u.guestWorksiteIds.length ? u.guestWorksiteIds : ['__aucun__'] } } } };
  if (u.buildingId) return { id: u.buildingId };
  if (u.buildingIds) return { id: { in: u.buildingIds }, kind: { in: ACP_KINDS }, ...(u.syndicId ? { syndicId: u.syndicId } : { promoterId: u.promoterId }) };
  if (u.syndicId) return { syndicId: u.syndicId, kind: { in: ACP_KINDS } };
  if (u.promoterId) return { promoterId: u.promoterId, kind: { in: ACP_KINDS } };
  return { OR: [{ id: u.contactId, kind: { in: ACP_KINDS } }, { acpWorksites: { some: { clientId: u.contactId } } }, ...(u.contactId ? [{ kind: { in: ACP_KINDS }, acpKeyContacts: { some: { contactId: u.contactId } } }, { kind: { in: ACP_KINDS }, acpWorksites: { some: { contacts: { some: { contactId: u.contactId } } } } }] : [])] };
}

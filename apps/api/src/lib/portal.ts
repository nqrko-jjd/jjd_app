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
    const p = jwt.verify(h.slice(7), env.jwtSecret) as { sub: string; portal?: boolean };
    if (!p.portal) return next();
    const u = await prisma.user.findUnique({ where: { id: p.sub }, include: { contact: true, syndic: true, promoter: true, residentOf: true } });
    if (u && u.active && u.role === 'client' && !demoPortalBlocked(u.email)) {
      req.portalUser = {
        id: u.id,
        email: u.email,
        contactId: u.contactId,
        syndicId: u.syndicId,
        promoterId: u.promoterId,
        buildingId: u.residentOfId,
        buildingName: u.residentOf?.name ?? null,
        access: u.portalAccess === 'limited' ? 'limited' : 'full',
        label: u.syndic?.name ?? u.promoter?.name ?? u.contact?.name ?? u.residentOf?.name ?? u.email,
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
  if (u.buildingId) return { acpId: u.buildingId };
  if (u.syndicId) return { acp: { syndicId: u.syndicId } };
  if (u.promoterId) return { acp: { promoterId: u.promoterId } };
  // client, ACP… et toute personne listée comme contact du chantier ou de l'immeuble (un gestionnaire de syndic
  // voit ainsi SES dossiers, pas tout le portefeuille du syndic)
  if (!u.contactId) return { id: '__aucun__' }; // compte sans aucun lien : ne voit rien
  return { OR: [{ clientId: u.contactId }, { acpId: u.contactId }, ...(u.contactId ? [{ contacts: { some: { contactId: u.contactId } } }, { acp: { acpKeyContacts: { some: { contactId: u.contactId } } } }] : [])] };
}

/** Clause Prisma (contre `Contact`) : les immeubles/ACP/projets visibles par ce client. */
export function buildingScope(u: PortalUser): object {
  if (u.buildingId) return { id: u.buildingId };
  if (u.syndicId) return { syndicId: u.syndicId, kind: { in: ACP_KINDS } };
  if (u.promoterId) return { promoterId: u.promoterId, kind: { in: ACP_KINDS } };
  return { OR: [{ id: u.contactId, kind: { in: ACP_KINDS } }, { acpWorksites: { some: { clientId: u.contactId } } }, ...(u.contactId ? [{ kind: { in: ACP_KINDS }, acpKeyContacts: { some: { contactId: u.contactId } } }, { kind: { in: ACP_KINDS }, acpWorksites: { some: { contacts: { some: { contactId: u.contactId } } } } }] : [])] };
}

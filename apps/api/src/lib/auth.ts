import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import type { Role } from '@jjd/shared';
import { env } from '../env.js';
import { prisma } from '../db.js';
import { HttpError } from './http.js';

export interface AuthUser {
  id: string;
  email: string;
  role: Role;
  isPartner: boolean;
  /** Limite l'accès aux chantiers d'une entité (jjd | tonton | m7) ; null = tout. */
  entityScope: string | null;
  personId: string | null;
  contactId: string | null;
  locale: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export function hashPassword(pw: string): Promise<string> {
  return bcrypt.hash(pw, 10);
}
export function verifyPassword(pw: string, hash: string): Promise<boolean> {
  return bcrypt.compare(pw, hash);
}

export function signToken(userId: string): string {
  return jwt.sign({ sub: userId }, env.jwtSecret, { expiresIn: '30d' });
}

async function loadUser(token: string): Promise<AuthUser | null> {
  try {
    const payload = jwt.verify(token, env.jwtSecret) as { sub: string; portal?: boolean };
    if (payload.portal) return null; // jeton du portail client : réservé aux routes du portail
    const u = await prisma.user.findUnique({ where: { id: payload.sub } });
    if (!u || !u.active) return null;
    return {
      id: u.id,
      email: u.email,
      role: u.role as Role,
      isPartner: u.isPartner,
      entityScope: u.entityScope ?? null,
      personId: u.personId,
      contactId: u.contactId,
      locale: u.locale,
    };
  } catch {
    return null;
  }
}

/** Attache req.user si un token valide est présent (n'échoue pas sinon). */
export async function attachUser(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) {
    req.user = (await loadUser(header.slice(7))) ?? undefined;
  }
  next();
}

/** Exige une session ; optionnellement restreint à certains rôles. */
export function requireAuth(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) throw new HttpError(401, 'Connexion requise');
    if (roles.length && !roles.includes(req.user.role)) {
      throw new HttpError(403, 'Accès refusé');
    }
    next();
  };
}

/** Réservé aux associés (partage des bénéfices). */
export function requirePartner(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) throw new HttpError(401, 'Connexion requise');
  if (!req.user.isPartner) throw new HttpError(403, 'Réservé aux associés');
  next();
}

export const STAFF: Role[] = ['admin', 'office', 'foreman', 'worker'];
export const OFFICE: Role[] = ['admin', 'office'];
/** Commercial(e) : pipeline, devis, clients/immeubles/chantiers (sans marges ni factures), équipe sans paie ni horaires, ses propres heures.
 *  Rôle volontairement absent de STAFF et OFFICE : chaque route qui lui est ouverte l'ajoute explicitement. */
export const SALES: Role = 'sales';
/** Le magasinier n'est volontairement PAS dans STAFF (qui donne accès aux chantiers, messages, etc.) :
 *  ses droits se limitent au stock, aux préparations/réceptions et au parc d'outillage. */
export const STOCK_READ: Role[] = ['admin', 'office', 'foreman', 'worker', 'storekeeper'];
/** Mouvements de stock (entrées/sorties/inventaire, scan). */
export const STOCK_MOVE: Role[] = ['admin', 'office', 'foreman', 'storekeeper'];
/** Gestion du stock : fiches articles, fournisseurs, codes-barres, préparations, réceptions. */
export const STOCK_MANAGE: Role[] = ['admin', 'office', 'storekeeper'];
/** Bureau + chefs de chantier (saisie terrain : dépenses, achats matériel…). */
export const FIELD_OFFICE: Role[] = ['admin', 'office', 'foreman'];

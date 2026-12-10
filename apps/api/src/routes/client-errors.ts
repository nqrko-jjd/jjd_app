import { Router } from 'express';
import { requireAuth, OFFICE } from '../lib/auth.js';

/**
 * Erreurs JavaScript remontées par les navigateurs (écran « Application error » sur un appareil qu'on n'a pas sous la main :
 * écran interactif, vieille tablette…). Gardées en mémoire (les 100 dernières) et écrites dans les logs du serveur.
 */
interface ClientError { at: string; url: string; message: string; stack: string; ua: string; ip: string }
const recent: ClientError[] = [];
const perIp = new Map<string, { n: number; since: number }>();
const cut = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : '');

export const clientErrorsRouter = Router();

clientErrorsRouter.post('/', (req, res) => {
  const ip = String(req.headers['x-real-ip'] ?? req.ip ?? '');
  const now = Date.now();
  const q = perIp.get(ip);
  if (q && now - q.since < 60_000) { if (++q.n > 20) return res.status(204).end(); } else perIp.set(ip, { n: 1, since: now });
  const b = (req.body ?? {}) as Record<string, unknown>;
  const e: ClientError = { at: new Date().toISOString(), url: cut(b.url, 300), message: cut(b.message, 500), stack: cut(b.stack, 3000), ua: cut(req.headers['user-agent'], 300), ip };
  recent.unshift(e);
  recent.length = Math.min(recent.length, 100);
  // eslint-disable-next-line no-console
  console.warn('[erreur navigateur]', e.url, '|', e.message, '|', e.ua);
  res.status(204).end();
});

clientErrorsRouter.get('/', requireAuth(...OFFICE), (_req, res) => {
  res.json({ items: recent });
});

/**
 * Envoi des campagnes par Brevo (API « transactionnelle » : un mail personnalisé par destinataire).
 * La clé API se règle sans toucher au serveur : Paramètres → Envoi des campagnes (enregistrée en base,
 * jamais renvoyée au navigateur) ; une variable BREVO_API_KEY sur le serveur a la priorité.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { prisma } from '../db.js';
import { env } from '../env.js';

const KEY = 'brevo:apiKey';

export async function brevoKey(): Promise<string | null> {
  const fromEnv = (process.env.BREVO_API_KEY ?? '').trim();
  if (fromEnv) return fromEnv;
  const row = await prisma.setting.findUnique({ where: { key: KEY } });
  const k = (row?.value as { key?: string } | null)?.key?.trim();
  return k || null;
}

export async function setBrevoKey(key: string | null) {
  if (!key) { await prisma.setting.deleteMany({ where: { key: KEY } }); return; }
  await prisma.setting.upsert({ where: { key: KEY }, create: { key: KEY, value: { key } }, update: { value: { key } } });
}

export class BrevoError extends Error {
  constructor(message: string, public status: number, public retryable: boolean) { super(message); }
}

async function call<T>(key: string, path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const r = await fetch(`${(process.env.BREVO_API_BASE ?? 'https://api.brevo.com/v3').replace(/\/$/, '')}${path}`, { // BREVO_API_BASE : faux Brevo pour les tests
    method: init.method ?? 'GET',
    headers: { 'api-key': key, accept: 'application/json', ...(init.body ? { 'content-type': 'application/json' } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await r.text();
  let data: unknown = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* réponse non JSON */ }
  if (!r.ok) {
    const msg = (data as { message?: string } | null)?.message ?? `Brevo : erreur ${r.status}`;
    throw new BrevoError(msg, r.status, r.status === 429 || r.status >= 500);
  }
  return data as T;
}

/** État du compte (clé valide, adresse d'envoi validée chez Brevo, crédits restants). */
export async function brevoStatus() {
  const key = await brevoKey();
  if (!key) return { configured: false as const };
  try {
    const acc = await call<{ email: string; companyName?: string; plan?: { type: string; credits: number; creditsType?: string }[] }>(key, '/account');
    const senders = await call<{ senders: { email: string; active: boolean }[] }>(key, '/senders').catch(() => ({ senders: [] }));
    return {
      configured: true as const, ok: true, account: acc.companyName || acc.email,
      fromEnv: !!(process.env.BREVO_API_KEY ?? '').trim(),
      senders: senders.senders.map((s) => ({ email: s.email.toLowerCase(), active: s.active })),
      credits: acc.plan?.map((p) => ({ type: p.type, credits: p.credits, unit: p.creditsType ?? null })) ?? [],
    };
  } catch (e) {
    return { configured: true as const, ok: false, error: e instanceof Error ? e.message : 'Brevo injoignable' };
  }
}

export async function brevoSend(m: {
  from: { name: string; email: string }; to: { email: string; name?: string | null }; replyTo?: string | null;
  subject: string; html: string; text: string; unsubscribeUrl: string; oneClickUrl: string; tag: string;
}): Promise<string> {
  const key = await brevoKey();
  if (!key) throw new BrevoError('Brevo n’est pas configuré (Paramètres → Envoi des campagnes).', 0, false);
  const r = await call<{ messageId?: string }>(key, '/smtp/email', {
    method: 'POST',
    body: {
      sender: m.from,
      to: [{ email: m.to.email, ...(m.to.name ? { name: m.to.name } : {}) }],
      ...(m.replyTo ? { replyTo: { email: m.replyTo } } : {}),
      subject: m.subject, htmlContent: m.html, textContent: m.text,
      tags: [m.tag],
      // désinscription en un clic depuis Gmail / Outlook (obligatoire pour les envois groupés)
      headers: { 'List-Unsubscribe': `<${m.oneClickUrl}>, <${m.unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    },
  });
  return (r.messageId ?? '').replace(/^<|>$/g, '');
}

/* ------------------------------------------------------------------ jetons publics (désinscription, webhook) */

const sign = (s: string) => createHmac('sha256', env.jwtSecret).update(s).digest('base64url');

/** Jeton de désinscription : l'adresse + la campagne, signés (un lien ne peut pas désinscrire quelqu'un d'autre). */
export function unsubscribeToken(email: string, campaignId: string) {
  const payload = Buffer.from(JSON.stringify({ e: email.toLowerCase(), c: campaignId })).toString('base64url');
  return `${payload}.${sign(`unsub:${payload}`).slice(0, 32)}`;
}
export function readUnsubscribeToken(token: string): { email: string; campaignId: string } | null {
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const want = sign(`unsub:${payload}`).slice(0, 32);
  if (want.length !== sig.length || !timingSafeEqual(Buffer.from(want), Buffer.from(sig))) return null;
  try { const v = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); return v?.e ? { email: String(v.e), campaignId: String(v.c ?? '') } : null; } catch { return null; }
}

/** Secret de l'adresse du webhook Brevo (dérivé du secret du serveur : rien d'autre à configurer). */
export const webhookToken = () => sign('brevo-webhook').slice(0, 32);
export const publicBase = () => env.webUrl.replace(/\/$/, '');
export const unsubscribePageUrl = (token: string) => `${publicBase()}/desinscription/${token}`;
export const unsubscribeOneClickUrl = (token: string) => `${publicBase()}/jjd-api/api/public/unsubscribe/${token}`;
export const brevoWebhookUrl = () => `${publicBase()}/jjd-api/api/brevo-webhook/${webhookToken()}`; // hors /public : pas de limite de 10 req/min

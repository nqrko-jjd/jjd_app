/**
 * Doublons possibles d'une société avant de la créer (saisie d'un prospect, import Excel/CSV) :
 * même n° de TVA/BCE, même e-mail, même téléphone ou même nom (normalisé, sans forme juridique).
 */
import { normalizeName } from '@jjd/shared';
import { prisma } from '../db.js';

const LEGAL_FORMS = /\b(srl|sprl|sa|nv|bv|bvba|sc|scrl|scs|snc|asbl|vzw|cv|cvba|comm v|gcv|ltd|sarl|sas|gmbh)\b/g;
export const companyKey = (name: string) => normalizeName(name).replace(LEGAL_FORMS, ' ').replace(/\s+/g, ' ').trim();
export const vatDigits = (v: string | null | undefined) => { const d = (v ?? '').replace(/\D/g, ''); return d.length >= 9 ? d.padStart(10, '0') : ''; };
export const phoneDigits = (p: string | null | undefined) => { let d = (p ?? '').replace(/\D/g, ''); if (d.startsWith('0032')) d = d.slice(4); else if (d.startsWith('32')) d = d.slice(2); if (d.startsWith('0')) d = d.slice(1); return d.length >= 8 ? d : ''; };
export const emailKey = (e: string | null | undefined) => (e ?? '').trim().toLowerCase();

export interface DupCandidate { id: string; name: string; type: string; email: string | null; phone: string | null; vat: string | null; city: string | null; why: string[] }

type Row = { id: string; name: string; type: string; email: string | null; phone: string | null; vat: string | null; city: string | null; normalizedName: string };
let index: { at: number; rows: Row[] } | null = null;

/** Index des fiches clients/prospects (gardé 30 s : un import compare des centaines de lignes). */
async function contactIndex(): Promise<Row[]> {
  if (index && Date.now() - index.at < 30_000) return index.rows;
  const rows = await prisma.contact.findMany({
    where: { type: { in: ['client', 'both', 'prospect'] } },
    select: { id: true, name: true, type: true, email: true, phone: true, vat: true, city: true, normalizedName: true, contactPersons: { select: { email: true, phone: true } } },
  });
  // les e-mails / téléphones des interlocuteurs comptent aussi
  const flat = rows.map((r) => ({ ...r, extraEmails: r.contactPersons.map((p) => emailKey(p.email)).filter(Boolean), extraPhones: r.contactPersons.map((p) => phoneDigits(p.phone)).filter(Boolean) }));
  index = { at: Date.now(), rows: flat as unknown as Row[] };
  return index.rows;
}
export function resetDuplicateIndex() { index = null; }

export async function findDuplicates(x: { name?: string | null; vat?: string | null; email?: string | null; phone?: string | null }, excludeId?: string): Promise<DupCandidate[]> {
  const rows = await contactIndex();
  const k = x.name ? companyKey(x.name) : '';
  const v = vatDigits(x.vat), e = emailKey(x.email), p = phoneDigits(x.phone);
  const out: DupCandidate[] = [];
  for (const r of rows as (Row & { extraEmails?: string[]; extraPhones?: string[] })[]) {
    if (r.id === excludeId) continue;
    const why: string[] = [];
    if (v && vatDigits(r.vat) === v) why.push('même n° TVA/BCE');
    if (e && (emailKey(r.email) === e || r.extraEmails?.includes(e))) why.push('même e-mail');
    if (p && (phoneDigits(r.phone) === p || r.extraPhones?.includes(p))) why.push('même téléphone');
    if (k && k.length >= 3 && companyKey(r.name) === k) why.push('même nom');
    if (why.length) out.push({ id: r.id, name: r.name, type: r.type, email: r.email, phone: r.phone, vat: r.vat, city: r.city, why });
  }
  return out.sort((a, b) => b.why.length - a.why.length).slice(0, 5);
}

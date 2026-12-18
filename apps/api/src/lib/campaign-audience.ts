/**
 * Destinataires d'une campagne, résolus au niveau de l'INTERLOCUTEUR (et de l'adresse générale de la société) :
 * motif d'inclusion ou d'exclusion pour chacun, dédoublonnage par adresse normalisée, langue, cas ambigus.
 * Fonction pure (testée) : les fiches sont lues par loadAudienceContacts().
 * Rien ici n'envoie ni ne met en file quoi que ce soit.
 */
import { mailingEligibility, guessEmailKind } from './prospect-eligibility.js';

export interface AudienceContact {
  id: string; name: string; type: string; kind: string | null; email: string | null;
  profile: { language: string | null; status: string | null; doNotContact: boolean; legalBasis: string | null; emailKind: string | null; consentAt: Date | string | null } | null;
  persons: { id: string; name: string; role: string | null; email: string | null }[];
}
export type ExclusionReason =
  | 'no_email' | 'invalid_email' | 'opted_out' | 'rejected' | 'do_not_contact' | 'not_eligible' | 'duplicate' | 'removed';
export interface Recipient {
  email: string; name: string | null; firstName: string | null; lastName: string | null; role: string | null;
  contactId: string; contactName: string; personId: string | null; kind: 'generic' | 'nominative' | 'unknown';
  language: 'fr' | 'nl' | 'en'; languageGuessed: boolean; reason: string; sources: { contactId: string; contactName: string }[];
}
export interface Exclusion { contactId: string; contactName: string; personId: string | null; name: string | null; email: string | null; code: ExclusionReason; reason: string }
export interface Ambiguity { email?: string; contactId?: string; contactName?: string; code: 'several_people' | 'several_languages' | 'shared_address' | 'language_unknown' | 'generic_and_people'; detail: string }
export interface AudienceResult {
  recipients: Recipient[]; excluded: Exclusion[]; ambiguities: Ambiguity[];
  counts: { contacts: number; candidates: number; eligible: number; excluded: number; byLanguage: Record<string, number>; byReason: Record<string, number> };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;
export const normEmail = (e: string | null | undefined) => (e ?? '').trim().toLowerCase();
const LANGS = new Set(['fr', 'nl', 'en']);
function splitName(n: string | null): [string | null, string | null] {
  const parts = (n ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return [parts[0] ?? null, null];
  return [parts[0]!, parts.slice(1).join(' ')];
}

export interface AudienceOptions {
  include?: 'all' | 'generic' | 'people'; // adresse générale + interlocuteurs (défaut), seulement l'adresse générale, seulement les interlocuteurs
  optedOut: Set<string>; // liste d'opposition (désinscription, demande, plainte)
  rejected: Set<string>; // adresses précédemment rejetées (rebond)
}

export function resolveAudience(contacts: AudienceContact[], opts: AudienceOptions): AudienceResult {
  const include = opts.include ?? 'all';
  const excluded: Exclusion[] = [];
  const ambiguities: Ambiguity[] = [];
  const byEmail = new Map<string, Recipient>();
  let candidates = 0;

  for (const c of contacts) {
    const lang0 = c.profile?.language && LANGS.has(c.profile.language) ? (c.profile.language as Recipient['language']) : null;
    const cands: { email: string | null; name: string | null; role: string | null; personId: string | null; isPerson: boolean }[] = [];
    if (include !== 'people') cands.push({ email: c.email, name: null, role: null, personId: null, isPerson: false });
    if (include !== 'generic') for (const p of c.persons) cands.push({ email: p.email, name: p.name, role: p.role, personId: p.id, isPerson: true });
    const withEmail = cands.filter((x) => normEmail(x.email));
    if (!withEmail.length) {
      excluded.push({ contactId: c.id, contactName: c.name, personId: null, name: null, email: null, code: 'no_email', reason: 'Aucune adresse e-mail sur la fiche ni chez ses interlocuteurs' });
      continue;
    }
    let keptForContact = 0;
    for (const x of withEmail) {
      candidates++;
      const email = normEmail(x.email);
      const base = { contactId: c.id, contactName: c.name, personId: x.personId, name: x.name, email };
      if (!EMAIL_RE.test(email)) { excluded.push({ ...base, code: 'invalid_email', reason: 'Adresse invalide' }); continue; }
      if (c.profile?.doNotContact || c.profile?.status === 'do_not_contact') { excluded.push({ ...base, code: 'do_not_contact', reason: 'Fiche marquée « Ne plus contacter »' }); continue; }
      if (opts.optedOut.has(email)) { excluded.push({ ...base, code: 'opted_out', reason: 'Désinscrite ou opposée (liste d’opposition)' }); continue; }
      if (opts.rejected.has(email)) { excluded.push({ ...base, code: 'rejected', reason: 'Adresse rejetée lors d’un envoi précédent' }); continue; }
      // règle d'envoi : le type d'adresse réglé sur la fiche vaut pour l'adresse générale, pas pour les interlocuteurs
      const elig = mailingEligibility({
        email, kind: c.kind, contactType: c.type,
        profile: c.profile ? { ...c.profile, emailKind: x.isPerson ? null : c.profile.emailKind } : null,
      });
      if (!elig.ok) { excluded.push({ ...base, code: 'not_eligible', reason: elig.reason }); continue; }
      const existing = byEmail.get(email);
      if (existing) {
        existing.sources.push({ contactId: c.id, contactName: c.name });
        excluded.push({ ...base, code: 'duplicate', reason: `Même adresse que pour « ${existing.contactName} » : un seul envoi` });
        if (lang0 && lang0 !== existing.language) ambiguities.push({ email, code: 'several_languages', detail: `${email} : « ${existing.contactName} » en ${existing.language.toUpperCase()}, « ${c.name} » en ${lang0.toUpperCase()}` });
        else ambiguities.push({ email, code: 'shared_address', detail: `${email} est l’adresse de plusieurs fiches : « ${existing.contactName} », « ${c.name} »` });
        continue;
      }
      const [firstName, lastName] = x.isPerson ? splitName(x.name) : [null, null];
      const kind = (x.isPerson ? guessEmailKind(email) : (c.profile?.emailKind as 'generic' | 'nominative' | null) ?? guessEmailKind(email)) ?? 'unknown';
      byEmail.set(email, {
        email, name: x.name, firstName, lastName, role: x.role, contactId: c.id, contactName: c.name, personId: x.personId,
        kind, language: lang0 ?? 'fr', languageGuessed: !lang0, reason: elig.reason, sources: [{ contactId: c.id, contactName: c.name }],
      });
      keptForContact++;
    }
    if (!lang0 && keptForContact) ambiguities.push({ contactId: c.id, contactName: c.name, code: 'language_unknown', detail: `« ${c.name} » : langue non renseignée, français par défaut` });
    if (keptForContact > 1) {
      const kept = [...byEmail.values()].filter((r) => r.contactId === c.id);
      const hasGeneric = kept.some((r) => !r.personId);
      ambiguities.push({ contactId: c.id, contactName: c.name, code: hasGeneric ? 'generic_and_people' : 'several_people', detail: `« ${c.name} » recevra ${keptForContact} e-mails (${kept.map((r) => r.name ?? 'adresse générale').join(', ')})` });
    }
  }

  const recipients = [...byEmail.values()];
  const byLanguage: Record<string, number> = {};
  for (const r of recipients) byLanguage[r.language] = (byLanguage[r.language] ?? 0) + 1;
  const byReason: Record<string, number> = {};
  for (const e of excluded) byReason[e.code] = (byReason[e.code] ?? 0) + 1;
  return { recipients, excluded, ambiguities, counts: { contacts: contacts.length, candidates, eligible: recipients.length, excluded: excluded.length, byLanguage, byReason } };
}

/** Adresses retirées à la main dans la campagne : elles passent dans les exclus (jamais envoyées), les comptes suivent. */
export function applyRemoved(r: AudienceResult, removed: string[]): AudienceResult {
  if (!removed.length) return r;
  const out = new Set(removed.map((e) => e.trim().toLowerCase()));
  const recipients = r.recipients.filter((x) => !out.has(x.email));
  const gone = r.recipients.filter((x) => out.has(x.email));
  const excluded = [...r.excluded, ...gone.map((x) => ({ contactId: x.contactId, contactName: x.contactName, personId: x.personId, name: x.name, email: x.email, code: 'removed' as const, reason: 'Retiré à la main de cette campagne' }))];
  const byLanguage: Record<string, number> = {};
  for (const x of recipients) byLanguage[x.language] = (byLanguage[x.language] ?? 0) + 1;
  const byReason: Record<string, number> = {};
  for (const e of excluded) byReason[e.code] = (byReason[e.code] ?? 0) + 1;
  return { ...r, recipients, excluded, counts: { ...r.counts, eligible: recipients.length, excluded: excluded.length, byLanguage, byReason } };
}

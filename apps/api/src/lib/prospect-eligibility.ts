/**
 * Peut-on envoyer un mailing de prospection à cette adresse ? Règles belges (AR du 4 avril 2003, RGPD), appliquées
 * de façon prudente — jamais « toute adresse professionnelle est autorisée » :
 * - opposition (désinscription, demande, plainte) ou « ne plus contacter » → jamais ;
 * - consentement enregistré → oui ;
 * - client existant (services similaires, avec désinscription à chaque envoi) → oui ;
 * - intérêt légitime → seulement une adresse générique (info@, contact@…) d'une personne morale ; une adresse nominative
 *   (prenom.nom@) ou un particulier demande un consentement ;
 * - base juridique inconnue ou « aucune » → non, à qualifier d'abord.
 */
const GENERIC_LOCAL = /^(info|infos|contact|contacts|admin|administration|office|bureau|secretariat|secr[eé]tariat|accueil|hello|bonjour|mail|email|sales|vente|ventes|commercial|compta|comptabilite|comptabilité|facturation|invoices?|billing|gestion|syndic|syndics|immo|immobilier|technique|tech|support|service|services|team|equipe|direction|management|reception|general|algemeen|onthaal|boekhouding|kantoor|projets?|projects?|devis|offres?|rh|jobs|newsletter|marketing)([._-]?\w{0,12})?$/i;

/** Devine si une adresse est générique ou nominative (null : on ne sait pas, à qualifier). */
export function guessEmailKind(email: string | null | undefined): 'generic' | 'nominative' | null {
  const local = (email ?? '').trim().toLowerCase().split('@')[0];
  if (!local) return null;
  if (GENERIC_LOCAL.test(local)) return 'generic';
  if (/^[a-zà-ÿ]+[._-][a-zà-ÿ]+$/i.test(local) || /^[a-z]\.?[a-zà-ÿ]{2,}$/i.test(local)) return 'nominative';
  return null;
}

export interface EligibilityInput {
  email: string | null | undefined;
  kind?: string | null; // Contact.kind : individual = particulier
  contactType?: string | null; // client | prospect | …
  profile?: { status?: string | null; doNotContact?: boolean | null; legalBasis?: string | null; emailKind?: string | null; consentAt?: Date | string | null } | null;
  optedOut?: boolean;
}
export interface Eligibility { ok: boolean; reason: string }

export function mailingEligibility(x: EligibilityInput): Eligibility {
  const email = (x.email ?? '').trim();
  if (!email || !email.includes('@')) return { ok: false, reason: 'Pas d’adresse e-mail' };
  if (x.optedOut) return { ok: false, reason: 'Désinscrit / opposition enregistrée' };
  const p = x.profile ?? {};
  if (p.doNotContact || p.status === 'do_not_contact') return { ok: false, reason: 'Marqué « ne plus contacter »' };
  const basis = p.legalBasis ?? null;
  if (basis === 'none') return { ok: false, reason: 'Aucune base juridique pour la prospection par e-mail' };
  if (basis === 'consent') return p.consentAt ? { ok: true, reason: 'Consentement enregistré' } : { ok: false, reason: 'Consentement indiqué mais sans date : à compléter' };
  if (basis === 'client' || (!basis && (x.contactType === 'client' || x.contactType === 'both'))) return { ok: true, reason: 'Client existant (services similaires)' };
  if (basis === 'legitimate_interest' || !basis) {
    if (x.kind === 'individual') return { ok: false, reason: 'Particulier : consentement requis' };
    const kind = p.emailKind ?? guessEmailKind(email);
    if (kind === 'generic') return { ok: true, reason: 'Adresse générique de société (intérêt légitime)' };
    if (kind === 'nominative') return { ok: false, reason: 'Adresse nominative : consentement requis' };
    return { ok: false, reason: 'Type d’adresse à préciser (générique ou nominative)' };
  }
  return { ok: false, reason: 'Base juridique à préciser' };
}

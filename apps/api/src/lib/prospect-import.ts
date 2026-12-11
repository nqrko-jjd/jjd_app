/**
 * Import de prospects depuis Excel / CSV : correspondance des colonnes, normalisation des valeurs, détection des
 * doublons (base et fichier) et création par lot annulable. Rien n'est écrit avant la confirmation.
 */
import { normalizeName, CRM_CLIENT_TYPES, PROSPECT_INTERESTS } from '@jjd/shared';
import { prisma } from '../db.js';
import { findDuplicates, resetDuplicateIndex, companyKey, vatDigits, emailKey, phoneDigits, type DupCandidate } from './contact-duplicates.js';
import { guessEmailKind } from './prospect-eligibility.js';

/** Champs qu'une colonne du fichier peut remplir. */
export const IMPORT_FIELDS = [
  { key: 'name', label: 'Société *', hints: ['societe', 'société', 'entreprise', 'nom', 'name', 'company', 'raison sociale', 'denomination', 'naam', 'bedrijf', 'firma'] },
  { key: 'category', label: 'Catégorie', hints: ['categorie', 'catégorie', 'type', 'secteur', 'category', 'activite', 'activité'] },
  { key: 'email', label: 'E-mail général', hints: ['email', 'e-mail', 'mail', 'courriel', 'adresse mail', 'adresse e-mail'] },
  { key: 'phone', label: 'Téléphone', hints: ['telephone', 'téléphone', 'tel', 'tél', 'phone', 'gsm', 'telefoon'] },
  { key: 'vat', label: 'N° TVA / BCE', hints: ['tva', 'bce', 'vat', 'btw', 'numero entreprise', 'n entreprise', 'kbo', 'ondernemingsnummer'] },
  { key: 'address', label: 'Adresse (rue et n°)', hints: ['adresse', 'rue', 'address', 'street', 'straat', 'adres'] },
  { key: 'postalCode', label: 'Code postal', hints: ['code postal', 'cp', 'postal', 'zip', 'postcode'] },
  { key: 'city', label: 'Commune', hints: ['ville', 'commune', 'localite', 'localité', 'city', 'gemeente', 'stad'] },
  { key: 'region', label: 'Région', hints: ['region', 'région', 'province', 'provincie'] },
  { key: 'language', label: 'Langue', hints: ['langue', 'language', 'taal'] },
  { key: 'website', label: 'Site internet', hints: ['site', 'site web', 'website', 'url', 'web'] },
  { key: 'buildingsManaged', label: 'Immeubles gérés', hints: ['immeubles', 'nb immeubles', 'nombre d immeubles', 'buildings', 'gebouwen', 'acp'] },
  { key: 'potential', label: 'Potentiel', hints: ['potentiel', 'potential', 'priorite', 'priorité'] },
  { key: 'origin', label: 'Origine', hints: ['origine', 'source', 'provenance'] },
  { key: 'interests', label: 'Prestations / intérêts', hints: ['interet', 'intérêt', 'interets', 'prestations', 'besoins', 'services'] },
  { key: 'notes', label: 'Notes', hints: ['note', 'notes', 'commentaire', 'commentaires', 'remarque', 'remarques', 'opmerking'] },
  { key: 'personName', label: 'Interlocuteur : nom', hints: ['contact', 'interlocuteur', 'personne', 'nom contact', 'gestionnaire', 'contactpersoon'] },
  { key: 'personRole', label: 'Interlocuteur : fonction', hints: ['fonction', 'poste', 'role', 'rôle', 'titre', 'functie'] },
  { key: 'personEmail', label: 'Interlocuteur : e-mail', hints: ['email contact', 'mail contact', 'e-mail contact', 'email interlocuteur'] },
  { key: 'personPhone', label: 'Interlocuteur : téléphone', hints: ['tel contact', 'gsm contact', 'telephone contact', 'téléphone contact'] },
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number]['key'];

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Colonne du fichier → champ, d'après l'intitulé (le premier qui correspond le mieux). */
export function suggestMapping(headers: string[]): Record<string, ImportField | ''> {
  const out: Record<string, ImportField | ''> = {};
  const used = new Set<string>();
  // les intitulés les plus précis d'abord (« email contact » avant « email »)
  const ordered = [...IMPORT_FIELDS].sort((a, b) => Math.max(...b.hints.map((h) => h.length)) - Math.max(...a.hints.map((h) => h.length)));
  for (const h of headers) {
    const f = fold(h);
    let best: ImportField | '' = '';
    let bestLen = 0;
    for (const field of ordered) {
      if (used.has(field.key)) continue;
      for (const hint of field.hints) {
        const k = fold(hint);
        if ((f === k || f.startsWith(k + ' ') || f.endsWith(' ' + k) || f.includes(' ' + k + ' ')) && k.length > bestLen) { best = field.key; bestLen = k.length; }
      }
    }
    out[h] = best;
    if (best) used.add(best);
  }
  return out;
}

export function regionFromPostalCode(pc: string | null | undefined): string | null {
  const n = Number((pc ?? '').replace(/\D/g, '').slice(0, 4));
  if (!n || n < 1000 || n > 9999) return null;
  if (n < 1300) return 'bruxelles';
  if (n < 1500) return 'brabant_wallon';
  if (n < 2000 || (n >= 3000 && n < 3500)) return 'brabant_flamand';
  if (n >= 4000 && n < 5000) return 'liege';
  if (n >= 5000 && n < 6000) return 'namur';
  if ((n >= 6000 && n < 6600) || (n >= 7000 && n < 8000)) return 'hainaut';
  if (n >= 6600 && n < 7000) return 'luxembourg';
  return 'flandre';
}
function categoryOf(v: string): string | null {
  const f = fold(v);
  if (!f) return null;
  if ((CRM_CLIENT_TYPES as readonly string[]).includes(f.replace(/ /g, '_'))) return f.replace(/ /g, '_');
  if (/conseil/.test(f)) return 'conseil_copro';
  if (/syndic|gestion|gerance|property|beheer/.test(f)) return 'syndic';
  if (/archi|bureau d etude|ingenieur|engineer/.test(f)) return 'architecte';
  if (/promot|develop|ontwikkel|immobili/.test(f)) return 'promoteur';
  if (/commune|cpas|public|ville|region|gemeente|ocmw/.test(f)) return 'public';
  if (/horeca|commerce|magasin|restaurant|hotel|shop/.test(f)) return 'commerce';
  if (/particulier|prive|private/.test(f)) return 'particulier';
  return 'entreprise';
}
const langOf = (v: string) => { const f = fold(v); return /^(nl|neder|vlaams|dutch|flam)/.test(f) ? 'nl' : /^(en|angl|engl)/.test(f) ? 'en' : /^(fr|fran)/.test(f) ? 'fr' : null; };
const potOf = (v: string) => { const f = fold(v); return /fort|haut|high|eleve|a\b|1\b/.test(f) ? 'high' : /moy|medium|b\b|2\b/.test(f) ? 'medium' : /faible|bas|low|c\b|3\b/.test(f) ? 'low' : null; };
const regionOf = (v: string) => {
  const f = fold(v);
  if (/brux|brus|bxl/.test(f)) return 'bruxelles'; if (/brabant w|bw/.test(f)) return 'brabant_wallon'; if (/brabant f|vlaams brabant/.test(f)) return 'brabant_flamand';
  if (/hainaut|henegouwen/.test(f)) return 'hainaut'; if (/namur|namen/.test(f)) return 'namur'; if (/liege|luik/.test(f)) return 'liege'; if (/luxemb/.test(f)) return 'luxembourg';
  if (/flandre|vlaanderen|anvers|antwerp|gand|gent|limbourg/.test(f)) return 'flandre';
  return null;
};
function interestsOf(v: string): string[] {
  const f = fold(v); const out = new Set<string>();
  const map: [RegExp, string][] = [[/depann|urgen/, 'depannage'], [/mainten|entretien/, 'maintenance'], [/toit|etanch/, 'toiture'], [/facade|terrass|balcon/, 'facade'], [/renov/, 'renovation'], [/plomb/, 'plomberie'], [/electr/, 'electricite'], [/egout/, 'egouttage'], [/facility/, 'facility']];
  for (const [re, k] of map) if (re.test(f)) out.add(k);
  return [...out].filter((k) => (PROSPECT_INTERESTS as readonly string[]).includes(k));
}

export interface ImportRowIn { [k: string]: string | undefined }
export interface ImportRowClean {
  line: number;
  name: string; email: string | null; phone: string | null; vat: string | null; address: string | null; postalCode: string | null; city: string | null;
  profile: { category: string | null; region: string | null; language: string | null; website: string | null; buildingsManaged: number | null; potential: string | null; origin: string | null; interests: string[]; notes: string | null; bce: string | null };
  person: { name: string; role: string | null; email: string | null; phone: string | null } | null;
  errors: string[];
}

const val = (r: ImportRowIn, k: string) => (r[k] ?? '').toString().trim();
const validEmail = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);

export function cleanRow(r: ImportRowIn, line: number, defaults: { category?: string | null; origin?: string | null; language?: string | null }): ImportRowClean {
  const errors: string[] = [];
  const name = val(r, 'name').replace(/\s+/g, ' ');
  if (!name) errors.push('Nom de société manquant');
  let email: string | null = val(r, 'email').toLowerCase() || null;
  if (email && !validEmail(email)) { errors.push(`E-mail invalide (${email})`); email = null; }
  let personEmail: string | null = val(r, 'personEmail').toLowerCase() || null;
  if (personEmail && !validEmail(personEmail)) { errors.push(`E-mail interlocuteur invalide (${personEmail})`); personEmail = null; }
  const postalCode = val(r, 'postalCode') || null;
  const vat = val(r, 'vat') || null;
  const bld = Number(val(r, 'buildingsManaged').replace(/[^\d]/g, ''));
  const personName = val(r, 'personName');
  return {
    line, name, email, phone: val(r, 'phone') || null, vat, address: val(r, 'address') || null, postalCode, city: val(r, 'city') || null,
    profile: {
      category: categoryOf(val(r, 'category')) ?? defaults.category ?? null,
      region: regionOf(val(r, 'region')) ?? regionFromPostalCode(postalCode),
      language: langOf(val(r, 'language')) ?? defaults.language ?? null,
      website: val(r, 'website') || null,
      buildingsManaged: Number.isFinite(bld) && bld > 0 ? bld : null,
      potential: potOf(val(r, 'potential')),
      origin: val(r, 'origin') || defaults.origin || 'Import',
      interests: interestsOf(val(r, 'interests')),
      notes: val(r, 'notes') || null,
      bce: vatDigits(vat) || null,
    },
    person: personName || personEmail ? { name: personName || personEmail!, role: val(r, 'personRole') || null, email: personEmail, phone: val(r, 'personPhone') || null } : null,
    errors,
  };
}

export interface AnalyzedRow extends ImportRowClean { existing: DupCandidate[]; sameAsLine: number | null }

/** Doublons avec la base et à l'intérieur du fichier (même TVA, e-mail, téléphone ou nom). */
export async function analyzeRows(rows: ImportRowClean[]): Promise<AnalyzedRow[]> {
  resetDuplicateIndex();
  const seen = new Map<string, number>();
  const out: AnalyzedRow[] = [];
  for (const r of rows) {
    const keys = [vatDigits(r.vat) && 'v:' + vatDigits(r.vat), emailKey(r.email) && 'e:' + emailKey(r.email), phoneDigits(r.phone) && 'p:' + phoneDigits(r.phone), r.name && 'n:' + companyKey(r.name)].filter(Boolean) as string[];
    const first = keys.map((k) => seen.get(k)).find((x) => x !== undefined) ?? null;
    if (first === null) for (const k of keys) seen.set(k, r.line);
    const existing = r.name ? await findDuplicates({ name: r.name, vat: r.vat, email: r.email, phone: r.phone }) : [];
    out.push({ ...r, existing, sameAsLine: first });
  }
  return out;
}

export type ImportDecision = { line: number; action: 'create' | 'skip' | 'merge'; targetId?: string };

/**
 * Crée les prospects retenus (lot `batch`, annulable) ; « merge » complète une fiche existante sans écraser ce qui y est
 * déjà (champs vides seulement), ajoute l'interlocuteur s'il est nouveau et crée le volet prospection au besoin.
 */
export async function importRows(rows: ImportRowClean[], decisions: ImportDecision[], opts: { batch: string; ownerId: string | null; legalBasis: string | null }) {
  const byLine = new Map(rows.map((r) => [r.line, r]));
  let created = 0, merged = 0, skipped = 0;
  const errors: { line: number; error: string }[] = [];
  for (const d of decisions) {
    const r = byLine.get(d.line);
    if (!r || d.action === 'skip' || r.errors.some((e) => e.startsWith('Nom'))) { skipped++; continue; }
    const profile = { ...r.profile, ownerId: opts.ownerId, legalBasis: opts.legalBasis, emailKind: guessEmailKind(r.email), importBatch: opts.batch };
    try {
      if (d.action === 'merge' && d.targetId) {
        const cur = await prisma.contact.findUnique({ where: { id: d.targetId }, select: { id: true, email: true, phone: true, vat: true, address: true, postalCode: true, city: true, crmProfile: { select: { id: true } }, contactPersons: { select: { email: true, name: true } } } });
        if (!cur) { errors.push({ line: d.line, error: 'Fiche à compléter introuvable' }); continue; }
        await prisma.contact.update({ where: { id: cur.id }, data: {
          ...(!cur.email && r.email ? { email: r.email } : {}), ...(!cur.phone && r.phone ? { phone: r.phone } : {}), ...(!cur.vat && r.vat ? { vat: r.vat } : {}),
          ...(!cur.address && r.address ? { address: r.address } : {}), ...(!cur.postalCode && r.postalCode ? { postalCode: r.postalCode } : {}), ...(!cur.city && r.city ? { city: r.city } : {}),
        } });
        if (!cur.crmProfile) await prisma.crmProfile.create({ data: { contactId: cur.id, ...profile, status: 'to_prospect' } });
        if (r.person && !cur.contactPersons.some((p) => (r.person!.email && emailKey(p.email) === r.person!.email) || normalizeName(p.name) === normalizeName(r.person!.name))) {
          await prisma.contactPerson.create({ data: { contactId: cur.id, name: r.person.name, role: r.person.role, email: r.person.email, phone: r.person.phone, position: cur.contactPersons.length } });
        }
        merged++;
      } else {
        await prisma.contact.create({ data: {
          name: r.name, normalizedName: normalizeName(r.name), type: 'prospect', kind: r.profile.category === 'particulier' ? 'individual' : 'company', source: 'import',
          email: r.email, phone: r.phone, vat: r.vat, address: r.address, postalCode: r.postalCode, city: r.city,
          crmProfile: { create: { ...profile, status: 'to_prospect' } },
          ...(r.person ? { contactPersons: { create: [{ name: r.person.name, role: r.person.role, email: r.person.email, phone: r.person.phone, position: 0 }] } } : {}),
        } });
        created++;
      }
    } catch (e) { errors.push({ line: d.line, error: (e as Error).message.slice(0, 200) }); }
  }
  resetDuplicateIndex();
  return { created, merged, skipped, errors };
}

/** Annule un import : supprime les prospects créés par ce lot qui n'ont encore ni échange, ni affaire, ni chantier. */
export async function undoImport(batch: string) {
  const contacts = await prisma.contact.findMany({
    where: { type: 'prospect', source: 'import', crmProfile: { importBatch: batch } },
    select: { id: true, _count: { select: { opportunities: true, worksites: true, crmActivities: true, documents: true } } },
  });
  const removable = contacts.filter((c) => !c._count.opportunities && !c._count.worksites && !c._count.crmActivities && !c._count.documents).map((c) => c.id);
  if (removable.length) await prisma.contact.deleteMany({ where: { id: { in: removable } } });
  resetDuplicateIndex();
  return { removed: removable.length, kept: contacts.length - removable.length };
}

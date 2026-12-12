import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveAudience, type AudienceContact } from './campaign-audience.js';

const prof = (language: string | null, extra: Partial<NonNullable<AudienceContact['profile']>> = {}) => ({ language, status: 'to_prospect', doNotContact: false, legalBasis: 'legitimate_interest', emailKind: null, consentAt: null, ...extra });
// jeu de l'audit : deux sociétés avec la même adresse normalisée, une sans adresse, une « Ne plus contacter », profils FR / NL
const contacts: AudienceContact[] = [
  { id: 'a', name: 'Syndic Iris Bruxelles', type: 'prospect', kind: 'company', email: 'info@syndic-iris.be', profile: prof('fr'), persons: [{ id: 'p1', name: 'Marc Leroy', role: 'Gestionnaire', email: 'marc.leroy@syndic-iris.be' }] },
  { id: 'b', name: 'Gestion Iris Sud', type: 'prospect', kind: 'company', email: ' INFO@Syndic-Iris.be', profile: prof('fr'), persons: [] },
  { id: 'c', name: 'Beheer Zuid Brussel', type: 'prospect', kind: 'company', email: 'info@beheerzuid.be', profile: prof('nl'), persons: [{ id: 'p2', name: 'Els Peeters', role: 'Beheerder', email: 'els@beheerzuid.be' }] },
  { id: 'd', name: 'Syndic Sans Mail', type: 'prospect', kind: 'company', email: null, profile: prof('fr'), persons: [] },
  { id: 'e', name: 'Syndic Opposé', type: 'prospect', kind: 'company', email: 'contact@syndic-oppose.be', profile: prof('fr', { doNotContact: true, status: 'do_not_contact' }), persons: [] },
  { id: 'f', name: 'Bureau Inconnu', type: 'prospect', kind: 'company', email: 'info@bureau-x.be', profile: prof(null), persons: [] },
  { id: 'g', name: 'Mauvaise Adresse', type: 'prospect', kind: 'company', email: 'info@@x', profile: prof('fr'), persons: [] },
];

test('compteurs et motifs du scénario d’audit', () => {
  const r = resolveAudience(contacts, { optedOut: new Set(), rejected: new Set() });
  assert.deepEqual(r.recipients.map((x) => x.email).sort(), ['info@beheerzuid.be', 'info@bureau-x.be', 'info@syndic-iris.be']);
  assert.equal(r.counts.eligible, 3);
  assert.deepEqual(r.counts.byLanguage, { fr: 2, nl: 1 });
  const by = Object.fromEntries(r.excluded.map((e) => [e.email ?? e.contactName, e.code]));
  assert.equal(by['marc.leroy@syndic-iris.be'], 'not_eligible'); // nominative : consentement requis
  assert.equal(by['info@syndic-iris.be'], 'duplicate'); // la 2e société partage l'adresse
  assert.equal(by['Syndic Sans Mail'], 'no_email');
  assert.equal(by['contact@syndic-oppose.be'], 'do_not_contact');
  assert.equal(by['info@@x'], 'invalid_email');
  // la fiche gardée connaît ses deux sources
  assert.equal(r.recipients.find((x) => x.email === 'info@syndic-iris.be')!.sources.length, 2);
  assert.ok(r.ambiguities.some((a) => a.code === 'shared_address'));
  assert.ok(r.ambiguities.some((a) => a.code === 'language_unknown' && a.contactName === 'Bureau Inconnu'));
});

test('opposition et rejets, consentement d’un interlocuteur', () => {
  const withConsent = contacts.map((c) => c.id === 'c' ? { ...c, profile: prof('nl', { legalBasis: 'consent', consentAt: '2026-12-01' }) } : c);
  const r = resolveAudience(withConsent, { optedOut: new Set(['info@bureau-x.be']), rejected: new Set(['info@beheerzuid.be']) });
  const codes = Object.fromEntries(r.excluded.map((e) => [e.email, e.code]));
  assert.equal(codes['info@bureau-x.be'], 'opted_out');
  assert.equal(codes['info@beheerzuid.be'], 'rejected');
  assert.ok(r.recipients.some((x) => x.email === 'els@beheerzuid.be' && x.language === 'nl' && x.firstName === 'Els'));
});

test('changement de statut recalculé : « ne plus contacter » retire la société', () => {
  const after = contacts.map((c) => c.id === 'c' ? { ...c, profile: prof('nl', { doNotContact: true }) } : c);
  const r = resolveAudience(after, { optedOut: new Set(), rejected: new Set() });
  assert.ok(!r.recipients.some((x) => x.contactId === 'c'));
  assert.equal(r.counts.byLanguage.nl, undefined);
});

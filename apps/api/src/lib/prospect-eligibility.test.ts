import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mailingEligibility, guessEmailKind } from './prospect-eligibility.js';

test('type d’adresse', () => {
  assert.equal(guessEmailKind('info@syndic.be'), 'generic');
  assert.equal(guessEmailKind('Contact@x.be'), 'generic');
  assert.equal(guessEmailKind('jean.dupont@x.be'), 'nominative');
  assert.equal(guessEmailKind('jdupont@x.be'), 'nominative');
  assert.equal(guessEmailKind('xk2@x.be'), null);
});

test('règles d’envoi', () => {
  assert.equal(mailingEligibility({ email: 'info@syndic.be', kind: 'company' }).ok, true);
  assert.equal(mailingEligibility({ email: 'jean.dupont@syndic.be', kind: 'company' }).ok, false);
  assert.equal(mailingEligibility({ email: 'jean.dupont@syndic.be', profile: { legalBasis: 'consent', consentAt: '2026-12-01' } }).ok, true);
  assert.equal(mailingEligibility({ email: 'jean.dupont@syndic.be', profile: { legalBasis: 'consent' } }).ok, false);
  assert.equal(mailingEligibility({ email: 'info@syndic.be', optedOut: true }).ok, false);
  assert.equal(mailingEligibility({ email: 'info@syndic.be', profile: { doNotContact: true } }).ok, false);
  assert.equal(mailingEligibility({ email: 'info@x.be', kind: 'individual' }).ok, false);
  assert.equal(mailingEligibility({ email: 'pierre@gmail.com', contactType: 'client' }).ok, true);
  assert.equal(mailingEligibility({ email: 'info@x.be', profile: { legalBasis: 'none' } }).ok, false);
  assert.equal(mailingEligibility({ email: '' }).ok, false);
});

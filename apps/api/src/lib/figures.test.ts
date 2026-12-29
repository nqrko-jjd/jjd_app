import { test } from 'node:test';
import assert from 'node:assert/strict';
import { revenueHt, expenseHt, documentDueTtc, marketQuotes, isFinishedWorksite, brusselsMonthStart } from './figures.js';

test('CA : vente +, note de crédit de vente −, achat et TVA hors CA', () => {
  assert.equal(revenueHt({ direction: 'sale', ht: 100, categoryRaw: null }), 100);
  assert.equal(revenueHt({ direction: 'credit_note', ht: 40, categoryRaw: 'Note de crédit vente' }), -40);
  assert.equal(revenueHt({ direction: 'purchase', ht: 50, categoryRaw: 'Matériel' }), null);
  assert.equal(revenueHt({ direction: 'sale', ht: 100, categoryRaw: 'TVA' }), null);
});

test('Dépenses : note de crédit fournisseur négative, crédit auto et bordereau relié exclus', () => {
  assert.equal(expenseHt({ direction: 'purchase', ht: 50, categoryRaw: 'Matériel' }), 50);
  assert.equal(expenseHt({ direction: 'credit_note', ht: 20, categoryRaw: 'Note de crédit' }), -20);
  assert.equal(expenseHt({ direction: 'purchase', ht: 900, categoryRaw: 'Crédit auto' }), null);
  assert.equal(expenseHt({ direction: 'delivery_slip', ht: 30, categoryRaw: 'Matériel', linkedInvoiceId: 'x' }), null);
  assert.equal(expenseHt({ direction: 'credit_note', ht: 20, categoryRaw: 'Note de crédit vente' }), null);
});

test('Reste dû : notes de crédit déduites, facture créditée à zéro', () => {
  assert.equal(documentDueTtc({ totalTtc: 1000, paidAmount: 200 }, 300), 500);
  assert.equal(documentDueTtc({ status: 'credited', totalTtc: 1000, paidAmount: 0 }), 0);
  assert.equal(documentDueTtc({ totalTtc: 100, paidAmount: 100 }, 50), 0);
});

test('Marché : le devis « facture de solde » ne s’ajoute pas au devis principal', () => {
  const q = [
    { worksiteId: 'a', title: 'Rénovation', totalHt: 100 },
    { worksiteId: 'a', title: 'MSG - Facture de solde', totalHt: 20 },
    { worksiteId: 'b', title: 'Facture de solde', totalHt: 30 },
  ];
  assert.deepEqual(marketQuotes(q).map((x) => x.totalHt), [100, 30]);
});

test('Chantier terminé : statut ou facture de solde payée', () => {
  assert.equal(isFinishedWorksite('closed'), true);
  assert.equal(isFinishedWorksite('in_progress', [{ status: 'paid', title: 'Facture de solde' }]), true);
  assert.equal(isFinishedWorksite('in_progress', [{ status: 'sent', title: 'Facture de solde' }]), false);
});

test('Début du mois en heure de Bruxelles', () => {
  assert.equal(brusselsMonthStart(0, new Date('2026-12-29T12:00:00Z')).toISOString(), '2026-11-30T23:00:00.000Z');
  assert.equal(brusselsMonthStart(0, new Date('2026-07-15T12:00:00Z')).toISOString(), '2026-06-30T22:00:00.000Z');
  assert.equal(brusselsMonthStart(-1, new Date('2026-01-10T12:00:00Z')).toISOString(), '2025-11-30T23:00:00.000Z');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLukoilInvoice, checkLukoil, type LukoilTx } from '../src/lib/lukoil.js';

// facture fictive au format Lukoil (valeurs inventées)
const TEXT = [
  'JJD CONSULT', 'No.Facture : 100001 Date Facture : 30/11/26 Page: 1',
  'Carte soci\u00e9t\u00e9 : 700000000000000001',
  '3.11.26 7:51 DIESEL BRUXELLES(253) 100,00 45,00 0001510023 2,2220 100,00',
  '3.11.26 8:00 EUROSUPER95 ST.-PIETERS LEE 50,00 29,00 0001510024 1,7240 50,00',
  'Sub. totaux : 74,00 150,00',
  'Carte soci\u00e9t\u00e9 : 700000000000000002',
  '12.11.26 17:43 AD BLUE OVERIJSE (JEZUS 21,00 16,29 0001510013 1,2890 21,00',
  '30.11.26 19:10 DIESEL BRUXELLES(56) 100,00 45,00 0001520157 2,2220 100,00',
  'Sub. totaux : 106,29 121,00',
  'DEJA PAYE', 'Montant TVA base % TVA Montant-TVA TOTAL FACTURE', '   ', 'EUR 271,00',
].join('\n');

test('parseLukoilInvoice : lit les pleins par carte, la date et le total', () => {
  const inv = parseLukoilInvoice(TEXT);
  assert.equal(inv.number, '100001');
  assert.equal(inv.date, '2026-11-30');
  assert.equal(inv.total, 271);
  assert.equal(inv.lines.length, 4);
  assert.equal(inv.sum, 271);
  assert.deepEqual(inv.lines.map((l) => [l.card.slice(-1), l.article, l.date, l.amount]), [
    ['1', 'DIESEL', '2026-11-03', 100], ['1', 'EUROSUPER95', '2026-11-03', 50], ['2', 'AD BLUE', '2026-11-12', 21], ['2', 'DIESEL', '2026-11-30', 100],
  ]);
  assert.equal(inv.lines[0]!.station, 'BRUXELLES(253)');
});

test('checkLukoil : rapproche montant + jour, signale ce qui manque de chaque côté', () => {
  const inv = parseLukoilInvoice(TEXT);
  const tx = (id: string, date: string, amount: number): LukoilTx => ({ id, date, amount, label: 'LUKOIL 253 BRUXELLES BE' });
  const r = checkLukoil(inv, [
    tx('a', '2026-11-03', 100), // = ligne 1
    tx('b', '2026-11-04', 50), // = ligne 2 (1 jour d'écart)
    tx('c', '2026-11-03', 100), // second plein de 100 € sans ligne : le jour 03 est pris par 'a', le 30 par la ligne 4 → à réclamer
    tx('d', '2026-11-20', 61.5), // pas de ligne → à réclamer
    tx('e', '2026-11-30', 100), // = ligne 4
    tx('f', '2026-12-02', 40), // après la période → bord de période
  ]);
  assert.deepEqual(r.matched.map((m) => [m.line.amount, m.tx.id]), [[100, 'a'], [50, 'b'], [100, 'e']]);
  assert.deepEqual(r.toClaim.map((t) => t.id), ['c', 'd']);
  assert.deepEqual(r.edge.map((t) => t.id), ['f']);
  assert.deepEqual(r.invoiceOnly.map((l) => [l.article, l.amount]), [['AD BLUE', 21]]);
});

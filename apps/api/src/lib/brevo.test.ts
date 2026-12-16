import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unsubscribeToken, readUnsubscribeToken } from './brevo.js';

test('désinscription : le jeton redonne l’adresse, et un jeton modifié est refusé', () => {
  const t = unsubscribeToken('Info@Syndic-Iris.be', 'camp1');
  assert.deepEqual(readUnsubscribeToken(t), { email: 'info@syndic-iris.be', campaignId: 'camp1' });
  const [payload] = t.split('.');
  const other = Buffer.from(JSON.stringify({ e: 'autre@x.be', c: 'camp1' })).toString('base64url');
  assert.equal(readUnsubscribeToken(`${other}.${t.split('.')[1]}`), null);
  assert.equal(readUnsubscribeToken(`${payload}.xxx`), null);
  assert.equal(readUnsubscribeToken('n-importe-quoi'), null);
});

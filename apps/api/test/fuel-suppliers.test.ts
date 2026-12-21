import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isTeslaCharging } from '../src/lib/fuel-suppliers.js';

test('isTeslaCharging : recharge Tesla oui, abonnement à 9,99 € non, autre fournisseur non', () => {
  assert.equal(isTeslaCharging({ supplierName: 'Tesla Belgium BV', ttc: 10.35 }), true);
  assert.equal(isTeslaCharging({ supplierName: 'TESLA Inc.', ttc: 24.8 }), true);
  assert.equal(isTeslaCharging({ supplierName: 'Tesla Belgium BV', ttc: 9.99 }), false);
  assert.equal(isTeslaCharging({ supplierName: 'Tesla Belgium BV', ttc: -9.99 }), false);
  assert.equal(isTeslaCharging({ supplierName: 'Sani Mat', ttc: 10.35 }), false);
  assert.equal(isTeslaCharging({ supplierName: null, ttc: 10.35 }), false);
  assert.equal(isTeslaCharging({ supplierName: 'Teslaoutillage SPRL', ttc: 50 }), false);
});

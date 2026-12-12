import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contactTypeFilter } from './contact-type-filter.js';

test('« Prospects » ne reprend pas les fiches client+fournisseur', () => {
  assert.deepEqual(contactTypeFilter('prospect'), [{ type: 'prospect' }]);
  assert.deepEqual(contactTypeFilter('client').map((x) => x.type), ['client', 'both']);
  assert.deepEqual(contactTypeFilter('client', true).map((x) => x.type), ['client', 'both', 'prospect']);
  assert.deepEqual(contactTypeFilter('supplier').map((x) => x.type), ['supplier', 'both']);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSearchAmount } from '../src/lib/amount-search.js';

test('parseSearchAmount : formats de montant reconnus, texte ordinaire ignoré', () => {
  assert.equal(parseSearchAmount('441,83')?.value, 441.83);
  assert.equal(parseSearchAmount('441.83')?.value, 441.83);
  assert.equal(parseSearchAmount('€ 441,83')?.value, 441.83);
  assert.equal(parseSearchAmount('1.234,56')?.value, 1234.56);
  assert.equal(parseSearchAmount('1.234')?.value, 1234);
  assert.deepEqual(parseSearchAmount('441,83')?.range, { gte: 441.825, lt: 441.835 });
  assert.deepEqual(parseSearchAmount('441,8')?.range, { gte: 441.8, lt: 441.9 });
  assert.deepEqual(parseSearchAmount('441')?.range, { gte: 441, lt: 442 });
  for (const t of ['sani mat', 'F2026-12', '441,', '12,345', '', null, '1,2,3', 'abc441']) assert.equal(parseSearchAmount(t as string), null, String(t));
});

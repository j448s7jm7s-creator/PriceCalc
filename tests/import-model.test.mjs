import {test} from 'node:test';
import assert from 'node:assert/strict';
import {articleKey, eurosToCents, planImport, priceSnapshot} from '../import-model.js';
import {deduplicate} from '../import-adapters.js';

test('stores prices as integer cents and preserves zero and leading-zero codes', () => {
  assert.equal(eurosToCents('0'), 0);
  assert.equal(eurosToCents('1 234,565'), 123457);
  assert.throws(() => eurosToCents('5 BGN'));
  assert.throws(() => eurosToCents('9007199254740991'));
  assert.notEqual(articleKey({code: '00012'}), articleKey({code: '12'}));
  assert.deepEqual(priceSnapshot({listNetPriceCents: 0, individualNetPriceCents: null}), {listNetPriceCents: 0});
});

test('accepts identical duplicates once and diagnoses conflicting duplicates', () => {
  const first = {source: 'row 1', data: {code: '00012', name: 'Проба'}};
  const identical = {...first, source: 'row 2'};
  const conflicting = {source: 'row 3', data: {...first.data, name: 'Друго име'}};
  assert.deepEqual(deduplicate([first, identical]), {duplicates: 1, issues: [], rows: [first]});
  const result = deduplicate([first, identical, conflicting]);
  assert.equal(result.duplicates, 2);
  assert.equal(result.issues.length, 3);
  assert.equal(result.rows.length, 0);
});

test('treats repeating GStroy codes as separate variants through the supplier ID', () => {
  const sourceId = 'gstroy-blum-v20';
  const rows = ['01', '02'].map(id => ({
    source: 'row ' + id, data: {externalId: id, code: 'DEMO', name: 'Вариант ' + id, individualNetPriceCents: 200},
  }));
  const initial = planImport(rows, [], sourceId);
  assert.equal(initial.created, 2);
  const existing = initial.changes.map(({fields}, index) => ({...fields, id: String(index), revision: 'original'}));
  const identical = planImport(rows, existing, sourceId);
  assert.equal(identical.unchanged, 2);
  assert.equal(identical.changes.length, 0);
  rows[0].data.individualNetPriceCents = 250;
  const changed = planImport(rows, existing, sourceId);
  assert.equal(changed.updated, 1);
  assert.equal(changed.changes[0].previous.individualNetPriceCents, 200);
  assert.equal(changed.changes[0].fields.individualNetPriceCents, 250);
  existing[0].revision = 'other-tab';
  assert.notEqual(planImport(rows, existing, sourceId).fingerprint, changed.fingerprint);
});

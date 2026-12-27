import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const registry = 'docs/migracao-legado/m10/paridade-app-campo.csv';

test('M10-08 08a: registro tem 46 fluxos, 48 telas, 2 IO e 96 chaves compostas únicas', () => {
  const lines = readFileSync(registry, 'utf8').trimEnd().split(/\r?\n/);
  assert.equal(lines.shift(), 'kind;item_id;owner_block;channel;legacy_surface;erp_surface;evidence_test_file;evidence_test_name;print_model;status');
  const rows = lines.map((line) => line.split(';'));
  assert.ok(rows.every((row) => row.length === 10), 'cada linha deve ter dez colunas');
  const expected = [
    ...Array.from({ length: 46 }, (_, i) => `FLOW:app-campo-${String(i + 1).padStart(3, '0')}`),
    ...Array.from({ length: 48 }, (_, i) => `SCREEN:app-campo-${String(i + 1).padStart(3, '0')}`),
    'IO:E-200', 'IO:E-201',
  ];
  const keys = rows.map(([kind, id]) => `${kind}:${id}`);
  const seen = new Set<string>();
  const duplicates = keys.filter((key) => seen.has(key) || !seen.add(key));
  const missing = expected.filter((key) => !seen.has(key));
  const unexpected = keys.filter((key) => !expected.includes(key));
  assert.deepEqual({ missing, duplicates, unexpected }, { missing: [], duplicates: [], unexpected: [] });
  assert.equal(rows.length, 96);
  assert.deepEqual(['FLOW', 'SCREEN', 'IO'].map((kind) => rows.filter((row) => row[0] === kind).length), [46, 48, 2]);
});

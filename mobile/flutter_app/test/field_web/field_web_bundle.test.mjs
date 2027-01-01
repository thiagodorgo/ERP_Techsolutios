import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

test('T-20 pacote de campo tem casca local e não contém mapas de código', async () => {
  const root = resolve('build/web');
  const files = await readdir(root, { recursive: true });
  assert.equal(files.some((name) => /\.map$/i.test(name)), false);
  for (const name of ['index.html', 'manifest.json', 'flutter_bootstrap.js',
    'main.dart.js', 'sw.js', 'canvaskit/canvaskit.js', 'canvaskit/canvaskit.wasm']) {
    assert.ok((await readFile(join(root, name))).length > 0, name);
  }
  const index = await readFile(join(root, 'index.html'), 'utf8');
  assert.ok(index.includes('Operação de campo'));
  assert.ok(!index.includes('Área da autoridade'));
  const bootstrap = await readFile(join(root, 'flutter_bootstrap.js'), 'utf8');
  assert.ok(bootstrap.includes('autocomplete'));
  assert.ok(bootstrap.includes('"sw.js"'));
  const worker = await readFile(join(root, 'sw.js'), 'utf8');
  assert.ok(worker.includes('campo-web-'));
  assert.ok(worker.includes('request.method !== "GET"'));
  assert.ok(worker.includes('if (/\\/(portal|api)\\//.test(url.pathname)) return;'));
});

test('T-21 compilador web não alcança Drift, FFI, banco ou entrada Android', async () => {
  const root = '.dart_tool/flutter_build';
  let checked = 0;
  for (const name of await readdir(root, { recursive: true })) {
    if (!/[/\\]app\.dill\.deps$/.test(name)) continue;
    const deps = decodeURI(await readFile(join(root, name), 'utf8'));
    if (!/(?:lib\/|package:erp_techsolutions_mobile\/)main_field_web\.dart/m.test(deps)) continue;
    checked++;
    assert.doesNotMatch(deps, /(?:^|[/.:_-])(?:drift|sqlite3|sqflite)(?=[/.:_-]|$)/im);
    assert.doesNotMatch(deps, /package:erp_techsolutions_mobile\/(?:app\/|main\.dart)/);
    assert.doesNotMatch(deps, /dart:(?:ffi|io)(?:\s|$)/m);
  }
  assert.ok(checked > 0, 'Entradas do compilador de main_field_web.dart ausentes');
});

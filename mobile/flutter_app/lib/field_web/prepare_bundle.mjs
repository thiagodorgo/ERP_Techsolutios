import { readFile, writeFile } from 'node:fs/promises';

// Pós-montagem exclusivo da entrada de campo. Não altera a página da autoridade.
const root = new URL('../../build/web/', import.meta.url);
for (const name of ['index.html', 'flutter_bootstrap.js', 'sw.js']) {
  const path = new URL(name, root);
  const source = await readFile(path, 'utf8');
  await writeFile(path, source.replaceAll('Área da autoridade', 'Operação de campo')
    .replaceAll('área da autoridade', 'operação de campo')
    .replaceAll('fp9-autoridade-', 'campo-web-'));
}
const path = new URL('manifest.json', root);
const manifest = JSON.parse(await readFile(path, 'utf8'));
manifest.name = 'Operação de campo';
manifest.short_name = 'Campo';
await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`);

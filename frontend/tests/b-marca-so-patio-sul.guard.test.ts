import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// B-MARCA-SO-PATIO-SUL (F2, web) — D-DONO-1612-SO-PATIO-SUL-NO-SHELL: o que a pessoa vê na web diz só "Pátio Sul".
//   T-06  o nome antigo ("TechSolutions", "Tech Solutions") só existe numa LISTA FECHADA, com contagem exata, no código sem
//         comentários: as chaves internas do navegador (renomear derrubaria as sessões).
//         Entrada nova acusa; entrada da lista que sumir também acusa.
//   T-07  o nome antigo não existe nos portais, na página da web nem no nome de arquivo de imagem do app (dono, 2027-01-01:
//         "Não tem nada de Techsolution aqui. É Pátio Sul.").
const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, "../src");

// Caminho relativo a `frontend/src` -> quantas vezes o nome antigo aparece no código (sem comentários).
const LISTA_FECHADA: Readonly<Record<string, number>> = {
  "modules/auth/auth.storage.ts": 4, // chaves internas `erp-techsolutions.*`
  "providers/TenantProvider.tsx": 1, // chave interna `erp-techsolutions.active-context`
};

function files(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) files(full, acc);
    else if (/\.(ts|tsx|css|json|html)$/.test(entry)) acc.push(full);
  }
  return acc;
}

/** O código sem comentários de bloco, de linha e de JSX. */
function semComentarios(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => line.replace(/(^|\s)\/\/.*$/, "$1"))
    .join("\n");
}

test("B-MARCA-SO-PATIO-SUL T-06: a marca antiga só existe na lista fechada", () => {
  const achados: Record<string, number> = {};
  for (const file of files(SRC)) {
    const matches = semComentarios(readFileSync(file, "utf8")).match(/tech ?solutions?/gi);
    if (matches) achados[relative(SRC, file).replace(/\\/g, "/")] = matches.length;
  }
  assert.deepEqual(achados, LISTA_FECHADA);
});

test("B-MARCA-SO-PATIO-SUL T-07: a marca antiga não existe nos portais, na página da web nem nas imagens do app", () => {
  const ROOT = resolve(HERE, "../..");
  const textos = [
    resolve(HERE, "../index.html"),
    ...["owner-portal", "authority-portal"].flatMap((portal) => [
      join(ROOT, "portals", portal, "index.html"),
      join(ROOT, "portals", portal, "public/manifest.webmanifest"),
      join(ROOT, "portals", portal, "public/sw.js"),
      ...files(join(ROOT, "portals", portal, "src")),
    ]),
  ];
  for (const file of textos) assert.doesNotMatch(semComentarios(readFileSync(file, "utf8")), /tech ?solutions?/i, relative(ROOT, file));
  const imagens = readdirSync(join(ROOT, "mobile/flutter_app/assets"), { recursive: true }).map(String);
  assert.deepEqual(imagens.filter((name) => /tech ?solutions?|logo-tema/i.test(name)), []);
});

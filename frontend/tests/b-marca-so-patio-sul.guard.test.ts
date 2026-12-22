import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// B-MARCA-SO-PATIO-SUL (F2, web) — D-DONO-1612-SO-PATIO-SUL-NO-SHELL: o que a pessoa vê na web diz só "Pátio Sul".
//   T-06  o nome antigo ("TechSolutions", "Tech Solutions") só existe numa LISTA FECHADA, com contagem exata, no código sem
//         comentários: chaves internas do navegador (renomear derrubaria as sessões), o e-mail de exemplo do modo
//         demonstração e as 6 ocorrências da Minha Assinatura (falam de quem cobra a assinatura, que é outra empresa).
//         Entrada nova acusa; entrada da lista que sumir também acusa.
const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, "../src");

// Caminho relativo a `frontend/src` -> quantas vezes o nome antigo aparece no código (sem comentários).
const LISTA_FECHADA: Readonly<Record<string, number>> = {
  "mocks/auth/context.ts": 1, // e-mail de exemplo do modo demonstração
  "modules/auth/auth.storage.ts": 4, // chaves internas `erp-techsolutions.*`
  "providers/TenantProvider.tsx": 1, // chave interna `erp-techsolutions.active-context`
  "pages/LoginPage.tsx": 1, // e-mail de exemplo do modo demonstração
  "modules/settings/subscription/components/MySubscriptionViewA.tsx": 1, // Minha Assinatura: quem cobra
  "modules/settings/subscription/components/MySubscriptionViewC.tsx": 2, // Minha Assinatura: quem cobra
  "modules/settings/subscription/components/my-subscription.shared.tsx": 3, // Minha Assinatura: quem cobra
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

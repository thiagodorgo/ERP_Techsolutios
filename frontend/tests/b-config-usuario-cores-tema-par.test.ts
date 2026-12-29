import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// B-CONFIGURACOES-USUARIO (F8, item 4) — "No tema escuro e no alto contraste, confira por teste que texto e fundo da
// mesma peça usam tokens que mudam juntos; par fixo com variável é defeito."
//
// A família que o F9 troca é `--tela-*` (tokens.css, o bloco `:root` com o comentário "os esquemas escuros (F9) trocam
// tudo por aqui"); `--impresso-*` é papel ("não troca em esquema nenhum") e `--surface-*` / `--color-*` / `--ps-*` / `--text-*`
// são famílias fixas. Numa regra da folha geral, se o `color` (texto) e o `background` (fundo) da MESMA peça leem famílias
// diferentes — um `--tela-*` e um fixo — o par vira defeito no escuro/alto contraste: um troca, o outro não.
//
// O que o teste garante: a lista congelada (`tests/fixtures/padrao-telas-tema-pares.json`) só ENCOLHE. Par novo cai aqui
// na hora; os 52 atuais são a dívida medida e ficam para a decisão de token do F9/Claude, listados no relatório.

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, "../src");
const FIXTURE = resolve(HERE, "../../tests/fixtures/padrao-telas-tema-pares.json");
const FOLHAS = ["styles/app.css", "styles/global.css"] as const;

const read = (file: string) => readFileSync(resolve(SRC, file), "utf8");
const withoutComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

/** A família do `--tela-*` é a que os esquemas escuros (F9) sobrepõem; tudo o mais é fixo (impresso/surface/color/ps/text). */
const isVariavel = (token: string) => token.startsWith("--tela-");

type Regra = { readonly seletor: string; readonly corpo: string };

function regrasDe(css: string): Regra[] {
  return [...withoutComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({ seletor: match[1].trim(), corpo: match[2] }));
}

/** Pares texto+fundo de uma regra com famílias diferentes. Identidade: seletor + tokens, canônica e sem duplicata. */
function paresMistos(folhas: readonly string[]): string[] {
  const pares = new Set<string>();
  for (const folha of folhas) {
    for (const regra of regrasDe(read(folha))) {
      const cor = /(?:^|[;{\s])color\s*:\s*var\((--[a-z0-9-]+)/.exec(regra.corpo);
      const fundo = /(?:^|[;{\s])background(?:-color)?\s*:\s*var\((--[a-z0-9-]+)/.exec(regra.corpo);
      if (!cor || !fundo) continue;
      if (isVariavel(cor[1]) === isVariavel(fundo[1])) continue;
      pares.add(`${regra.seletor} :: ${cor[1]} :: ${fundo[1]}`);
    }
  }
  return [...pares].sort();
}

test("F8 item 4: detector flagra par texto/fundo com famílias diferentes (controle positivo e negativo)", () => {
  // Negativo: famílias iguais não acusam.
  assert.deepEqual(
    paresMistosDe(`.ok { color: var(--tela-texto); background: var(--tela-neutro-fundo); }` +
      `.fixo { color: var(--surface-panel); background: var(--color-status-info); }`),
    [],
  );
  // Positivo: um --tela-* com um fixo é defeito, nos dois sentidos.
  assert.deepEqual(
    paresMistosDe(`.ruim-a { color: var(--tela-texto); background: var(--surface-panel); }`),
    [".ruim-a :: --tela-texto :: --surface-panel"],
  );
  assert.deepEqual(
    paresMistosDe(`.ruim-b { color: var(--color-status-danger); background: var(--tela-critico-fundo); }`),
    [".ruim-b :: --color-status-danger :: --tela-critico-fundo"],
  );
  // A função real varre as folhas do produto (não o texto passado aqui).
  assert.ok(paresMistos(FOLHAS).length > 0, "a folha geral precisa ter par misto para o controle ser real");
});

function paresMistosDe(css: string): string[] {
  const pares = new Set<string>();
  for (const regra of regrasDe(css)) {
    const cor = /(?:^|[;{\s])color\s*:\s*var\((--[a-z0-9-]+)/.exec(regra.corpo);
    const fundo = /(?:^|[;{\s])background(?:-color)?\s*:\s*var\((--[a-z0-9-]+)/.exec(regra.corpo);
    if (!cor || !fundo) continue;
    if (isVariavel(cor[1]) === isVariavel(fundo[1])) continue;
    pares.add(`${regra.seletor} :: ${cor[1]} :: ${fundo[1]}`);
  }
  return [...pares].sort();
}

test("F8 item 4: par misto congelado só encolhe; par novo na folha geral reprova", () => {
  const congelado = JSON.parse(readFileSync(FIXTURE, "utf8")) as { geradoPor: string; pares: string[] };
  assert.equal(congelado.geradoPor, "padrao-telas-tema-par", "o congelado de pares tem origem própria");
  assert.ok(congelado.pares.length > 0, "congelado vazio: a trava ficaria verde por vacuidade");

  const congeladoSet = new Set(congelado.pares);
  const atuais = paresMistos(FOLHAS);
  const novos = atuais.filter((par) => !congeladoSet.has(par));
  assert.deepEqual(novos, [], `par fixo+variavel novo na folha geral: ${novos.join(" | ")}`);

  // O congelado reflete a árvore de hoje: nenhum par congelado que já não existe na folha.
  const sumidos = congelado.pares.filter((par) => !atuais.includes(par));
  assert.deepEqual(sumidos, [], `par congelado resolvido fora do congelado (regenera a lista): ${sumidos.join(" | ")}`);
});
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// B-PADRAO-ONDAS-WEB (fatia 2B) — guardas de arquivo para o critério CA-E "só cores".
//   As três telas da fatia não usam em hipótese alguma os 12 nomes de token que NÃO existem no tokens.css
//   (os "cadastros com desvio"): cada cor solta ou token inexistente tem de ser substituída por um token
//   definido no design system. O alvo é zero hexadecimal/rgb/hsl e zero nome proibido no arquivo da página.
//
//   Nomes proibidos (12):  --ps-erro · --ps-erro-fundo · --success-bg · --success-text · --info-bg ·
//                          --info-text · --warning-bg · --warning-text · --danger-bg · --danger-text ·
//                          --surface-muted · --color-primary
//   Substitutos (9, todos definidos no :root do tokens.css):
//                          --ps-erro → --ps-perigo · --ps-erro-fundo → --ps-perigo-fundo
//                          --success-bg → --ps-ok-fundo · --success-text → --ps-ok
//                          --info-bg → --surface-panel-muted · --info-text → --color-status-info
//                          --warning-bg → --ps-aviso-fundo · --warning-text → --ps-aviso
//                          --danger-bg → --ps-perigo-fundo · --danger-text → --ps-perigo
//                          --surface-muted → --surface-panel-muted · --color-primary → --color-core-primary

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, "../src");
const read = (relative: string) => readFileSync(resolve(SRC, relative), "utf8");
const withoutComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const PAGINAS = [
  "modules/registry/authority-credentials/pages/AuthorityCredentialsPage.tsx",
  "modules/registry/parties/pages/PessoasPage.tsx",
  "modules/registry/parties/pages/DuplicadasPage.tsx",
];

const PROIBIDOS = [
  "--ps-erro",
  "--ps-erro-fundo",
  "--success-bg",
  "--success-text",
  "--info-bg",
  "--info-text",
  "--warning-bg",
  "--warning-text",
  "--danger-bg",
  "--danger-text",
  "--surface-muted",
  "--color-primary",
];

const SUBSTITUTOS = [
  "--ps-perigo",
  "--ps-perigo-fundo",
  "--ps-ok",
  "--ps-ok-fundo",
  "--ps-aviso",
  "--ps-aviso-fundo",
  "--surface-panel-muted",
  "--color-status-info",
  "--color-core-primary",
];

test("T-H nenhum dos 12 nomes proibidos nas três telas da fatia 2B", () => {
  for (const file of PAGINAS) {
    const fonte = read(file);
    for (const nome of PROIBIDOS) {
      assert.doesNotMatch(fonte, new RegExp(nome.replace(/--/g, "--")), `${file}: usa o token inexistente ${nome}`);
    }
  }
});

test("T-H os 9 substitutos existem no :root do tokens.css", () => {
  const css = read("styles/tokens/tokens.css");
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");
  // O tokens.css declara os tokens em três blocos `:root { … }` seguidos; juntar os três (aos blocos
  // `:root[data-tema=…]` a presença não se aplica — são override de tema, não definição do neutro).
  const root = [...bare.matchAll(/:root\s*\{([^}]*)\}/g)].map((match) => match[1]).join("\n");
  for (const token of SUBSTITUTOS) {
    assert.match(root, new RegExp(`${token}\\s*:`), `${token} não está definido no :root do tokens.css`);
  }
});

test("T-H zero cor solta (hex/rgb/hsl) nas três telas da fatia 2B", () => {
  const COLOR_LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/gi;
  for (const file of PAGINAS) {
    const hits = withoutComments(read(file)).match(COLOR_LITERAL) ?? [];
    assert.deepEqual(hits, [], `${file}: cor escrita solta`);
  }
});
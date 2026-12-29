import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// B-CONFIGURACOES-USUARIO (F8) — a tela passou a escrever `var(--token)` no lugar do número. O teste que confere a COR mede o
// valor que a pessoa vê: esta função troca cada token pelo valor dele no `:root` do `tokens.css` (a cor de fábrica).

const TOKENS_CSS = resolve(dirname(fileURLToPath(import.meta.url)), "../../src/styles/tokens/tokens.css");

function rootTokens(): ReadonlyMap<string, string> {
  const css = readFileSync(TOKENS_CSS, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const tokens = new Map<string, string>();
  for (const block of css.matchAll(/(?:^|(?<=\}))\s*:root\s*\{([^}]*)\}/g)) {
    for (const entry of block[1].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) tokens.set(entry[1], entry[2].trim());
  }
  return tokens;
}

const TOKENS = rootTokens();

/** `source` com os tokens de cor trocados pelo valor de fábrica; token que não existe reprova. */
export function withTokenColors(source: string): string {
  return source.replace(/var\((--(?:tela|surface-panel|text-strong|color-status|color-chart)[a-z0-9-]*)\)/g, (_, token: string) => {
    const value = TOKENS.get(token);
    if (!value) throw new Error(`token ausente do tokens.css: ${token}`);
    return value;
  });
}

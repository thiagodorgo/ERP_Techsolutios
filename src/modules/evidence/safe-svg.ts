/**
 * B-LEG-M12-11b (emenda E-M12-11b-A2-A3, item 3' — decisão do dono de 03/12: "bota SVG também") — guarda de SVG
 * SEM dependência nova. O SVG NÃO é rasterizado: é guardado como veio e só é exibido por `<img>` (o navegador não
 * executa script de SVG carregado como imagem). Esta guarda é a camada de servidor, FAIL-CLOSED, e recusa as formas
 * que dariam conteúdo ativo ou recurso externo se o arquivo fosse aberto fora de `<img>`:
 *
 *   - `<script`                        — script embutido;
 *   - atributo `on*=`                  — manipulador de evento (onload, onclick…);
 *   - `javascript:`                    — URL de script, em qualquer atributo ou estilo;
 *   - `<foreignObject`                 — HTML embutido;
 *   - `<!DOCTYPE` / `<!ENTITY`         — DTD e entidades (XXE, bomba de entidades);
 *   - `href`/`xlink:href` que não começa com `#` — referência externa (só âncora interna vale).
 *
 * Também recusa (fail-closed, mesma família): bytes que não são UTF-8 válido, NUL, raiz que não é `<svg`, e
 * `href` sem aspas (não dá para provar onde o valor termina). A comparação é em texto, sem diferenciar
 * maiúsculas, sobre o arquivo INTEIRO decodificado — não há parser XML aqui, de propósito: um parser seria
 * dependência nova e a decisão do dono é exatamente não ter uma.
 *
 * NÃO entra na tabela de assinaturas (`content-sniff.ts`, `SNIFFABLE_MIME_TYPES`): lá o SVG continua não
 * reconhecido, e por isso a allowlist do ambiente nunca o admite (o caso A11 do gate). O gate único só aceita
 * SVG quando o CÓDIGO da via pede (`allowSafeSvg`), e hoje só o logo da filial pede.
 */

export const SAFE_SVG_MIME_TYPE = "image/svg+xml" as const;

export type SafeSvgRejection =
  | "svg_not_utf8"
  | "svg_not_svg_root"
  | "svg_script"
  | "svg_event_handler"
  | "svg_javascript_url"
  | "svg_foreign_object"
  | "svg_doctype"
  | "svg_entity"
  | "svg_external_href";

export type SafeSvgVerdict = { readonly ok: true } | { readonly ok: false; readonly reason: SafeSvgRejection };

// Ordem: as recusas mais específicas primeiro, para o motivo devolvido nomear a forma encontrada.
const FORBIDDEN: readonly (readonly [RegExp, SafeSvgRejection])[] = [
  [/<\s*script/i, "svg_script"],
  [/<\s*foreignobject/i, "svg_foreign_object"],
  [/<!\s*doctype/i, "svg_doctype"],
  [/<!\s*entity/i, "svg_entity"],
  [/javascript\s*:/i, "svg_javascript_url"],
  // Atributo de evento: `on` + letras + `=`, precedido de espaço, aspas, barra ou quebra (início de atributo).
  [/[\s"'/]on[a-z0-9_-]+\s*=/i, "svg_event_handler"],
];

// Todo atributo href (com ou sem prefixo de namespace, ex.: `xlink:href`) e o que vem depois do `=`.
const HREF_ATTRIBUTE = /(?:^|[\s"'/])(?:[a-z0-9_-]+:)?href\s*=\s*(["']?)/gi;

function decodeUtf8Strict(buffer: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    return undefined;
  }
}

/** `true` só para SVG que passa em TODAS as regras acima. Nunca lança. */
export function inspectSafeSvg(buffer: Uint8Array): SafeSvgVerdict {
  const text = decodeUtf8Strict(buffer);
  if (text === undefined || text.includes("\u0000")) return { ok: false, reason: "svg_not_utf8" };

  for (const [pattern, reason] of FORBIDDEN) {
    if (pattern.test(text)) return { ok: false, reason };
  }

  for (const match of text.matchAll(HREF_ATTRIBUTE)) {
    const quote = match[1];
    if (!quote) return { ok: false, reason: "svg_external_href" };
    const valueStart = (match.index ?? 0) + match[0].length;
    const valueEnd = text.indexOf(quote, valueStart);
    if (valueEnd < 0) return { ok: false, reason: "svg_external_href" };
    if (!text.slice(valueStart, valueEnd).trimStart().startsWith("#")) return { ok: false, reason: "svg_external_href" };
  }

  // A raiz tem de ser `<svg`: só podem vir antes BOM, espaço, a declaração `<?xml …?>` e comentários.
  const prologue = text
    .replace(/^﻿/, "")
    .replace(/^\s*<\?xml[^>]*\?>/i, "")
    .replace(/^(?:\s*<!--[\s\S]*?-->)*/, "")
    .trimStart();
  if (!/^<svg[\s>/]/i.test(prologue)) return { ok: false, reason: "svg_not_svg_root" };

  return { ok: true };
}

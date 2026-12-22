import type { Response } from "express";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { createLogger } from "../../infra/logging/logger.js";
import { SNIFF_HEAD_BYTES, sniffMimeType } from "./content-sniff.js";
import { inspectSafeSvg, SAFE_SVG_MIME_TYPE } from "./safe-svg.js";

const logger = createLogger();

/**
 * B-O6R-07b (Ω6R-SEC-004) · §3.5 do plano — EGRESSO ENDURECIDO, usado pelas 4 rotas de download
 * (E1 anexo genérico · E2 anexo de OS · E3 foto de dano · E4 anexo de checklist).
 *
 * O terceiro mecanismo do achado é o egresso: os 4 routers respondiam
 * `Content-Type: <o que a linha diz>` + `Content-Disposition: inline`. E o que a linha diz é o que o
 * CLIENTE declarou no upload — no provider local o `getObject` nem devolve `mimeType`
 * (`local-checklist-storage.provider.ts:41-52`), então o tipo servido vinha SEMPRE da coluna.
 *
 * AQUI O TIPO VEM DOS BYTES, NO ATO DO DOWNLOAD. É isso — e não uma migration — que resolve
 * simultaneamente (a) toda linha gravada antes deste bloco com tipo declarado, (b) as linhas que o
 * módulo de pátio grava com `content_type` do corpo e (c) o `ContentType` legado no S3. Zero migration,
 * zero varredura, zero backfill: o banco não é consultado para decidir o tipo.
 *
 * `attachment` PARA TODOS OS TIPOS — inclusive imagem verificada. Medido antes de decidir: o web
 * consome tudo por `fetch` → `blob` → `objectURL` (zero `window.open`, zero `<img src="/api/…">`) e o
 * Flutter não tem `Image.network` sobre rota de download; o `Content-Disposition` é **inerte** para
 * `fetch` (o Fetch Standard não o processa em passo algum). Logo `attachment` não quebra consumidor
 * nenhum e fecha o vetor "navegar até a URL e o navegador renderiza".
 *
 * HEADERS E FORMA DO `filename` = decisão da `PD-O6R-B07B-DISPOSITION` (docs/omega-pd.md, 13 fontes).
 * Três armadilhas que a PD mediu e que este código evita de propósito:
 *   1. `encodeURIComponent` está SUB-CODIFICADO para o `attr-char` do RFC 8187: deixa `' ( ) *` crus, e
 *      os quatro NÃO são `attr-char`. São percent-encodados à mão aqui.
 *   2. O `jshttp/content-disposition` (motor do `res.download` do Express) substitui não-ASCII por `?` —
 *      caractere RESERVADO em nome de arquivo no Windows. Aqui o substituto é `_`.
 *   3. Em vez de escapar `"` e `\` com `quoted-pair`, o fallback é SANEADO para um conjunto que nunca
 *      precisa de escape — o RFC 6266 Apêndice D manda evitar `\` e `%` porque os UAs divergem ao
 *      desescapá-los. Assim nenhum `quoted-pair` é emitido, e CR/LF/NUL (RFC 9110 §5.5 — "invalid and
 *      dangerous", o vetor de response splitting) morrem antes de qualquer concatenação.
 */

export type VerifiedFileToSend = {
  // `NodeJS.ReadableStream` e não `Readable`: é a forma que dois dos quatro `ControllerResult` já
  // declaram, e `Readable` (o que os providers realmente devolvem) é atribuível a ela. Assim o helper
  // serve os 4 routers sem que nenhum deles precise mudar linha fora do ramo de arquivo (§5 do plano).
  readonly body: Buffer | NodeJS.ReadableStream;
  readonly fileName: string;
  readonly sizeBytes?: number;
};

/** Nomes de dispositivo do Windows: `CON`, `NUL`, `COM1`… — inválidos como nome de arquivo. */
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

/**
 * `attachment; filename="<fallback ASCII>"; filename*=UTF-8''<pct>` — `filename` ANTES de `filename*`
 * (RFC 6266 Apêndice D: há parser que erra na ordem inversa; o §4.3 garante que o UA moderno escolhe o
 * `filename*` de qualquer jeito).
 */
export function buildContentDisposition(rawFileName: string): string {
  // (0) Desarma caminho e framing ANTES de tudo: só o basename, e nenhum caractere de controle.
  const withoutPath = String(rawFileName ?? "").split(/[/\\]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex -- CR/LF/NUL e demais controles são exatamente o alvo.
  const name = withoutPath.normalize("NFC").replace(/[\u0000-\u001f\u007f]/g, "").trim();

  // (1) filename* — RFC 8187: tudo fora de `attr-char` vira %XX de bytes UTF-8.
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
  );

  // (2) filename — conjunto que NUNCA precisa de escape (nenhum quoted-pair é emitido).
  let fallback = name
    .replace(/[^\x20-\x7e]/g, "_") // não-ASCII → "_" (nunca "?": reservado no Windows)
    .replace(/["\\%/<>:|?*]/g, "_") // " \ sairiam do qdtext · % é ambíguo (RFC 6266 Ap. D) · o resto é reservado no Windows
    .replace(/\s+/g, " ")
    .replace(/^[\s.]+|[\s.]+$/g, ""); // Windows: não termina (nem começa) em "." ou espaço
  if (fallback.length > 100) {
    const dot = fallback.lastIndexOf(".");
    const extension = dot > 0 ? fallback.slice(dot) : "";
    fallback = `${fallback.slice(0, 100 - extension.length)}${extension}`;
  }
  // Degenerado = o que sobrou não informa nada. A checagem olha a BASE (antes da última extensão): um
  // nome só de emoji vira `____`, e `____.png` é tão pouco informativo quanto `____` — o RFC 6266
  // Apêndice D manda gerar o fallback "substituindo os equivalentes US-ASCII", e quando não há
  // equivalente nenhum o certo é um nome genérico, não uma fileira de placeholders. O nome ÍNTEGRO
  // continua inteiro no `filename*`, que é o que todo UA moderno usa (RFC 6266 §4.3).
  const fallbackBase = fallback.includes(".") ? fallback.slice(0, fallback.lastIndexOf(".")) : fallback;
  if (!fallback || /^[._ ]*$/.test(fallbackBase) || WINDOWS_RESERVED_NAME.test(fallback)) {
    const dot = name.lastIndexOf(".");
    const safeExtension = dot > 0 ? name.slice(dot + 1).replace(/[^A-Za-z0-9]/g, "") : "";
    fallback = safeExtension ? `arquivo.${safeExtension}` : "arquivo";
  }

  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/**
 * Escreve a resposta de arquivo. Os headers só são escritos DEPOIS do peek — nada é enviado antes de o
 * tipo estar decidido pelos bytes.
 */
export async function sendVerifiedFile(response: Response, file: VerifiedFileToSend): Promise<void> {
  // NUNCA REJEITA. Os 4 `sendResult` que chamam este helper sao sincronos (o §5 do plano so libera o
  // RAMO DE ARQUIVO deles, entao nao da para torna-los `async` e aguardar), e uma promessa rejeitada
  // aqui viraria unhandled rejection — derrubando o processo por um arquivo ilegivel. Falha de leitura
  // do storage encerra a conexao: nada de corpo pela metade com headers de sucesso.
  try {
    await writeVerifiedFile(response, file);
  } catch {
    response.destroy();
  }
}

async function writeVerifiedFile(response: Response, file: VerifiedFileToSend): Promise<void> {
  if (Buffer.isBuffer(file.body)) {
    writeVerifiedFileHeaders(response, file.body, file.fileName, file.body.byteLength);
    response.send(file.body);
    return;
  }

  // Corpo em fluxo (o provider local devolve `createReadStream`; o S3, o `Body` da resposta).
  // Lê só a CABEÇA (14 bytes bastam para as 4 assinaturas), decide o tipo, escreve os headers, manda a
  // cabeça e emenda o resto — o corpo sai byte-idêntico.
  await pipeFileToResponse(response, file.body as Readable, async function* (chunks) {
    let head = Buffer.alloc(0);
    let started = false;
    for await (const chunk of chunks) {
      if (started) {
        yield chunk;
        continue;
      }
      head = Buffer.concat([head, chunk]);
      if (head.length < SNIFF_HEAD_BYTES) continue;
      started = true;
      writeVerifiedFileHeaders(response, head, file.fileName, file.sizeBytes);
      yield head;
    }
    if (!started) {
      // Arquivo menor que a cabeça (0 B, 5 B): o fluxo já acabou, a cabeça É o corpo inteiro. Sai por `send`
      // (e não por `yield`) para manter o `ETag` que o Express põe em corpo conhecido.
      writeVerifiedFileHeaders(response, head, file.fileName, head.byteLength);
      response.send(head);
    }
  });
}

/**
 * B-GRV-DOWNLOAD-DERRUBA-API — a ÚNICA forma de um arquivo em fluxo sair numa resposta. NUNCA REJEITA.
 *
 * O `pipeline` começa ANTES do primeiro byte lido. Assim, seja qual for o ponto da interrupção, o efeito fica nesta
 * conexão: cliente que sai → a fonte é fechada na hora; fonte que falha → a conexão é encerrada.
 *
 * O estágio do meio é obrigatório, não estilo: com ele, o `write`/`end` da resposta corre dentro de uma promessa do
 * `pipeline`, e o `ERR_HTTP_CONTENT_LENGTH_MISMATCH` do `strictContentLength` vira rejeição tratada aqui. Num
 * `pipe`, ou num `pipeline(fonte, resposta)` direto, esse mesmo erro é lançado dentro de um evento, fora de todo `try`.
 *
 * O sinal existe porque, com o estágio do meio, o `pipeline` só olha a resposta quando vai escrever nela: com a fonte
 * parada (armazenamento lento), a saída do cliente passaria despercebida e a fonte ficaria aberta.
 */
export async function pipeFileToResponse(
  response: Response,
  source: Readable,
  transform: (chunks: AsyncIterable<Buffer>) => AsyncIterable<Buffer> = passThrough,
): Promise<void> {
  const clientGone = new AbortController();
  const onClose = (): void => {
    if (!response.writableFinished) clientGone.abort();
  };
  response.once("close", onClose);
  if (response.destroyed) onClose();
  try {
    await pipeline(source, transform, response, { signal: clientGone.signal });
  } catch (error) {
    logInterruptedDownload(error, clientGone.signal.aborted);
    source.destroy();
    response.destroy();
  } finally {
    response.off("close", onClose);
  }
}

async function* passThrough(chunks: AsyncIterable<Buffer>): AsyncIterable<Buffer> {
  yield* chunks;
}

/**
 * Fonte aberta que ainda vai esperar por outra coisa (gravar o acesso no banco, por exemplo) antes de responder. Se ela
 * falhar nesse intervalo ainda não há `pipeline`, e um `error` sem ouvinte encerraria o processo. O erro NÃO é
 * descartado: fica em `source.errored`, e quem consumir a fonte depois (`pipeline`, `for await`) o recebe.
 */
export function containSourceFailure<T extends Readable>(source: T): T {
  source.on("error", () => undefined);
  return source;
}

/**
 * Fonte que veio do S3. O SDK embrulha o corpo para conferir o checksum, e fechar o embrulho NÃO fecha a conexão de
 * baixo: ela ficaria presa, e o cliente do SDK tem um teto de conexões. Por isso o pedido leva um `abortSignal`, e a
 * fonte fechada antes do fim o aborta. Fonte lida até o fim não aborta nada: a conexão volta para reaproveitamento.
 */
export function releaseConnectionWhenInterrupted<T extends Readable>(source: T, request: AbortController): T {
  source.once("close", () => {
    if (!source.readableEnded) request.abort();
  });
  return containSourceFailure(source);
}

/** Só o código do erro: a mensagem do sistema de arquivos e a do S3 trazem caminho, chave e nome do arquivo. */
function logInterruptedDownload(error: unknown, clientGone: boolean): void {
  if (clientGone) {
    logger.info({ code: "CLIENT_CLOSED" }, "file download interrupted"); // o cliente saiu: rotina, não falha
    return;
  }
  const code = (error as { code?: unknown } | null)?.code;
  const safeCode = typeof code === "string" && /^[A-Z][A-Z0-9_]*$/.test(code) ? code : "SOURCE_ERROR";
  logger.warn({ code: safeCode }, "file download interrupted");
}

function writeVerifiedFileHeaders(
  response: Response,
  head: Uint8Array,
  fileName: string,
  sizeBytes: number | undefined,
): void {
  // O TIPO VEM DOS BYTES. Nunca do banco, nunca do cliente. Sem assinatura reconhecida →
  // `application/octet-stream` (o legado sem assinatura e o arquivo truncado caem aqui).
  const mimeType = sniffMimeType(head) ?? "application/octet-stream";

  response.setHeader("Content-Type", mimeType);
  // Cinto e suspensório: o helmet global já emite `nosniff` (`app.ts`), mas garantia que só existe numa
  // composição de middleware é garantia que não se testa por resposta. É ele que torna o Content-Type
  // acima VINCULANTE e que remove o escape-hatch de sniffing do ORB.
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Content-Disposition", buildContentDisposition(fileName));
  // Única camada que sobrevive se o `Content-Disposition` for ignorado no caminho (proxy, extensão,
  // visualizador): origem opaca + zero script. `allow-downloads` é obrigatório — `sandbox` pelado
  // BLOQUEIA o download, que é a razão de existir deste helper.
  response.setHeader("Content-Security-Policy", "default-src 'none'; sandbox allow-downloads");
  response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  // Arquivo é tenant-scoped e auth-gated: fora de cache compartilhado.
  response.setHeader("Cache-Control", "private, no-store");
  if (sizeBytes !== undefined) {
    response.setHeader("Content-Length", sizeBytes.toString());
    // RFC 9110 §8.6: Content-Length que discorda do corpo é erro de FRAMING (a primitiva de desync),
    // não cosmético. Para o corpo em fluxo o tamanho vem de segunda fonte (`stat`/`ContentLength`);
    // este guard do Node transforma a divergência em `ERR_HTTP_CONTENT_LENGTH_MISMATCH` — a resposta
    // morre em vez de entregar bytes dessincronizados.
    response.strictContentLength = true;
  }
}

/**
 * B-LEG-M12-11b (emenda E-M12-11b-A2-A3, item 3') — egresso do LOGO DA FILIAL, a única via que guarda SVG.
 * Lê o corpo inteiro (o logo tem teto de `maxBytes`; acima dele a resposta morre) e decide pelos BYTES, no ato:
 *   - assinatura reconhecida (PNG/JPG…) → o egresso endurecido de sempre (`sendVerifiedFile`);
 *   - SVG que passa de novo na guarda (`safe-svg.ts`) → `image/svg+xml` com CSP
 *     `default-src 'none'; style-src 'unsafe-inline'` (nenhum script, nenhum recurso externo, mesmo se aberto
 *     direto no navegador) e `nosniff`, mais o `attachment` e o resto dos headers do egresso;
 *   - qualquer outra coisa → `sendVerifiedFile`, que a entrega como `application/octet-stream`.
 * Nunca rejeita (mesma regra de `sendVerifiedFile`): erro de leitura encerra a conexão.
 */
export async function sendVerifiedLogoFile(response: Response, file: VerifiedFileToSend, maxBytes: number): Promise<void> {
  try {
    if (Buffer.isBuffer(file.body)) {
      await writeVerifiedLogo(response, file, file.body);
      return;
    }
    await pipeFileToResponse(response, file.body as Readable, async function* (chunks) {
      const parts: Buffer[] = [];
      let total = 0;
      for await (const chunk of chunks) {
        total += chunk.length;
        if (total > maxBytes) throw new Error("verified_logo_too_large");
        parts.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      await writeVerifiedLogo(response, file, Buffer.concat(parts));
      yield* [];
    });
  } catch {
    response.destroy();
  }
}

async function writeVerifiedLogo(response: Response, file: VerifiedFileToSend, body: Buffer): Promise<void> {
  if (sniffMimeType(body) === undefined && inspectSafeSvg(body).ok) {
    response.setHeader("Content-Type", SAFE_SVG_MIME_TYPE);
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Content-Disposition", buildContentDisposition(file.fileName));
    response.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'");
    response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("Content-Length", body.byteLength.toString());
    response.send(body);
    return;
  }
  await writeVerifiedFile(response, { ...file, body, sizeBytes: body.byteLength });
}

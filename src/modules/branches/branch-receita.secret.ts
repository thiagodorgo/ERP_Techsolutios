import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { SerproCnpjSecretReader } from "./branch-receita.types.js";

/**
 * Lê a credencial de um arquivo montado pelo cofre no servidor. A configuração guarda somente
 * a referência do arquivo; nenhum valor de credencial é recebido por HTTP ou variável pública.
 * A montagem e a permissão do arquivo pertencem à operação. Não há acesso ao provedor aqui.
 * Releitura a cada consulta permite rotação pelo cofre sem reter o segredo na aplicação.
 */
export function createSerproCnpjSecretReader(secretFile: string | undefined): SerproCnpjSecretReader | undefined {
  if (!secretFile || !isAbsolute(secretFile)) return undefined;
  return async (signal) => {
    if (signal.aborted) return null;
    try {
      const contents = await readFile(secretFile, { encoding: "utf8", signal });
      if (signal.aborted || contents.length > 16_384) return null;
      const value: unknown = JSON.parse(contents);
      if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
      const { consumerKey, consumerSecret } = value as Record<string, unknown>;
      if (typeof consumerKey !== "string" || typeof consumerSecret !== "string" ||
          !consumerKey.trim() || !consumerSecret.trim() || consumerKey.length > 4096 || consumerSecret.length > 4096) return null;
      return { consumerKey, consumerSecret };
    } catch {
      // Arquivo ausente, permissão, JSON inválido e cancelamento têm a mesma resposta segura.
      return null;
    }
  };
}

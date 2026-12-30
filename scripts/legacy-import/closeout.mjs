/** Adaptador estreito do fechamento pós-virada, sem conexão global nem leitura de segredos. */
import { pathToFileURL } from "node:url";

/**
 * Fechamento do lote pelo executor autenticado. O tenant vem do ator; a entidade nova
 * é somente a auditoria append-only, com allowlist positiva. Nunca recebe segredo nem
 * caminho, e nunca executa backup/restore/corte/rollback.
 */
export async function closeLegacyImport(service, actor, input) {
  if (!service || typeof service.close !== "function") throw new Error("legacy_closeout_service_required");
  return service.close(actor, input);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  throw new Error("legacy_closeout_direct_execution_forbidden:use_authenticated_service");
}
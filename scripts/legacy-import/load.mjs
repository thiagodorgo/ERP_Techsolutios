/**
 * Adaptador estreito para o executor autenticado. O chamador constrói o service com o repositório
 * tenant-scoped e entrega um ator da plataforma; este arquivo não lê segredo nem cria conexão global.
 */
export async function loadLegacySnapshot(service, actor, input) {
  if (!service || typeof service.run !== "function") throw new Error("legacy_load_service_required");
  return service.run(actor, input);
}

if (import.meta.url === `file://${process.argv[1]?.replaceAll("\\", "/")}`) {
  throw new Error("legacy_load_direct_execution_forbidden:use_authenticated_service");
}

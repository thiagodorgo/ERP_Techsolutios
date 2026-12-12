// Módulo-folha (sem nenhum import): a classe de erro da ingestão de mídia legada. Fica fora do grafo
// ingest → verify → env → cofre para que o repositório Prisma a use em tempo de execução (Emenda 5, C2-01).
export class LegacyMediaIngestError extends Error {
  constructor(readonly reason: string) {
    super(`legacy_media_ingest_failed:${reason}`);
    this.name = "LegacyMediaIngestError";
  }
}

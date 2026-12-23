// Módulo-folha (sem nenhum import): a classe de erro da ingestão de mídia legada. Fica fora do grafo
// ingest → verify → env → cofre para que o repositório Prisma a use em tempo de execução (Emenda 5, C2-01).
export class LegacyMediaIngestError extends Error {
  constructor(readonly reason: string) {
    super(`legacy_media_ingest_failed:${reason}`);
    this.name = "LegacyMediaIngestError";
  }
}

/** R6: o objeto da chave de identidade existe e os bytes divergem (ou não se prova o existente). Nunca sobrescreve. */
export const HISTORICAL_ATTACHMENT_OBJECT_CONFLICT = "historical_attachment_object_conflict";

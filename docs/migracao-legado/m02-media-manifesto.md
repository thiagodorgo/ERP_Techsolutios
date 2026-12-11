# Manifesto de mídia do acervo M02 (B-LEG-M02-15b)

## Situação atual

`NÃO EXECUTADO COM DADO REAL`. Os bytes do acervo privado do M14 só chegam na virada. Esta fatia
entrega o planejador puro, o executor tenant-scoped, o plug da assinatura pendente e a prova sintética
(JPEG/PDF gerados em memória, sem conteúdo de pessoa).

## O manifesto por peça

O planejador `planLegacyM02Media` (`src/modules/legacy-import/importers/m02-media.ts`) monta, para cada
peça de mídia, um registro com:

- referência opaca de origem (`sourceRef`) — nunca path/bucket/key/URL do legado;
- origem (`sourceTable`/`sourceKey`/`sourceColumn`), custódia aberta (`ImpoundProcess`) ou encerrada
  (`HistoricalRecord`), etapa e posição (vocabulário IMPORTADO do impound, não copiado);
- hash SHA-256 e tamanho calculados dos bytes lidos pela cópia privada do M14
  (`LegacyM02MediaPrivateCopy.readPiece`);
- status: `stored`, `missing`, `scan_failed` ou `quarantine`.

Regras de classificação (fail-closed):

- posição sem arquivo físico → `missing` (AUSENTE), nunca `stored`;
- `scan_failed`/corrompido → `scan_failed`; `pending_review` → `quarantine`; nenhum vira `stored`;
- hash declarado pela cópia privada divergente dos bytes → `scan_failed` + pendência;
- divergência entre contador legado e arquivo físico → `LegacyImportIssue` (`MISSING_MEDIA`); o contador
  nunca vira prova de arquivo.

## Gravação e reconciliação

O executor `applyLegacyM02Media` (`src/modules/legacy-import/importers/m02-media.import.ts`) aplica o
plano em fatias de `LEGACY_M02_MEDIA_SLICE_SIZE = 50` peças, cada fatia numa transação `withTenantRls`.
Dentro da fatia, lê o manifesto existente antes de escrever:

- custódia resolvida tenant-first; alvo de outra organização (ou inexistente) → `ORPHAN_PARENT`, sem escrita;
- repetição da mesma origem+hash converge (não duplica manifesto nem `Attachment`);
- hash diferente para a mesma origem falha fechado: a origem gravada fica intacta e a divergência vira
  pendência explícita (`verifyLegacyM02MediaPieceHash`);
- custódia aberta verificada → `Attachment` com `metadata` (etapa/posição/origem/disponibilidade) e
  marcador opaco `legacy-media:<sourceRef>`; custódia encerrada → `HistoricalAttachment` + manifesto privado;
- a seleção de mídia a servir (`isServableLegacyM02Media`) exige `stored` + integridade + conteúdo conferidos.

O sumário `summarizeLegacyMediaManifest` (`scripts/legacy-import/media-manifest.mjs`) reconcilia
referências × objetos distintos: uma mesma chave em várias colunas conta N referências e um objeto.
Os status base (`stored`/`missing`/`quarantine`) estão sempre no sumário; `scan_failed`/`pending_ingestion`
entram quando há referência com esse status.

## Plug da assinatura pendente (P-M02-15B-BYTES-DA-ASSINATURA)

A 15a grava a assinatura antiga como linha `pending_ingestion` (`kind=legacy_base64`, `manifest_ref` nulo).
O ingestor `LegacyMediaIngestor.ingestPendingSignature` (`src/modules/legacy-import/media/ingest.ts`),
sobre o adaptador `PrismaLegacyMediaPersistence`
(`src/modules/legacy-import/legacy-import-prisma.repository.ts`), confere os bytes e atualiza a linha
existente no lugar (`persistPendingSignatureOnTx`), buscando por
`historical_record_id` + `source_table` + `source_column`:

- `pending_ingestion` → `stored` (`kind=signature`), com prova de integridade/conteúdo;
- repetir a mesma hash mantém 1 linha por coluna (regra da 15a);
- hash divergente para a mesma coluna falha fechado (`source_record_changed`), sem segunda linha.

## Isolamento

Storage, `Attachment` e `HistoricalAttachment` são tenant-scoped. A chave de objeto carrega o tenant;
a leitura sob o papel de aplicação (NOSUPERUSER NOBYPASSRLS) com RLS de outra organização não atravessa.
A prova `tests/b-leg-m02-15b-media-db.test.ts` cobre três organizações sem travessia e custódia tenant-first.

## Prova

- `tests/b-leg-m02-15b-media.test.ts` (memória, job `backend`): T-07, manifesto de 8 peças do caso paritário.
- `tests/b-leg-m02-15b-media-db.test.ts` (Postgres, job `backend-postgres`): T-08 replay/conflito de hash,
  status de verificação e plug da assinatura; T-09 isolamento de 3 organizações.
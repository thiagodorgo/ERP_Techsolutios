// B-GRV-VEICULO-CUSTODIA-VIRADA (B-GRV-M02-15) — linha do tempo da custódia do legado lida da cadeia assinada.
// ERRATA CRÍTICA CX-0912 (E-CX-03, E-CX-07) e D-DONO-1812-RESPOSTAS-MANHA itens 3, 4 e 5: as entradas e saídas
// datadas de cada passagem do legado entram em `custody_events` como LEGACY_IMPORT (assinadas pelo ERP, pela porta
// `PrismaImpoundRepository.appendLegacyImportEventOnce`). Este módulo é só leitura: monta os episódios a partir desses
// eventos e escolhe, pela DATA de uma peça ou vistoria, a passagem que a contém. As funções de episódio são puras;
// `readLegacyCustodyEvents` é a única leitura de banco, tenant-first, na transação do chamador.

import { Prisma } from "@prisma/client";

export type LegacyCustodyEventType = "ENTRY" | "EXIT";

export type LegacyCustodyTimelineEvent = {
  readonly episodeSourceKey: string;
  readonly vehicleSourceKey: string;
  readonly processId: string;
  readonly legacyEventType: LegacyCustodyEventType;
  readonly occurredAt: Date;
};

export type LegacyCustodyEpisode = {
  readonly episodeSourceKey: string;
  readonly processId: string;
  readonly enteredAt: Date;
  readonly exitedAt: Date | null;
};

export type LegacyCustodyEpisodePick =
  | { readonly kind: "one"; readonly episode: LegacyCustodyEpisode }
  | { readonly kind: "none" }
  | { readonly kind: "ambiguous" };

// No mesmo instante, a entrada vem antes da saída (uma passagem de duração zero abre e fecha).
const TYPE_RANK: Readonly<Record<LegacyCustodyEventType, number>> = { ENTRY: 0, EXIT: 1 };

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

/**
 * Instante do legado já composto em ISO UTC pelo importador. Vazio, ausente ou inválido = SEM DATA (`null`): quem
 * chama retém a peça para revisão (decisão do dono, item 5) — nunca escolhe uma passagem por presunção. Pura.
 */
export function parseLegacyCustodyInstant(value: string | null | undefined): Date | null {
  if (typeof value !== "string" || !ISO_UTC.test(value.trim())) return null;
  const parsed = new Date(value.trim());
  if (Number.isNaN(parsed.getTime())) return null;
  // Data impossível (30/02) vira outro dia no `Date`: a volta ao texto não bate e a peça fica sem data.
  return parsed.toISOString().slice(0, 19) === value.trim().slice(0, 19) ? parsed : null;
}

/**
 * Episódios por passagem, na ordem cronológica dos eventos: o primeiro ENTRY abre; o primeiro EXIT seguinte, no mesmo
 * processo, fecha. EXIT antes de qualquer ENTRY = passagem sem entrada: fica fora (a escolha dá `none`). Pura.
 */
export function episodesFromEvents(events: readonly LegacyCustodyTimelineEvent[]): LegacyCustodyEpisode[] {
  const ordered = [...events].sort(
    (left, right) => left.occurredAt.getTime() - right.occurredAt.getTime() || TYPE_RANK[left.legacyEventType] - TYPE_RANK[right.legacyEventType],
  );
  const byKey = new Map<string, { episodeSourceKey: string; processId: string; enteredAt: Date; exitedAt: Date | null }>();
  const withoutEntry = new Set<string>();
  for (const event of ordered) {
    const current = byKey.get(event.episodeSourceKey);
    if (event.legacyEventType === "ENTRY") {
      if (current === undefined && !withoutEntry.has(event.episodeSourceKey)) {
        byKey.set(event.episodeSourceKey, {
          episodeSourceKey: event.episodeSourceKey,
          processId: event.processId,
          enteredAt: event.occurredAt,
          exitedAt: null,
        });
      }
      continue;
    }
    if (current === undefined) withoutEntry.add(event.episodeSourceKey);
    else if (current.exitedAt === null && current.processId === event.processId) current.exitedAt = event.occurredAt;
  }
  return [...byKey.values()].filter((episode) => !withoutEntry.has(episode.episodeSourceKey));
}

/** A passagem que contém o instante: entrada inclusiva, saída exclusiva (intervalo meio-aberto). Pura. */
export function pickLegacyCustodyEpisodeAt(episodes: readonly LegacyCustodyEpisode[], at: Date): LegacyCustodyEpisodePick {
  const matches = episodes.filter((episode) => episode.enteredAt <= at && (episode.exitedAt === null || at < episode.exitedAt));
  if (matches.length === 0) return { kind: "none" };
  if (matches.length > 1) return { kind: "ambiguous" };
  return { kind: "one", episode: matches[0]! };
}

type LegacyCustodyEventRow = {
  readonly process_id: string;
  readonly occurred_at: Date;
  readonly payload: Prisma.JsonValue;
};

/**
 * Eventos LEGACY_IMPORT de um veículo do legado, da cadeia assinada da PRÓPRIA organização (tenant do ator do lote,
 * nunca do dump). Somente os campos da allowlist do payload são lidos.
 */
export async function readLegacyCustodyEvents(
  tx: Prisma.TransactionClient,
  tenantId: string,
  sourceSystem: string,
  vehicleSourceKey: string,
): Promise<LegacyCustodyTimelineEvent[]> {
  const rows = await tx.$queryRaw<LegacyCustodyEventRow[]>(Prisma.sql`
    SELECT "process_id", "occurred_at", "payload"
      FROM "custody_events"
     WHERE "tenant_id" = ${tenantId}::uuid AND "type" = 'LEGACY_IMPORT'
       AND "payload" ->> 'source_system' = ${sourceSystem}
       AND "payload" ->> 'vehicle_source_key' = ${vehicleSourceKey}
     ORDER BY "occurred_at", "seq"
  `);
  const events: LegacyCustodyTimelineEvent[] = [];
  for (const row of rows) {
    const payload = row.payload as Record<string, unknown> | null;
    const type = payload?.legacy_event_type;
    const episodeSourceKey = payload?.episode_source_key;
    if ((type !== "ENTRY" && type !== "EXIT") || typeof episodeSourceKey !== "string") continue;
    events.push({ episodeSourceKey, vehicleSourceKey, processId: row.process_id, legacyEventType: type, occurredAt: row.occurred_at });
  }
  return events;
}

import { createHash } from "node:crypto";
import type {
  ProviderChangeState, ProviderChangeTarget, ProviderChangeTargetReader,
} from "./provider-change-requests.repository.js";

/** JSON com as chaves em ordem: o mesmo conteúdo dá sempre o mesmo texto. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  const entries = Object.entries(value).filter(([, entry]) => entry !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
  return "{" + entries.map(([key, entry]) => JSON.stringify(key) + ":" + canonicalJson(entry)).join(",") + "}";
}

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

async function connectionState(tx: ProviderChangeTargetReader, id: string, lock: boolean) {
  const row = await tx.readConnection(id, lock);
  return row && { id: row.id, status: row.status, updatedAt: row.updatedAt };
}

async function yardStates(tx: ProviderChangeTargetReader, yardIds: readonly string[], lock: boolean) {
  const live = new Map((await tx.readLiveAssignments(yardIds, lock)).map(row => [row.yardId, row]));
  return [...yardIds].sort().map(yardId => ({
    yardId, liveAssignmentId: live.get(yardId)?.id ?? null, liveConnectionId: live.get(yardId)?.connectionId ?? null,
  }));
}

async function readState(tx: ProviderChangeTargetReader, change: ProviderChangeTarget, lock: boolean): Promise<ProviderChangeState> {
  const { operation, connectionId, yardIds, credentialKind } = change;
  if (lock && (operation === "set_default" || operation === "assign_yards" || operation === "end_assignments")) {
    // Tome a trava da escolha antes de qualquer linha do alvo, na mesma ordem para todos os retratos do padrão.
    await tx.lockDefaultSelection();
  }
  if (operation === "end_assignments") {
    return { currentDefaultId: await tx.readCurrentDefaultId(lock), yards: await yardStates(tx, yardIds, lock) };
  }
  // A conexão é travada primeiro em toda operação, para dois pedidos sobre ela entrarem em fila.
  const connection = await connectionState(tx, connectionId!, lock);
  switch (operation) {
    case "activate_connection": {
      const credentials = await tx.readLiveCredentials(connectionId!, lock);
      return { connection, credentials: credentials.map(({ kind, id }) => ({ kind, id })).sort((a, b) => (a.kind < b.kind ? -1 : 1)) };
    }
    case "set_default":
      return { connection, currentDefaultId: await tx.readCurrentDefaultId(lock) };
    case "rotate_credential": {
      const credentials = await tx.readLiveCredentials(connectionId!, lock);
      return { connection, liveCredentialId: credentials.find(row => row.kind === credentialKind)?.id ?? null };
    }
    case "assign_yards":
      return {
        connection, currentDefaultId: await tx.readCurrentDefaultId(lock), yards: await yardStates(tx, yardIds, lock),
      };
  }
}

/** O estado do alvo no instante da leitura e o resumo dele. O valor da credencial nunca entra. */
export async function snapshotProviderChange(
  tx: ProviderChangeTargetReader, change: ProviderChangeTarget, { lock = false }: { lock?: boolean } = {},
): Promise<{ expectedState: ProviderChangeState; stateHash: string }> {
  const expectedState = await readState(tx, change, lock);
  const { operation, connectionId, credentialKind } = change;
  const yardIds = [...change.yardIds].sort();
  return { expectedState, stateHash: sha256(canonicalJson({ operation, connectionId, yardIds, credentialKind, expectedState })) };
}

import { canReadUserTarget, isSamePerson } from "../core-saas/access-scope/user-access-scope.js";
import { resolveUsersReach } from "../core-saas/access-scope/user-target-reach.js";
import { FIELD_OPS_REALTIME_ALLOWLIST, type FieldOpsRealtimeEvent } from "./field-ops-realtime.broker.js";

export type FieldOpsEventReader = { readonly tenantId: string; readonly userId: string };

// B-SEG-USUARIO-ALVO B0 — o evento só sai para quem alcança TODAS as pessoas que ele cita, pela mesma regra de Usuários.
// Apagar só a chave não basta: a troca de técnico ainda diria que existe alguém ali. O alcance é lido a cada evento.
// Pessoa ausente ou em forma inesperada vale como quem ninguém alcança: só a empresa inteira recebe.
export async function readerSeesEveryPerson(
  reader: FieldOpsEventReader | undefined,
  event: FieldOpsRealtimeEvent,
  resolveReach: typeof resolveUsersReach = resolveUsersReach,
): Promise<boolean> {
  const people = FIELD_OPS_REALTIME_ALLOWLIST[event.name].identidades.map((key) => {
    const value = event.payload[key];
    return typeof value === "string" ? value : "";
  });
  if (people.length === 0) return true;
  if (!reader?.tenantId || !reader.userId || reader.tenantId !== event.tenantId) return false;

  const reach = await resolveReach({ tenantId: reader.tenantId, actorUserId: reader.userId, userIds: people });
  return people.every((id) => canReadUserTarget(reach.actorScope, reach.scopeOf(id), isSamePerson(reader.userId, id))); // usuario-alvo=campo-stream
}

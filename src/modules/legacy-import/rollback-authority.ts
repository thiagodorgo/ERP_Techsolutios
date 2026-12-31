import type { RollbackStamp } from "./rollback.repository.js";

/** Situação atual de quem carimbou, lida na mesma transação do ato. */
export type RollbackActor = {
  readonly platformOperator: boolean;
  readonly finance: boolean;
  readonly groupManager: boolean;
  /** Pessoa por trás do usuário local. Sem ela não se prova que os carimbos são de pessoas distintas. */
  readonly identityId: string | null;
};

export type ReadRollbackActor = (userId: string) => Promise<RollbackActor>;

type StampRow = { readonly event_type: string; readonly actor_user_id: string | null };

/** Vale o último carimbo: o Financeiro pode ser renovado depois do congelamento. */
async function readStamp(rows: readonly StampRow[], eventType: RollbackStamp, read: ReadRollbackActor) {
  const userId = rows.filter((row) => row.event_type === eventType).at(-1)?.actor_user_id;
  return userId ? read(userId) : undefined;
}

function distinctPeople(left: RollbackActor, right: RollbackActor): boolean {
  return left.identityId !== null && right.identityId !== null && left.identityId !== right.identityId;
}

const mayOperate = (actor: RollbackActor | undefined): actor is RollbackActor => actor?.platformOperator === true;

function maySignFinance(actor: RollbackActor | undefined, platform: RollbackActor): boolean {
  return actor?.finance === true && distinctPeople(actor, platform);
}

/** Reconfere, na hora do ato, quem já carimbou a volta. */
export async function rollbackApprovalsStand(
  rows: readonly StampRow[], financeRequired: boolean, read: ReadRollbackActor,
): Promise<boolean> {
  const platform = await readStamp(rows, "PLATFORM_APPROVED", read);
  const group = await readStamp(rows, "GROUP_APPROVED", read);
  if (!mayOperate(platform) || !group?.groupManager || !distinctPeople(platform, group)) return false;
  const financeStamped = rows.some((row) => row.event_type === "FINANCE_APPROVED");
  if (!financeRequired && !financeStamped) return true;
  return maySignFinance(await readStamp(rows, "FINANCE_APPROVED", read), platform);
}

/** Alçada de quem está carimbando agora, com os carimbos anteriores ainda de pé. */
export async function rollbackStampAllowed(
  eventType: RollbackStamp, actorUserId: string, rows: readonly StampRow[], read: ReadRollbackActor,
): Promise<boolean> {
  if (eventType === "PLATFORM_APPROVED") return mayOperate(await read(actorUserId));
  const signed = [...rows, { event_type: eventType, actor_user_id: actorUserId }];
  return rollbackApprovalsStand(signed, eventType === "FINANCE_APPROVED", read);
}

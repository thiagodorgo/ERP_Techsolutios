import type { Notification, NotificationActorContext } from "./notification.types.js";

/** Destas OS, as que a pessoa lê; `undefined` = sem recorte por pátio. Lança quando não dá para saber. */
export type ReadableWorkOrdersResolver = (
  actor: NotificationActorContext,
  workOrderIds: readonly string[],
) => Promise<ReadonlySet<string> | undefined>;

const HIDDEN_MESSAGE = "Os dados desta ordem de serviço não estão disponíveis para você.";

/**
 * B-SEG-OS-PATIO — o aviso fica gravado, e a OS dele pode passar para um pátio que a pessoa não vê. Quem lê o aviso é
 * conferido na hora: sem a OS, o texto, os vínculos e o endereço saem em branco, e só o título genérico fica. Se a
 * conferência falhar, os avisos de OS saem em branco e os demais seguem, para o sino não cair junto.
 */
export async function hideUnreadableWorkOrders(
  resolve: ReadableWorkOrdersResolver | undefined,
  actor: NotificationActorContext,
  notifications: readonly Notification[],
): Promise<readonly Notification[]> {
  if (!resolve) return notifications;
  const targets = new Map(notifications.map((item) => [item.id, workOrderOf(item)] as const));
  const ids = new Set([...targets.values()].filter((id): id is string => typeof id === "string"));
  if ([...targets.values()].every((id) => id === undefined)) return notifications;

  let readable: ReadonlySet<string> | undefined;
  try {
    readable = await resolve(actor, [...ids]);
  } catch {
    readable = new Set();
  }
  if (!readable) return notifications;

  return notifications.map((item) => {
    const target = targets.get(item.id);
    if (target === undefined || (target !== null && readable.has(target))) return item; // OS-PATIO:aviso
    return { ...item, message: HIDDEN_MESSAGE, sourceId: undefined, actionUrl: undefined, metadata: {} };
  });
}

// A OS de que o aviso fala: `undefined` = não é aviso de OS; `null` = é, mas não diz qual (some para quem tem recorte).
function workOrderOf(item: Notification): string | null | undefined {
  const linked = item.metadata.workOrderId ?? item.metadata.work_order_id;
  if (typeof linked === "string" && linked) return linked;
  const fromUrl = item.actionUrl?.match(/^\/work-orders\/([^/?#]+)/)?.[1];
  if (fromUrl) return fromUrl;
  if (item.sourceType === "work_order") return item.sourceId ?? null;
  return item.sourceType === "field_dispatch" ? null : undefined;
}

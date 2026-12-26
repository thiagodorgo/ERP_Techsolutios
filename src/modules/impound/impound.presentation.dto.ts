import type {
  ImpoundPresentation,
  PresentationListResult,
} from "./impound.presentation.types.js";

export function toPresentationDto(row: ImpoundPresentation) {
  return {
    id: row.id,
    processId: row.processId,
    releaseId: row.releaseId,
    dueAt: row.dueAt.toISOString(),
    version: row.version,
    presentedAt: row.presentedAt?.toISOString() ?? null,
    voidedAt: row.voidedAt?.toISOString() ?? null,
    voidReason: row.voidReason ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toPresentationListDto(result: PresentationListResult) {
  return {
    items: result.items.map((item) => ({
      ...toPresentationDto(item.presentation),
      state: item.state,
      overdue: item.overdue,
      vehicle: {
        plate: item.plate ?? null,
        brand: item.brand ?? null,
        model: item.model ?? null,
        color: item.color ?? null,
      },
      notification: item.notification
        ? {
            id: item.notification.id,
            status: item.notification.status,
            issuedAt: item.notification.issuedAt?.toISOString() ?? null,
            channel: item.notification.channel ?? null,
            note: item.notification.note ?? null,
          }
        : null,
    })),
    total: result.total,
    summary: result.summary,
  };
}

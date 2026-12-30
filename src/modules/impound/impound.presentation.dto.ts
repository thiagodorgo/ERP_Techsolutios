import { derivePresentationState, isPresentationOverdue } from "./impound.presentation.repository.js";
import { LEGACY_PRESENTATION_ORIGIN_LABEL } from "./impound.presentation.types.js";
import type {
  ImpoundPresentation,
  PresentationHistory,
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

export function toPresentationDetailDto(history: PresentationHistory, now = new Date()) {
  const row = history.presentation;
  const notice = history.notification;
  const closure = history.legacyClosure;
  return {
    ...toPresentationDto(row),
    ...(closure?.kind === "PRESENTED" ? { presentedAt: closure.occurredAt } : {}),
    ...(closure?.kind === "VOIDED" ? { voidedAt: closure.occurredAt, voidReason: closure.reason } : {}),
    state: derivePresentationState(row, now, notice?.status === "ISSUED" || Boolean(history.legacyNotice)),
    overdue: isPresentationOverdue(row, now),
    snapshot: history.versions.at(-1)?.snapshot ?? null,
    notification: toPresentationNotificationDto(notice),
    acts: toPresentationActs(history),
  };
}

export function toPresentationHistoryDto(history: PresentationHistory) {
  const author = (id: string | null | undefined) => {
    const authorName = id ? history.authorNames?.get(id) : undefined;
    return authorName ? { authorName } : {};
  };
  const detail = toPresentationDetailDto(history);
  return {
    ...detail,
    acts: detail.acts.map((act) => ({ ...act, ...author(act.actorId) })),
    versions: history.versions.map(version => ({
      id: version.id,
      version: version.version,
      kind: version.kind,
      snapshot: version.snapshot,
      previousVersionId: version.previousVersionId ?? null,
      reason: version.reason ?? null,
      recordedBy: version.recordedBy ?? null,
      ...author(version.recordedBy),
      recordedAt: version.recordedAt.toISOString(),
    })),
  };
}

export function toPresentationActs(history: PresentationHistory) {
  const row = history.presentation;
  const notice = history.notification;
  const acts = [];
  if (notice?.status === "ISSUED") acts.push({
    kind: "NOTIFIED", occurredAt: notice.issuedAt?.toISOString() ?? null,
    actorId: notice.issuedBy ?? null, reason: notice.note ?? null, proofId: notice.proofId ?? null,
  });
  else if (history.legacyNotice) acts.push({
    kind: "NOTIFIED", occurredAt: history.legacyNotice.occurredAt, actorId: null, reason: null, proofId: null,
    originLabel: LEGACY_PRESENTATION_ORIGIN_LABEL,
  });
  if (history.legacyClosure) acts.push({
    ...history.legacyClosure, proofId: null, originLabel: LEGACY_PRESENTATION_ORIGIN_LABEL,
  });
  else if (row.presentedAt) acts.push({
    kind: "PRESENTED", occurredAt: row.presentedAt.toISOString(),
    actorId: row.presentedBy ?? null, reason: row.presentedReason ?? null, proofId: row.closureProofId ?? null,
  });
  else if (row.voidedAt) acts.push({
    kind: "VOIDED", occurredAt: row.voidedAt.toISOString(),
    actorId: row.voidedBy ?? null, reason: row.voidReason ?? null, proofId: row.closureProofId ?? null,
  });
  return acts.sort((a, b) => (a.occurredAt ?? "").localeCompare(b.occurredAt ?? ""));
}

function toPresentationNotificationDto(notice: PresentationHistory["notification"]) {
  return notice ? {
    id: notice.id,
    status: notice.status,
    issuedAt: notice.issuedAt?.toISOString() ?? null,
    channel: notice.channel ?? null,
    note: notice.note ?? null,
  } : null;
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
      notification: toPresentationNotificationDto(item.notification),
    })),
    total: result.total,
    summary: result.summary,
  };
}

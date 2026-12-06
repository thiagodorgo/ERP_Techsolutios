import { randomUUID } from "node:crypto";
import {
  buildDispatchEventPayload,
  type DispatchEventAction,
} from "./impound.notification-dispatch.js";
import {
  NotificationDispatchError,
  type CreateDispatchInput,
  type DispatchResult,
  type NotificationDispatch,
} from "./impound.notification-dispatch.types.js";
import type { NotificationKind } from "./impound.notifications.types.js";
import type { ImpoundRepository } from "./impound.repository.js";

export interface NotificationDispatchRepository {
  list(
    tenantId: string,
    processId: string,
    notificationId: string,
  ): Promise<readonly NotificationDispatch[]>;
  // E4.5 — os envios de VÁRIAS notificações numa leitura só (o resumo de entrega da página inteira).
  listByNotifications(
    tenantId: string,
    notificationIds: readonly string[],
  ): Promise<readonly NotificationDispatch[]>;
  find(
    tenantId: string,
    processId: string,
    notificationId: string,
    dispatchId: string,
  ): Promise<NotificationDispatch | undefined>;
  findByClientAction(
    tenantId: string,
    clientActionId: string,
  ): Promise<NotificationDispatch | undefined>;
  // Novo envio: trava do processo → escrita → evento `dispatched` da cadeia, numa transação só (E4.3).
  create(input: CreateDispatchInput): Promise<NotificationDispatch>;
  // Envio nº 1 da emissão: só a linha. O evento `dispatched` é gravado por quem emite, depois do `issued`.
  insertFirst(input: CreateDispatchInput): Promise<NotificationDispatch>;
  recordReturn(
    tenantId: string,
    processId: string,
    notificationId: string,
    dispatchId: string,
    returnedAt: Date,
    result: DispatchResult,
    note: string | undefined,
    actorId: string,
  ): Promise<NotificationDispatch>;
  void(
    tenantId: string,
    processId: string,
    notificationId: string,
    dispatchId: string,
    reason: string,
    actorId: string,
  ): Promise<NotificationDispatch>;
  reset?(): void;
}

// Memória (paridade com o Prisma, E4.3): cada escrita monta a linha nova numa CÓPIA, encadeia o evento pelo
// repositório de custódia e SÓ DEPOIS grava a cópia no vetor. Se o evento não grava, o vetor fica como estava.
export class InMemoryNotificationDispatchRepository implements NotificationDispatchRepository {
  private readonly rows: NotificationDispatch[] = [];
  private readonly kinds = new Map<string, NotificationKind>();
  constructor(private readonly impound: Pick<ImpoundRepository, "appendEvent">) {}
  async list(tenantId: string, processId: string, notificationId: string) {
    return this.rows
      .filter(
        (r) =>
          r.tenantId === tenantId &&
          r.processId === processId &&
          r.notificationId === notificationId,
      )
      .sort((a, b) => b.sequence - a.sequence);
  }
  async listByNotifications(tenantId: string, notificationIds: readonly string[]) {
    const wanted = new Set(notificationIds);
    return this.rows.filter(
      (r) => r.tenantId === tenantId && wanted.has(r.notificationId),
    );
  }
  async find(
    tenantId: string,
    processId: string,
    notificationId: string,
    dispatchId: string,
  ) {
    return this.rows.find(
      (r) =>
        r.tenantId === tenantId &&
        r.processId === processId &&
        r.notificationId === notificationId &&
        r.id === dispatchId,
    );
  }
  async findByClientAction(tenantId: string, clientActionId: string) {
    return this.rows.find(
      (r) => r.tenantId === tenantId && r.clientActionId === clientActionId,
    );
  }
  async create(input: CreateDispatchInput) {
    const prepared = await this.prepare(input);
    if ("existing" in prepared) return prepared.existing;
    const row = prepared.row;
    await this.appendEvent(row, input.notificationKind, "dispatched", row.createdBy);
    this.rows.push(row);
    this.kinds.set(row.id, input.notificationKind);
    return row;
  }
  async insertFirst(input: CreateDispatchInput) {
    const prepared = await this.prepare(input);
    if ("existing" in prepared) return prepared.existing;
    this.rows.push(prepared.row);
    this.kinds.set(prepared.row.id, input.notificationKind);
    return prepared.row;
  }
  // Decisões comuns ao novo envio e ao envio nº 1: replay do client_action_id, um envio em aberto por pessoa e
  // a sequência seguinte. Não grava nada.
  private async prepare(
    input: CreateDispatchInput,
  ): Promise<{ existing: NotificationDispatch } | { row: NotificationDispatch }> {
    if (input.clientActionId) {
      const existing = await this.findByClientAction(
        input.tenantId,
        input.clientActionId,
      );
      if (existing) return { existing };
    }
    if (
      input.recipientPartyId &&
      this.rows.some(
        (r) =>
          r.tenantId === input.tenantId &&
          r.notificationId === input.notificationId &&
          r.recipientPartyId === input.recipientPartyId &&
          !r.voidedAt &&
          !r.returnedAt,
      )
    )
      throw new NotificationDispatchError(
        409,
        "NOTIFICATION_CONFLICT",
        "dispatch_open",
        "An open dispatch already exists for this recipient.",
      );
    const now = new Date();
    const { notificationKind: _kind, ...fields } = input;
    return {
      row: {
        ...fields,
        id: randomUUID(),
        sequence:
          this.rows.filter(
            (r) =>
              r.tenantId === input.tenantId &&
              r.notificationId === input.notificationId,
          ).length + 1,
        createdAt: now,
        updatedAt: now,
      },
    };
  }
  async recordReturn(
    tenantId: string,
    processId: string,
    notificationId: string,
    dispatchId: string,
    returnedAt: Date,
    result: DispatchResult,
    note: string | undefined,
    actorId: string,
  ) {
    const i = this.indexOf(tenantId, processId, notificationId, dispatchId);
    const r = this.rows[i];
    if (r.voidedAt)
      throw new NotificationDispatchError(
        409,
        "NOTIFICATION_CONFLICT",
        "dispatch_voided",
        "A voided dispatch cannot be returned.",
      );
    if (r.returnedAt)
      throw new NotificationDispatchError(
        409,
        "NOTIFICATION_CONFLICT",
        "return_already_registered",
        "Return is already registered.",
      );
    const next = {
      ...r,
      returnedAt,
      result,
      resultNote: note,
      returnedBy: actorId,
      updatedAt: new Date(),
    };
    await this.appendEvent(next, this.kindOf(next), "returned", actorId);
    this.rows[i] = next;
    return next;
  }
  async void(
    tenantId: string,
    processId: string,
    notificationId: string,
    dispatchId: string,
    reason: string,
    actorId: string,
  ) {
    const i = this.indexOf(tenantId, processId, notificationId, dispatchId);
    const r = this.rows[i];
    const alreadyVoided = r.voidedAt !== undefined;
    if (alreadyVoided)
      throw new NotificationDispatchError(
        409,
        "NOTIFICATION_CONFLICT",
        "dispatch_voided",
        "Dispatch is already voided.",
      );
    const next = {
      ...r,
      voidedAt: new Date(),
      voidedBy: actorId,
      voidReason: reason,
      updatedAt: new Date(),
    };
    await this.appendEvent(next, this.kindOf(next), "dispatch_voided", actorId);
    this.rows[i] = next;
    return next;
  }
  // Tipo da notificação de um envio já gravado (a carga do evento o exige; não é campo do envio).
  kindOf(row: Pick<NotificationDispatch, "id">): NotificationKind {
    const kind = this.kinds.get(row.id);
    if (!kind) throw new Error("dispatch without notification kind");
    return kind;
  }
  private indexOf(
    tenantId: string,
    processId: string,
    notificationId: string,
    dispatchId: string,
  ): number {
    const i = this.rows.findIndex(
      (r) =>
        r.tenantId === tenantId &&
        r.processId === processId &&
        r.notificationId === notificationId &&
        r.id === dispatchId,
    );
    if (i < 0)
      throw new NotificationDispatchError(
        404,
        "NOTIFICATION_NOT_FOUND",
        "dispatch_not_found",
        "Dispatch not found.",
      );
    return i;
  }
  private async appendEvent(
    row: NotificationDispatch,
    kind: NotificationKind,
    action: DispatchEventAction,
    actorId: string | undefined,
  ): Promise<void> {
    await this.impound.appendEvent({
      tenantId: row.tenantId,
      processId: row.processId,
      event: {
        type: "NOTIFICATION",
        payload: buildDispatchEventPayload(kind, row, action),
        occurredAt: new Date(),
        actorId,
      },
    });
  }
  reset() {
    this.rows.length = 0;
    this.kinds.clear();
  }
}

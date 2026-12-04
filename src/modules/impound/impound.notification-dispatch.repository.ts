import { randomUUID } from "node:crypto";
import {
  NotificationDispatchError,
  type CreateDispatchInput,
  type DispatchResult,
  type NotificationDispatch,
} from "./impound.notification-dispatch.types.js";

export interface NotificationDispatchRepository {
  list(
    tenantId: string,
    processId: string,
    notificationId: string,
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
  create(input: CreateDispatchInput): Promise<NotificationDispatch>;
  recordReturn(
    tenantId: string,
    dispatchId: string,
    returnedAt: Date,
    result: DispatchResult,
    note: string | undefined,
    actorId: string,
  ): Promise<NotificationDispatch>;
  void(
    tenantId: string,
    dispatchId: string,
    reason: string,
    actorId: string,
  ): Promise<NotificationDispatch>;
  reset?(): void;
}

export class InMemoryNotificationDispatchRepository implements NotificationDispatchRepository {
  private readonly rows: NotificationDispatch[] = [];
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
    if (input.clientActionId) {
      const existing = await this.findByClientAction(
        input.tenantId,
        input.clientActionId,
      );
      if (existing) return existing;
    }
    if (
      input.recipientPartyId &&
      this.rows.some(
        (r) =>
          r.tenantId === input.tenantId &&
          r.notificationId === input.notificationId &&
          r.recipientPartyId === input.recipientPartyId &&
          r.recipientRole === input.recipientRole &&
          !r.voidedAt,
      )
    )
      throw new NotificationDispatchError(
        409,
        "NOTIFICATION_CONFLICT",
        "dispatch_open",
        "An open dispatch already exists for this recipient.",
      );
    const now = new Date();
    const row: NotificationDispatch = {
      ...input,
      id: randomUUID(),
      sequence:
        this.rows.filter(
          (r) =>
            r.tenantId === input.tenantId &&
            r.notificationId === input.notificationId,
        ).length + 1,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.push(row);
    return row;
  }
  async recordReturn(
    tenantId: string,
    dispatchId: string,
    returnedAt: Date,
    result: DispatchResult,
    note: string | undefined,
    actorId: string,
  ) {
    const i = this.rows.findIndex(
      (r) => r.tenantId === tenantId && r.id === dispatchId,
    );
    if (i < 0)
      throw new NotificationDispatchError(
        404,
        "NOTIFICATION_NOT_FOUND",
        "dispatch_not_found",
        "Dispatch not found.",
      );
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
    this.rows[i] = next;
    return next;
  }
  async void(
    tenantId: string,
    dispatchId: string,
    reason: string,
    actorId: string,
  ) {
    const i = this.rows.findIndex(
      (r) => r.tenantId === tenantId && r.id === dispatchId,
    );
    if (i < 0)
      throw new NotificationDispatchError(
        404,
        "NOTIFICATION_NOT_FOUND",
        "dispatch_not_found",
        "Dispatch not found.",
      );
    const r = this.rows[i];
    if (r.voidedAt)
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
    this.rows[i] = next;
    return next;
  }
  reset() {
    this.rows.length = 0;
  }
}

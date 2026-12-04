import type { NotificationRecipientAdapter } from "../parties/notification-recipient.adapter.js";
import {
  NotificationDispatchError,
  type DeliverySummary,
  type NotificationDispatch,
  type NotificationLetter,
  type OwnerArSummary,
} from "./impound.notification-dispatch.types.js";
import type { NotificationDispatchRepository } from "./impound.notification-dispatch.repository.js";
import type { NotificationRepository } from "./impound.notifications.repository.js";
import type { NotificationActorContext } from "./impound.notifications.types.js";
import {
  parseArNumber,
  parseDispatchResult,
  parseLabel,
  parseNote,
  parseNotificationChannel,
  parseOptionalUuid,
  parseRequiredUuid,
  parseReturnedAt,
  parseSentAt,
  saoPauloDay,
} from "./impound.notification-dispatch.validators.js";

type Raw = Record<string, unknown>;
export class NotificationDispatchService {
  constructor(
    private readonly dispatches: NotificationDispatchRepository,
    private readonly notifications: NotificationRepository,
    private readonly recipients: NotificationRecipientAdapter,
  ) {}
  async list(
    actor: NotificationActorContext,
    processId: string,
    notificationId: string,
  ) {
    const ids = await this.requireNotification(
      actor,
      processId,
      notificationId,
    );
    return this.dispatches.list(
      actor.tenantId,
      ids.processId,
      ids.notificationId,
    );
  }
  async create(
    actor: NotificationActorContext,
    processId: string,
    notificationId: string,
    body: Raw,
  ): Promise<{ dispatch: NotificationDispatch; replayed: boolean }> {
    const ids = await this.requireIssued(actor, processId, notificationId);
    const schedule = await this.notifications.loadScheduleContext(actor.tenantId, ids.processId);
    if (ids.row.kind === "OWNER_INITIAL" && ["LOTTED", "AUCTIONED", "AUCTION_CLOSED"].includes(schedule?.status ?? ""))
      throw new NotificationDispatchError(409, "NOTIFICATION_CONFLICT", "process_in_auction", "Owner notification cannot receive a new dispatch after auction starts.");
    const clientActionId = parseOptionalUuid(
      body.client_action_id ?? body.clientActionId,
      "clientActionId",
    );
    if (clientActionId) {
      const existing = await this.dispatches.findByClientAction(
        actor.tenantId,
        clientActionId,
      );
      if (existing) {
        if (
          existing.processId !== ids.processId ||
          existing.notificationId !== ids.notificationId
        )
          throw new NotificationDispatchError(
            409,
            "NOTIFICATION_CONFLICT",
            "client_action_conflict",
            "clientActionId belongs to another dispatch.",
          );
        return { dispatch: existing, replayed: true };
      }
    }
    const roleId = parseOptionalUuid(
      body.recipient_role_id ?? body.recipientRoleId,
      "recipientRoleId",
    );
    const contactId = parseOptionalUuid(
      body.recipient_contact_id ?? body.recipientContactId,
      "recipientContactId",
    );
    const label = parseLabel(body.recipient_label ?? body.recipientLabel);
    const legacyLabel = parseLabel(body.recipient_ref_override);
    if (roleId && label)
      throw new NotificationDispatchError(
        400,
        "NOTIFICATION_INVALID",
        "recipient_conflict",
        "Use either recipientRoleId or recipientLabel.",
      );
    let resolved;
    if (roleId) {
      resolved = await this.recipients.resolve(
        actor.tenantId,
        ids.processId,
        roleId,
        contactId,
      );
      if (!resolved)
        throw new NotificationDispatchError(
          404,
          "NOTIFICATION_NOT_FOUND",
          "recipient_role_not_found",
          "Recipient role was not found.",
        );
      if (contactId && !resolved.hasAddress)
        throw new NotificationDispatchError(
          422,
          "NOTIFICATION_INVALID",
          "recipient_contact_mismatch",
          "The contact does not belong to this recipient.",
        );
    }
    const channel = parseNotificationChannel(body.channel);
    if (channel === "POSTAL" && resolved && !resolved.hasAddress)
      throw new NotificationDispatchError(
        422,
        "NOTIFICATION_INVALID",
        "recipient_without_address",
        "Postal dispatch requires an address.",
      );
    const dispatch = await this.dispatches.create({
      tenantId: actor.tenantId,
      processId: ids.processId,
      notificationId: ids.notificationId,
      channel,
      recipientPartyId: resolved?.partyId,
      recipientRole: resolved?.role,
      recipientContactId: resolved?.contactId,
      recipientLabel: legacyLabel ?? resolved?.maskedLabel ?? label,
      addressIsCurrent: resolved?.addressIsCurrent,
      arNumber: parseArNumber(body.ar_number ?? body.arNumber),
      sentAt: parseSentAt(body.sent_at ?? body.sentAt),
      clientActionId,
      createdBy: actor.userId,
    });
    return { dispatch, replayed: false };
  }
  async recordReturn(
    actor: NotificationActorContext,
    processId: string,
    notificationId: string,
    dispatchId: string,
    body: Raw,
  ) {
    const ids = await this.requireNotification(
      actor,
      processId,
      notificationId,
    );
    const normalizedDispatch = parseRequiredUuid(dispatchId, "dispatchId");
    const existing = await this.dispatches.find(
      actor.tenantId,
      ids.processId,
      ids.notificationId,
      normalizedDispatch,
    );
    if (!existing)
      throw new NotificationDispatchError(
        404,
        "NOTIFICATION_NOT_FOUND",
        "dispatch_not_found",
        "Dispatch not found.",
      );
    const returnedAt = parseReturnedAt(body.returned_at ?? body.returnedAt);
    if (saoPauloDay(returnedAt) < saoPauloDay(existing.sentAt))
      throw new NotificationDispatchError(
        422,
        "NOTIFICATION_INVALID",
        "return_before_sent",
        "Return day cannot precede sent day.",
      );
    const result = parseDispatchResult(body.result);
    const note = parseNote(body.note);
    if (result === "OTHER" && !note)
      throw new NotificationDispatchError(
        400,
        "NOTIFICATION_INVALID",
        "other_note_required",
        "OTHER requires a note.",
      );
    return this.dispatches.recordReturn(
      actor.tenantId,
      normalizedDispatch,
      returnedAt,
      result,
      note,
      actor.userId,
    );
  }
  async void(
    actor: NotificationActorContext,
    processId: string,
    notificationId: string,
    dispatchId: string,
    body: Raw,
  ) {
    const ids = await this.requireNotification(actor, processId, notificationId);
    const id = parseRequiredUuid(dispatchId, "dispatchId");
    if (!(await this.dispatches.find(actor.tenantId, ids.processId, ids.notificationId, id)))
      throw new NotificationDispatchError(404, "NOTIFICATION_NOT_FOUND", "dispatch_not_found", "Dispatch not found.");
    const reason = parseNote(body.reason);
    if (!reason)
      throw new NotificationDispatchError(
        400,
        "NOTIFICATION_INVALID",
        "reason_required",
        "reason is required.",
      );
    return this.dispatches.void(actor.tenantId, id, reason, actor.userId);
  }
  async letter(
    actor: NotificationActorContext,
    processId: string,
    notificationId: string,
    body: Raw,
    canReadPersonal: boolean,
  ): Promise<NotificationLetter> {
    const ids = await this.requireNotification(
      actor,
      processId,
      notificationId,
    );
    const dispatchId = parseOptionalUuid(
      body.dispatch_id ?? body.dispatchId,
      "dispatchId",
    );
    const roleId = parseOptionalUuid(
      body.recipient_role_id ?? body.recipientRoleId,
      "recipientRoleId",
    );
    let source: "dispatch" | "preview";
    let selectedRole: string | undefined;
    let selectedContact: string | undefined;
    let label: string | undefined;
    if (dispatchId) {
      source = "dispatch";
      const dispatch = await this.dispatches.find(
        actor.tenantId,
        ids.processId,
        ids.notificationId,
        dispatchId,
      );
      if (!dispatch)
        throw new NotificationDispatchError(
          404,
          "NOTIFICATION_NOT_FOUND",
          "dispatch_not_found",
          "Dispatch not found.",
        );
      if (!dispatch.recipientPartyId || !dispatch.recipientRole)
        throw new NotificationDispatchError(
          422,
          "NOTIFICATION_INVALID",
          "dispatch_without_recipient",
          "Dispatch has no person recipient.",
        );
      selectedRole = await this.findRoleId(
        actor.tenantId,
        ids.processId,
        dispatch.recipientPartyId,
        dispatch.recipientRole,
      );
      selectedContact = dispatch.recipientContactId;
      label = dispatch.recipientLabel;
    } else {
      source = "preview";
      if (!roleId)
        throw new NotificationDispatchError(
          400,
          "NOTIFICATION_INVALID",
          "required_field",
          "dispatchId or recipientRoleId is required.",
        );
      const resolved = await this.recipients.resolve(
        actor.tenantId,
        ids.processId,
        roleId,
        parseOptionalUuid(
          body.recipient_contact_id ?? body.recipientContactId,
          "recipientContactId",
        ),
      );
      if (!resolved)
        throw new NotificationDispatchError(
          404,
          "NOTIFICATION_NOT_FOUND",
          "recipient_role_not_found",
          "Recipient role was not found.",
        );
      selectedRole = roleId;
      selectedContact = resolved.contactId;
      label = resolved.maskedLabel;
    }
    if (!selectedRole)
      throw new NotificationDispatchError(
        404,
        "NOTIFICATION_NOT_FOUND",
        "recipient_role_not_found",
        "Recipient role was not found.",
      );
    if (!canReadPersonal)
      return {
        source,
        restricted: true,
        restrictedReason: "personal_data_permission_required",
        recipient: {
          label: label ?? "Destinatário",
          hasAddress: Boolean(selectedContact),
          name: null,
          address: null,
        },
      };
    let full;
    try {
      full = await this.recipients.loadLetterRecipient(actor.tenantId, ids.processId, selectedRole, selectedContact, actor.userId);
    } catch {
      throw new NotificationDispatchError(503, "NOTIFICATION_UNAVAILABLE", "recipient_access_log_failed", "Recipient access could not be recorded.");
    }
    if (!full)
      throw new NotificationDispatchError(
        503,
        "NOTIFICATION_UNAVAILABLE",
        "recipient_resolution_unavailable",
        "Recipient data could not be loaded.",
      );
    return {
      source,
      restricted: false,
      recipient: {
        roleLabel: full.roleLabel,
        label: full.maskedLabel,
        hasAddress: Boolean(full.address),
        name: full.name,
        address: full.address,
      },
    };
  }
  async summary(
    tenantId: string,
    processId: string,
    notificationId: string,
  ): Promise<DeliverySummary> {
    const rows = (
      await this.dispatches.list(tenantId, processId, notificationId)
    )
      .filter((r) => !r.voidedAt)
      .sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime());
    const last = rows.at(-1);
    return {
      dispatchCount: rows.length,
      openDispatches: rows.filter((r) => !r.returnedAt).length,
      firstSentAt: rows[0]?.sentAt,
      lastSentAt: last?.sentAt,
      lastReturnedAt: last?.returnedAt,
      lastResult: last?.result,
      returnedUndelivered: Boolean(last?.result && last.result !== "DELIVERED"),
      detailed: rows.length > 0,
    };
  }
  async getOwnerArSummary(
    tenantId: string,
    processId: string,
  ): Promise<OwnerArSummary> {
    const owner = (
      await this.notifications.listNotifications({ tenantId, processId })
    ).find((row) => row.kind === "OWNER_INITIAL");
    if (!owner) return { source: "none" };
    const rows = (await this.dispatches.list(tenantId, processId, owner.id))
      .filter((row) => !row.voidedAt && row.channel === "POSTAL")
      .sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime());
    const last = rows.at(-1);
    if (last)
      return {
        source: "dispatch",
        firstSentAt: rows[0]?.sentAt,
        lastSentAt: last.sentAt,
        lastReturnedAt: last.returnedAt,
        lastResult: last.result,
        arNumber: last.arNumber,
      };
    if (
      owner.status === "ISSUED" &&
      owner.channel === "POSTAL" &&
      owner.issuedAt
    )
      return {
        source: "issue_without_dispatch",
        firstSentAt: owner.issuedAt,
        lastSentAt: owner.issuedAt,
      };
    return { source: "none" };
  }
  private async requireNotification(
    actor: NotificationActorContext,
    processId: string,
    notificationId: string,
  ) {
    const p = parseRequiredUuid(processId, "processId"),
      n = parseRequiredUuid(notificationId, "notificationId");
    const row = await this.notifications.findNotificationById(
      actor.tenantId,
      n,
    );
    if (!row || row.processId !== p)
      throw new NotificationDispatchError(
        404,
        "NOTIFICATION_NOT_FOUND",
        "notification_not_found",
        "Notification not found.",
      );
    return { processId: p, notificationId: n, row };
  }
  private async requireIssued(
    actor: NotificationActorContext,
    p: string,
    n: string,
  ) {
    const ids = await this.requireNotification(actor, p, n);
    if (ids.row.status !== "ISSUED")
      throw new NotificationDispatchError(
        409,
        "NOTIFICATION_CONFLICT",
        "not_issued",
        "Notification must be issued first.",
      );
    return ids;
  }
  private async findRoleId(
    tenantId: string,
    processId: string,
    partyId: string,
    role: string,
  ): Promise<string | undefined> {
    return this.recipients.findRoleId(tenantId, processId, partyId, role);
  }
}

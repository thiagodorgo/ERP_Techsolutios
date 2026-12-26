import type {
  NotificationRecipientAdapter,
  ResolvedNotificationRecipient,
} from "../parties/notification-recipient.adapter.js";
import {
  NotificationDispatchError,
  type DeliverySummary,
  type LetterAuthoritySealPort,
  type LetterIssuer,
  type LetterIssuerBranch,
  type LetterIssuerPort,
  type LetterLegalPartyPort,
  type NotificationDispatch,
  type NotificationLetter,
  type OwnerArSummary,
} from "./impound.notification-dispatch.types.js";
import { LetterCadastrosError } from "../letter-cadastros/letter-cadastros.types.js";
import type { Party } from "../parties/party.types.js";
import {
  canAccessScopedResource,
  resolveEffectiveActorAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import {
  dispatchesInOrder,
  summarizeDelivery,
  summarizeDeliveryByNotification,
} from "./impound.notification-dispatch.js";
import type { NotificationDispatchRepository } from "./impound.notification-dispatch.repository.js";
import type { NotificationRepository } from "./impound.notifications.repository.js";
import type {
  FirstDispatchInput,
  NotificationActorContext,
  NotificationChannel,
} from "./impound.notifications.types.js";
import { NotificationError } from "./impound.notifications.types.js";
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
const DELIVERY_OR_ATTEMPT_CHANNELS: readonly NotificationChannel[] = ["POSTAL", "SNE"];

function dispatchArNumber(channel: NotificationChannel, value: unknown): string | undefined {
  const arNumber = parseArNumber(value);
  if (channel !== "PHONE_MESSAGE") return arNumber;
  if (arNumber)
    throw new NotificationDispatchError(
      400,
      "NOTIFICATION_INVALID",
      "ar_not_allowed",
      "PHONE_MESSAGE does not accept an AR number.",
    );
  return undefined;
}

function dispatchSentAt(channel: NotificationChannel, value: unknown): Date {
  if (channel === "PHONE_MESSAGE" && (value === undefined || value === null || value === ""))
    throw new NotificationDispatchError(
      400,
      "NOTIFICATION_INVALID",
      "required_field",
      "sentAt is required for PHONE_MESSAGE.",
    );
  return parseSentAt(value);
}

export class NotificationDispatchService {
  constructor(
    private readonly dispatches: NotificationDispatchRepository,
    private readonly notifications: NotificationRepository,
    private readonly recipients: NotificationRecipientAdapter,
    // B-LEG-M08-05 (E4.22 A5, R2.1) — portas da carta: filial emissora do pátio do processo e sede da organização.
    private readonly issuers?: LetterIssuerPort,
    private readonly parties?: LetterLegalPartyPort,
    // G1 (verificação iso982, emenda 19/12 "Pátio e organização") — o MESMO leitor de escopo do dossiê
    // (`ImpoundService.getWithScope`). B-SEG-RECORTE-PATIO F07a: ausente ⇒ 503 `scope_reader_unavailable` em toda
    // porta com ator (só os resumos internos, sem ator, seguem sem leitor).
    private readonly scopeReader?: UserAccessScopeReader,
    private readonly seals?: LetterAuthoritySealPort,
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
    return this.withCurrentAddress(
      actor.tenantId,
      await this.dispatches.list(actor.tenantId, ids.processId, ids.notificationId),
    );
  }
  // B-LEG-M08-05 (E4.1 F9) — `addressIsCurrent` é calculado NA LEITURA: o contato gravado no envio é, hoje, o
  // endereço vigente da pessoa? Não é coluna nem retrato do dia do envio. Uma leitura de pessoas para a lista inteira.
  private async withCurrentAddress(
    tenantId: string,
    rows: readonly NotificationDispatch[],
  ): Promise<readonly NotificationDispatch[]> {
    const partyIds = rows.flatMap((row) => (row.recipientPartyId && row.recipientContactId ? [row.recipientPartyId] : []));
    const current = partyIds.length > 0 ? await this.recipients.currentAddressContactIds(tenantId, partyIds) : new Map<string, string>();
    return rows.map((row) => ({
      ...row,
      addressIsCurrent: Boolean(row.recipientContactId) && current.get(row.recipientPartyId ?? "") === row.recipientContactId,
    }));
  }
  private async oneWithCurrentAddress(tenantId: string, row: NotificationDispatch): Promise<NotificationDispatch> {
    return (await this.withCurrentAddress(tenantId, [row]))[0]!;
  }
  async create(
    actor: NotificationActorContext,
    processId: string,
    notificationId: string,
    body: Raw,
  ): Promise<{ dispatch: NotificationDispatch; replayed: boolean }> {
    const ids = await this.requireIssued(actor, processId, notificationId);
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
        return { dispatch: await this.oneWithCurrentAddress(actor.tenantId, existing), replayed: true };
      }
    }
    const schedule = await this.notifications.loadScheduleContext(actor.tenantId, ids.processId);
    if (ids.row.kind === "OWNER_INITIAL" && ["LOTTED", "AUCTIONED", "AUCTION_CLOSED"].includes(schedule?.status ?? ""))
      throw new NotificationDispatchError(409, "NOTIFICATION_CONFLICT", "process_in_auction", "Owner notification cannot receive a new dispatch after auction starts.");
    const recipient = await this.resolveRecipientFields(actor, ids.processId, body);
    const channel = parseNotificationChannel(body.channel);
    assertPostalAddress(channel, recipient.resolved);
    const dispatch = await this.dispatches.create({
      tenantId: actor.tenantId,
      processId: ids.processId,
      notificationId: ids.notificationId,
      notificationKind: ids.row.kind,
      channel,
      recipientPartyId: recipient.resolved?.partyId,
      recipientRole: recipient.resolved?.role,
      recipientContactId: recipient.resolved?.contactId,
      recipientLabel: recipient.recipientLabel,
      arNumber: dispatchArNumber(channel, body.ar_number ?? body.arNumber),
      sentAt: dispatchSentAt(channel, body.sent_at ?? body.sentAt),
      clientActionId,
      createdBy: actor.userId,
    });
    return { dispatch: await this.oneWithCurrentAddress(actor.tenantId, dispatch), replayed: false };
  }
  // B-LEG-M08-05 (E1.5, estudo §4.1) — valida e resolve o envio nº 1 da EMISSÃO sem gravar nada. Roda ANTES de
  // `repository.issue`: qualquer recusa (papel, rótulo, contato, endereço, AR, client_action_id) sai daqui com a
  // notificação ainda DUE. Não exige ISSUED e não aplica `process_in_auction` (§3.2 regra 4: a emissão não muda de
  // regra). O envio em si nasce no repositório, na mesma transação da emissão.
  async prepareFirstDispatch(
    actor: NotificationActorContext,
    processId: string,
    notificationId: string,
    body: Raw,
    channel: NotificationChannel,
    sentAt: Date,
  ): Promise<FirstDispatchInput> {
    this.requireScopeReader();
    // G1 — processo fora do pátio do ator: o mesmo 404 de processo inexistente na emissão, antes de qualquer leitura.
    if (!(await this.canAccessProcess(actor, processId)))
      throw new NotificationError(404, "NOTIFICATION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    // §3.2 regra 7: o envio nº 1 nasce com sent_at = issued_at, que nunca está no futuro.
    parseSentAt(sentAt.toISOString());
    const clientActionId = parseOptionalUuid(
      body.client_action_id ?? body.clientActionId,
      "clientActionId",
    );
    if (clientActionId) {
      const existing = await this.dispatches.findByClientAction(
        actor.tenantId,
        clientActionId,
      );
      // A chave de outro envio é conflito. A da própria notificação (reenvio do mesmo clique) segue: a emissão
      // já confirmada responde 409 not_due no repositório. Se a corrida furar esta leitura, o índice único derruba
      // a transação inteira e a notificação continua DUE.
      if (existing && existing.notificationId !== notificationId)
        throw new NotificationDispatchError(
          409,
          "NOTIFICATION_CONFLICT",
          "client_action_conflict",
          "clientActionId belongs to another dispatch.",
        );
    }
    const recipient = await this.resolveRecipientFields(actor, processId, body);
    assertPostalAddress(channel, recipient.resolved);
    return {
      recipientPartyId: recipient.resolved?.partyId,
      recipientRole: recipient.resolved?.role,
      recipientContactId: recipient.resolved?.contactId,
      recipientLabel: recipient.recipientLabel,
      arNumber: dispatchArNumber(channel, body.ar_number ?? body.arNumber),
      clientActionId,
      createdBy: actor.userId,
    };
  }
  // Validação e resolução do destinatário, comum ao novo envio e ao envio nº 1 da emissão.
  private async resolveRecipientFields(
    actor: NotificationActorContext,
    processId: string,
    body: Raw,
  ): Promise<{ resolved?: ResolvedNotificationRecipient; recipientLabel?: string }> {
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
    let resolved: ResolvedNotificationRecipient | undefined;
    if (roleId) {
      resolved = await this.recipients.resolve(
        actor.tenantId,
        processId,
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
    return {
      resolved,
      recipientLabel: legacyLabel ?? resolved?.maskedLabel ?? label,
    };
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
    if (existing.channel === "PHONE_MESSAGE")
      throw new NotificationDispatchError(
        422,
        "NOTIFICATION_INVALID",
        "channel_has_no_ar_return",
        "PHONE_MESSAGE does not have an AR return.",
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
    return this.oneWithCurrentAddress(
      actor.tenantId,
      await this.dispatches.recordReturn(
        actor.tenantId,
        ids.processId,
        ids.notificationId,
        normalizedDispatch,
        returnedAt,
        result,
        note,
        actor.userId,
      ),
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
    return this.oneWithCurrentAddress(
      actor.tenantId,
      await this.dispatches.void(actor.tenantId, ids.processId, ids.notificationId, id, reason, actor.userId),
    );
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
      const requestedContactId = parseOptionalUuid(
        body.recipient_contact_id ?? body.recipientContactId,
        "recipientContactId",
      );
      const resolved = await this.recipients.resolve(
        actor.tenantId,
        ids.processId,
        roleId,
        requestedContactId,
      );
      if (!resolved)
        throw new NotificationDispatchError(
          404,
          "NOTIFICATION_NOT_FOUND",
          "recipient_role_not_found",
          "Recipient role was not found.",
        );
      this.assertLetterRecipientContact(requestedContactId, resolved);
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
    if (!this.issuers || !this.parties)
      throw new NotificationDispatchError(
        503,
        "NOTIFICATION_UNAVAILABLE",
        "letter_issuer_unavailable",
        "Letter issuer data could not be loaded.",
      );
    // A filial emissora é a do pátio do processo, lida pelo tenant do ATOR (nunca do cliente). Sem filial, os
    // campos dela saem nulos: a carta não inventa emissor.
    const branch = await this.issuers.loadForProcess(actor.tenantId, ids.processId);
    // Rodapé de sede (R2.1): a pessoa jurídica da organização do ator; sem ela, rótulos com valor vazio.
    const legal = await this.parties.findLegalParty(actor.tenantId, { type: "ORGANIZATION" });
    const issuer = letterIssuer(branch, legal);
    const seal = await this.selectSeal(actor, ids.processId, body.seal_role_title ?? body.sealRoleTitle);
    const marks = {
      primaryLogoAvailable: Boolean(branch?.logoAttachmentId),
      authoritySeal: seal?.attachmentId ? { attachmentId: seal.attachmentId, roleTitle: seal.roleTitle ?? null } : undefined,
    };

    if (!canReadPersonal)
      return {
        deliveryMode: "MANUAL",
        source,
        restricted: true,
        restrictedReason: "personal_data_permission_required",
        recipient: {
          label: label ?? "Destinatário",
          hasAddress: Boolean(selectedContact),
          name: null,
          address: null,
          documentType: null,
          documentNumber: null,
          phone: null,
        },
        buyer: null,
        issuer,
        marks,
      };
    // A p.1 é do proprietário e a p.2 do comprador, pelos papéis ATIVOS do mesmo processo e tenant (E4.22 A4,
    // R2.2: vale também para envio a condutor, procurador ou pagador). O contato do envio só vale na página da
    // própria destinatária; na outra, o endereço vigente da pessoa (R1.2).
    const roles = await this.recipients.listProcessRoles(actor.tenantId, ids.processId);
    const owners = roles.filter(({ id, role, endedAt }) => role === "OWNER" && !endedAt);
    const buyers = roles.filter(({ role, endedAt }) => role === "BUYER" && !endedAt);
    if (owners.length > 1 || buyers.length > 1)
      throw new NotificationDispatchError(
        409,
        "NOTIFICATION_CONFLICT",
        "letter_role_ambiguous",
        "More than one active owner or buyer in the process.",
      );
    const owner = owners[0];
    const buyer = buyers[0];
    const contactFor = (roleIdOfPage: string) =>
      roleIdOfPage === selectedRole ? selectedContact : undefined;
    let ownerPerson;
    let buyerPerson;
    try {
      ownerPerson = owner
        ? await this.recipients.loadLetterRecipient(actor.tenantId, ids.processId, owner.id, contactFor(owner.id), actor.userId, { withPhone: true })
        : undefined;
      buyerPerson = buyer
        ? await this.recipients.loadLetterRecipient(actor.tenantId, ids.processId, buyer.id, contactFor(buyer.id), actor.userId, { withPhone: false })
        : undefined;
    } catch {
      throw new NotificationDispatchError(503, "NOTIFICATION_UNAVAILABLE", "recipient_access_log_failed", "Recipient access could not be recorded.");
    }
    if ((owner && !ownerPerson) || (buyer && !buyerPerson))
      throw new NotificationDispatchError(
        503,
        "NOTIFICATION_UNAVAILABLE",
        "recipient_resolution_unavailable",
        "Recipient data could not be loaded.",
      );
    return {
      deliveryMode: "MANUAL",
      source,
      restricted: false,
      recipient: {
        roleLabel: ownerPerson?.roleLabel ?? "Proprietário",
        label: label ?? "Destinatário",
        hasAddress: Boolean(ownerPerson?.address),
        name: ownerPerson?.name ?? null,
        address: ownerPerson?.address ?? null,
        documentType: ownerPerson?.documentType ?? null,
        documentNumber: ownerPerson?.documentNumber ?? null,
        phone: ownerPerson?.phone ?? null,
      },
      buyer: buyerPerson
        ? {
            roleLabel: buyerPerson.roleLabel,
            name: buyerPerson.name,
            address: buyerPerson.address,
            documentType: buyerPerson.documentType,
            documentNumber: buyerPerson.documentNumber,
            ...("phone" in buyerPerson ? { phone: buyerPerson.phone } : {}),
          }
        : null,
      issuer,
      marks,
    };
  }

  private assertLetterRecipientContact(contactId: string | undefined, resolved: ResolvedNotificationRecipient): void {
    if (contactId && !resolved.hasAddress) {
      throw new NotificationDispatchError(422, "NOTIFICATION_INVALID", "recipient_contact_mismatch", "The contact does not belong to this recipient.");
    }
  }
  async summary(
    tenantId: string,
    processId: string,
    notificationId: string,
  ): Promise<DeliverySummary> {
    return summarizeDelivery(
      (await this.dispatches.list(tenantId, processId, notificationId)).filter((row) => row.channel !== "PHONE_MESSAGE"),
    );
  }
  // E4.5 — o resumo de entrega de VÁRIAS notificações numa leitura só (a página inteira da trilha ou a lista do
  // processo), em vez de uma transação por item.
  async summaries(
    tenantId: string,
    notificationIds: readonly string[],
  ): Promise<ReadonlyMap<string, DeliverySummary>> {
    if (notificationIds.length === 0) return new Map();
    return summarizeDeliveryByNotification(
      notificationIds,
      (await this.dispatches.listByNotifications(tenantId, notificationIds)).filter((row) => row.channel !== "PHONE_MESSAGE"),
    );
  }
  async getOwnerArSummary(
    tenantId: string,
    processId: string,
  ): Promise<OwnerArSummary> {
    const owner = (
      await this.notifications.listNotifications({ tenantId, processId })
    ).find((row) => row.kind === "OWNER_INITIAL");
    if (!owner) return { source: "none" };
    const rows = dispatchesInOrder(
      (await this.dispatches.list(tenantId, processId, owner.id)).filter(
        (row) => !row.voidedAt && DELIVERY_OR_ATTEMPT_CHANNELS.includes(row.channel),
      ),
    );
    const last = rows.at(-1);
    if (last) {
      const eligibleReturns = rows.filter(
        (row) => Boolean(row.arNumber && row.returnedAt && row.result),
      );
      const deliveryOrAttemptAt = eligibleReturns.at(-1)?.returnedAt;
      return {
        source: "dispatch",
        firstSentAt: rows[0]?.sentAt,
        lastSentAt: last.sentAt,
        lastReturnedAt: last.returnedAt,
        lastResult: last.result,
        arNumber: last.arNumber,
        deliveryOrAttemptAt,
      };
    }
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
  async letterSealImage(actor: NotificationActorContext, processId: string, notificationId: string, query: Raw) {
    const ids = await this.requireNotification(actor, processId, notificationId);
    const expectedAttachmentId = parseRequiredUuid(query.seal_attachment_id, "seal_attachment_id");
    const seal = await this.selectSeal(actor, ids.processId, query.seal_role_title);
    if (!this.seals || !seal || seal.attachmentId !== expectedAttachmentId) {
      throw new NotificationDispatchError(404, "NOTIFICATION_NOT_FOUND", "seal_attachment_not_found", "Imagem do selo não encontrada para esta carta.");
    }
    return this.seals.downloadAuthoritySeal(actor.tenantId, seal.id, expectedAttachmentId);
  }

  private async selectSeal(actor: NotificationActorContext, processId: string, sealRole: unknown) {
    if (sealRole !== undefined && (typeof sealRole !== "string" || !sealRole.trim() || sealRole.trim().length > 200)) {
      throw new NotificationDispatchError(422, "NOTIFICATION_INVALID", "invalid_seal_role", "Informe o papel do selo com até 200 caracteres.");
    }
    const roleTitle = typeof sealRole === "string" ? sealRole.trim() : undefined;
    try {
      const seal = await this.seals?.loadAuthoritySeal(actor.tenantId, processId, new Date(), roleTitle);
      if (roleTitle && !seal) {
        throw new NotificationDispatchError(422, "NOTIFICATION_INVALID", "seal_role_unavailable", "Não há selo disponível para o papel informado.");
      }
      return seal;
    } catch (error) {
      if (error instanceof LetterCadastrosError && error.reason === "seal_selection_required") {
        throw new NotificationDispatchError(409, "NOTIFICATION_CONFLICT", error.reason, error.message);
      }
      throw error;
    }
  }

  private async requireNotification(
    actor: NotificationActorContext,
    processId: string,
    notificationId: string,
  ) {
    this.requireScopeReader();
    const p = parseRequiredUuid(processId, "processId"),
      n = parseRequiredUuid(notificationId, "notificationId");
    const row = await this.notifications.findNotificationById(
      actor.tenantId,
      n,
    );
    // G1 — fora do pátio do ator ⇒ o MESMO 404 da notificação inexistente (listar, criar, retorno, anular, carta).
    if (!row || row.processId !== p || !(await this.canAccessProcess(actor, p)))
      throw new NotificationDispatchError(
        404,
        "NOTIFICATION_NOT_FOUND",
        "notification_not_found",
        "Notification not found.",
      );
    return { processId: p, notificationId: n, row };
  }
  // B-SEG-RECORTE-PATIO F07a — sem leitor não se sabe o alcance do ator: 503 antes de qualquer leitura.
  private requireScopeReader(): UserAccessScopeReader {
    if (!this.scopeReader) throw scopeReaderUnavailable();
    return this.scopeReader;
  }
  // G1 — recorte de pátio/autoridade do processo com o predicado do dossiê (`canAccessScopedResource`).
  private async canAccessProcess(actor: NotificationActorContext, processId: string): Promise<boolean> {
    const scope = await resolveEffectiveActorAccessScope(this.requireScopeReader(), { userId: actor.userId, tenantId: actor.tenantId });
    if (scope.organizationWide) return true;
    const location = await this.notifications.loadProcessLocation(actor.tenantId, processId);
    return Boolean(location) && canAccessScopedResource(scope, { yardId: location?.yardId, authorityId: location?.authorityId });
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
export function scopeReaderUnavailable(): NotificationError {
  return new NotificationError(503, "SCOPE_READER_UNAVAILABLE", "scope_reader_unavailable", "Access scope reader is unavailable.");
}
function assertPostalAddress(
  channel: NotificationChannel,
  resolved: ResolvedNotificationRecipient | undefined,
): void {
  if (channel === "POSTAL" && resolved && !resolved.hasAddress)
    throw new NotificationDispatchError(
      422,
      "NOTIFICATION_INVALID",
      "recipient_without_address",
      "Postal dispatch requires an address.",
    );
}

// Endereço em uma linha, na ordem do molde: logradouro, número - complemento - bairro - cidade-UF - CEP.
function addressLine(parts: {
  readonly street?: string | null;
  readonly number?: string | null;
  readonly complement?: string | null;
  readonly district?: string | null;
  readonly city?: string | null;
  readonly state?: string | null;
  readonly postalCode?: string | null;
}): string {
  const text = (value?: string | null) => value?.trim() ?? "";
  let line = text(parts.street);
  if (text(parts.number)) line += `, ${text(parts.number)}`;
  for (const value of [parts.complement, parts.district, parts.city])
    if (text(value)) line += ` - ${text(value)}`;
  if (text(parts.state)) line += `-${text(parts.state)}`;
  if (text(parts.postalCode)) line += ` - CEP: ${text(parts.postalCode)}`;
  return line;
}
function letterIssuer(
  branch: LetterIssuerBranch | undefined,
  legal: Party | undefined,
): LetterIssuer {
  const current = (kind: "ADDRESS" | "PHONE" | "EMAIL") =>
    legal?.contacts.find((contact) => contact.isCurrent && contact.kind === kind);
  const seat = current("ADDRESS");
  const branchAddress = branch ? addressLine({ ...branch }) : "";
  return {
    organizationName: branch ? branch.tradeName?.trim() || branch.name : null,
    branchCity: branch?.city?.trim() || null,
    branchAddress: branchAddress || null,
    branchPhone: branch?.phone?.trim() || null,
    branchEmail: branch?.companyEmail?.trim() || null,
    footer: {
      address: seat
        ? addressLine({ ...seat, district: seat.neighborhood })
        : "",
      phone: current("PHONE")?.phone?.trim() ?? "",
      email: current("EMAIL")?.email?.trim() ?? "",
    },
  };
}

import type { PartyRepository } from "./party.repository.js";
import type { ProcessPartyRoleRepository } from "./process-party.repository.js";
import type { LetterAddress } from "../impound/impound.notification-dispatch.types.js";

export type ResolvedNotificationRecipient = {
  readonly partyId: string;
  readonly role: string;
  readonly roleLabel: string;
  readonly contactId?: string;
  readonly maskedLabel: string;
  readonly hasAddress: boolean;
  readonly addressIsCurrent: boolean;
};
export type LetterRecipient = ResolvedNotificationRecipient & {
  readonly name: string;
  readonly address: LetterAddress | null;
};

const ROLE_LABELS: Record<string, string> = {
  OWNER: "Proprietário",
  BUYER: "Comprador",
  DRIVER: "Condutor",
  ATTORNEY: "Procurador",
  PAYER: "Pagador",
};
export function maskName(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .map((part, index) =>
      index === 0 ? `${part[0] ?? ""}.` : `${part[0] ?? ""}.`,
    )
    .join(" ");
}

export class NotificationRecipientAdapter {
  constructor(
    private readonly roles: ProcessPartyRoleRepository,
    private readonly parties: PartyRepository,
  ) {}
  async resolve(
    tenantId: string,
    processId: string,
    roleId: string,
    contactId?: string,
  ): Promise<ResolvedNotificationRecipient | undefined> {
    const role = await this.roles.findById(tenantId, roleId);
    if (!role || role.processId !== processId || role.endedAt) return undefined;
    const party = await this.parties.findById(tenantId, role.partyId);
    if (!party) return undefined;
    const selected = contactId
      ? party.contacts.find((c) => c.id === contactId && c.kind === "ADDRESS")
      : party.contacts.find((c) => c.kind === "ADDRESS" && c.isCurrent);
    return {
      partyId: party.id,
      role: role.role,
      roleLabel: ROLE_LABELS[role.role] ?? role.role,
      contactId: selected?.id,
      maskedLabel: `${ROLE_LABELS[role.role] ?? role.role} · ${maskName(party.displayName)}`,
      hasAddress: Boolean(selected),
      addressIsCurrent: Boolean(selected?.isCurrent),
    };
  }
  async findRoleId(
    tenantId: string,
    processId: string,
    partyId: string,
    role: string,
  ): Promise<string | undefined> {
    return (await this.roles.listByProcess(tenantId, processId)).find(
      (item) => item.partyId === partyId && item.role === role,
    )?.id;
  }
  async loadLetterRecipient(
    tenantId: string,
    processId: string,
    roleId: string,
    contactId: string | undefined,
    actorId: string,
  ): Promise<LetterRecipient | undefined> {
    const resolved = await this.resolve(tenantId, processId, roleId, contactId);
    if (!resolved) return undefined;
    const party = await this.parties.findById(tenantId, resolved.partyId);
    if (!party) return undefined;
    const address = resolved.contactId
      ? party.contacts.find((c) => c.id === resolved.contactId)
      : undefined;
    await this.parties.logAccess({
      tenantId,
      partyId: party.id,
      actorId,
      fieldClass: "notification_letter_recipient",
      purpose: "print_notification_letter",
    });
    return {
      ...resolved,
      name: party.displayName,
      address: address
        ? {
            street: address.street ?? "",
            number: address.number,
            complement: address.complement,
            neighborhood: address.neighborhood,
            city: address.city,
            state: address.state,
            postalCode: address.postalCode,
          }
        : null,
    };
  }
}

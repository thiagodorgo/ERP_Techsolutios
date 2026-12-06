import type { PartyRepository } from "./party.repository.js";
import type { Party } from "./party.types.js";
import { isValidCnpj, isValidCpf } from "./party.validators.js";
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
  readonly documentType: "CPF" | "CNPJ" | null;
  readonly documentNumber: string | null;
  /** Presente só quando pedido (`withPhone`): o comprador não tem telefone na carta. */
  readonly phone?: string | null;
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
  // B-LEG-M08-05 (E4.1 F9, §3.3) — o contato de ENDEREÇO vigente de cada pessoa, hoje. Só ids: nenhum dado
  // pessoal sai daqui. Pessoa de outra organização, inexistente ou sem endereço vigente fica fora do mapa.
  async currentAddressContactIds(
    tenantId: string,
    partyIds: readonly string[],
  ): Promise<ReadonlyMap<string, string>> {
    const current = new Map<string, string>();
    for (const partyId of new Set(partyIds)) {
      const party = await this.parties.findById(tenantId, partyId);
      const contact = party?.contacts.find((c) => c.kind === "ADDRESS" && c.isCurrent);
      if (party && contact) current.set(party.id, contact.id);
    }
    return current;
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
  // B-LEG-M08-05 (E4.22 A4, R2.2) — os papéis do processo, sem dado pessoal: o serviço escolhe a pessoa de cada
  // página da carta (OWNER na p.1, BUYER na p.2) pelo papel ATIVO, nunca pelo destinatário do envio.
  async listProcessRoles(
    tenantId: string,
    processId: string,
  ): Promise<readonly LetterProcessRole[]> {
    return (await this.roles.listByProcess(tenantId, processId)).map((item) => ({
      id: item.id,
      role: item.role,
      endedAt: item.endedAt,
    }));
  }
  // B-LEG-M08-05 (E4.21 Q1, E4.22 A3/A4, R1.2) — abre UMA pessoa para a carta e audita o acesso antes de devolver.
  // O endereço é o contato do envio quando a página é da destinatária (contactId); senão, o endereço vigente da
  // própria pessoa (o mesmo critério de `resolve`). CPF/CNPJ só válido e confirmado; telefone só com `withPhone`
  // (o comprador não tem Fone no molde). Nenhum valor vai para o log de acesso.
  async loadLetterRecipient(
    tenantId: string,
    processId: string,
    roleId: string,
    contactId: string | undefined,
    actorId: string,
    options: { readonly withPhone: boolean },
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
      fieldClass: "NOTIFICATION_LETTER_PERSONAL",
      purpose: "print_notification_letter",
    });
    const document = letterDocument(party);
    const phone = options.withPhone
      ? party.contacts.find((c) => c.isCurrent && c.kind === "PHONE")?.phone?.trim() || null
      : undefined;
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
      documentType: document?.type ?? null,
      documentNumber: document?.number ?? null,
      ...(phone === undefined ? {} : { phone }),
    };
  }
}

export type LetterProcessRole = {
  readonly id: string;
  readonly role: string;
  readonly endedAt?: Date;
};

// Só CPF/CNPJ com dígito verificador válido e identidade confirmada (E4.21 Q1); o resto não imprime documento.
function letterDocument(
  party: Party,
): { readonly type: "CPF" | "CNPJ"; readonly number: string } | undefined {
  const key = party.documentKey?.replace(/\D/g, "") ?? "";
  if (party.identityConfidence !== "CONFIRMED") return undefined;
  if (party.documentType === "CPF" && isValidCpf(key))
    return { type: "CPF", number: key.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4") };
  if (party.documentType === "CNPJ" && isValidCnpj(key))
    return { type: "CNPJ", number: key.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5") };
  return undefined;
}

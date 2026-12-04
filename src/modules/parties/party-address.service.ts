import { env } from "../../config/env.js";
import { getMemoryPartyRepositoryForTests } from "./party.service.js";
import type { PartyRepository } from "./party.repository.js";
import { PartyError, type PartyActor, type PartyContact } from "./party.types.js";
import { contacts, optional, required, uuid } from "./party.validators.js";

type Raw = Record<string, unknown>;
const ALLOWED = new Set(["street", "number", "complement", "neighborhood", "city", "state", "postal_code", "ibge_code", "source"]);
type Result = { partyId: string; contactId: string; unchanged: boolean; address: Record<string, string | undefined>; validFrom: string };

export class PartyAddressService {
  constructor(private readonly repository: PartyRepository) {}

  async update(actor: PartyActor, id: string, body: Raw): Promise<Result> {
    for (const key of Object.keys(body)) if (!ALLOWED.has(key)) throw validation(key, `${key} is not allowed.`);
    const partyId = uuid(id, "partyId");
    const party = await this.repository.findById(actor.tenantId, partyId);
    if (!party) throw new PartyError(404, "PARTY_NOT_FOUND", "not_found", "Person was not found.");
    contacts([{ ...body, kind: "ADDRESS", source: body.source ?? "operator" }]);
    const parsed: Omit<PartyContact, "id" | "validFrom" | "validTo" | "isCurrent"> = {
      kind: "ADDRESS", source: optional(body.source, "source") ?? "operator",
      street: required(body.street, "street"), number: optional(body.number, "number"),
      complement: optional(body.complement, "complement"), neighborhood: optional(body.neighborhood, "neighborhood"),
      city: required(body.city, "city"), state: required(body.state, "state"),
      postalCode: optional(body.postal_code, "postal_code"), ibgeCode: optional(body.ibge_code, "ibge_code"),
    };
    const address = {
      street: parsed.street, number: parsed.number, complement: parsed.complement,
      neighborhood: parsed.neighborhood, city: parsed.city, state: parsed.state,
      postalCode: parsed.postalCode, ibgeCode: parsed.ibgeCode,
    };
    const current = party.contacts.find((contact) => contact.kind === "ADDRESS" && contact.isCurrent);
    if (current && sameAddress(current, address)) return response(partyId, current, true);
    const updated = await this.repository.update({ tenantId: actor.tenantId, partyId, contacts: [parsed], updatedBy: actor.userId });
    if (!updated) throw new PartyError(404, "PARTY_NOT_FOUND", "not_found", "Person was not found.");
    const created = updated.contacts.find((contact) => contact.kind === "ADDRESS" && contact.isCurrent);
    if (!created) throw new Error("Current address was not created.");
    return response(partyId, created, false);
  }
}

function clean(value: string | undefined): string { return value?.trim() ?? ""; }
function sameAddress(contact: PartyContact, address: Result["address"]): boolean {
  return ["street", "number", "complement", "neighborhood", "city", "state", "postalCode", "ibgeCode"]
    .every((key) => clean(contact[key as keyof PartyContact] as string | undefined) === clean(address[key]));
}
function response(partyId: string, contact: PartyContact, unchanged: boolean): Result {
  return { partyId, contactId: contact.id, unchanged, address: { street: contact.street, number: contact.number, complement: contact.complement, neighborhood: contact.neighborhood, city: contact.city, state: contact.state, postalCode: contact.postalCode, ibgeCode: contact.ibgeCode }, validFrom: contact.validFrom.toISOString() };
}
function validation(reason: string, message: string): PartyError { return new PartyError(400, "PARTY_VALIDATION_ERROR", reason, message); }

export type PartyAddressServiceResolver = () => Promise<PartyAddressService>;
export async function createDefaultPartyAddressService(): Promise<PartyAddressService> {
  const repository = env.CORE_SAAS_PERSISTENCE === "prisma"
    ? await import("./party-prisma.repository.js").then((module) => module.createPrismaPartyRepository())
    : getMemoryPartyRepositoryForTests();
  return new PartyAddressService(repository);
}

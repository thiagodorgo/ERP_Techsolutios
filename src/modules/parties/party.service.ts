import { env } from "../../config/env.js";
import { BranchError } from "../branches/branch.types.js";
import { InMemoryPartyRepository, type PartyRepository, type ProcessFiltersPreference } from "./party.repository.js";
import type { LegalPartyTarget, Party, PartyActor, PartyContact, PartyDocument, PartyRegistryFilter, PartyRegistryPreference } from "./party.types.js";
import { PartyError } from "./party.types.js";
import { MemoryPartyWriteReceipts, replayPartyResponse, type PartyWriteData, type PartyWriteReplay } from "./party-write-receipt.js";
import { arrays, assertNewPersonComplete, bool, contacts, document, optional, partyKind, required, strings, uuid } from "./party.validators.js";
type Raw=Record<string,unknown>;
type RunPartyWrite = <T>(
  tenantId: string,
  execute: (service: PartyService, replay: PartyWriteReplay) => Promise<T>,
) => Promise<T>;


function registrationMonthRange(value: unknown) {
  const month = optional(value, "month");
  if (month === undefined) return undefined;
  if (!/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new PartyError(400, "PARTY_VALIDATION_ERROR", "month", "month is invalid.");
  }
  const gte = new Date(`${month}-01T00:00:00.000Z`);
  const lt = new Date(gte.getTime());
  lt.setUTCMonth(lt.getUTCMonth() + 1);
  return { gte, lt };
}
export class PartyService {
  constructor(
    private readonly repository: PartyRepository,
    private readonly replay = new MemoryPartyWriteReceipts().run,
    private readonly runWrite?: RunPartyWrite,
    private readonly assertBranchWritable: (actor: PartyActor, branchId: string) => Promise<void> = async (actor, branchId) => {
      const { createDefaultBranchService } = await import("../branches/branch.service.js");
      await (await createDefaultBranchService()).assertWritable(actor, branchId);
    },
  ) {}

  writeResponse<T extends PartyWriteData>(
    actor: PartyActor,
    operation: string,
    body: Raw,
    write: (service: PartyService, payload: Raw) => Promise<(personal: boolean) => T>,
  ): Promise<T> {
    const execute = (service: PartyService, replay: PartyWriteReplay) =>
      replayPartyResponse(actor, operation, body, replay, (payload) => write(service, payload));
    return this.runWrite && body.client_action_id !== undefined
      ? this.runWrite(actor.tenantId, execute)
      : execute(this, this.replay);
  }
  async create(actor:PartyActor,body:Raw, personalResponsePurpose?: "party_create" | "process_party_register"):Promise<Party>{const doc=document(body.document_type??body.documentType,body.document);const rawContacts=contacts(body.contacts);const absenceReason=optional(body.document_absence_reason??body.documentAbsenceReason,"document_absence_reason");assertNewPersonComplete(doc.type,rawContacts,absenceReason);const parsedContacts=rawContacts.map(toContact);const documents=arrays(body.documents,"documents").map((d,i):Omit<PartyDocument,"id">=>({type:required(d.type,`documents.${i}.type`),value:required(d.value,`documents.${i}.value`),issuer:optional(d.issuer,`documents.${i}.issuer`),source:required(d.source,`documents.${i}.source`)}));return this.repository.create({tenantId:actor.tenantId,kind:partyKind(body.kind),displayName:required(body.display_name??body.displayName,"display_name"),tradeName:optional(body.trade_name??body.tradeName,"trade_name"),documentType:doc.type,documentKey:doc.key,documentCountry:optional(body.document_country??body.documentCountry,"document_country"),identityConfidence:doc.type==="NONE"?"PROVISIONAL":"CONFIRMED",isActive:true,notes:[optional(body.notes,"notes"),doc.type==="NONE"?`Sem documento: ${absenceReason}`:undefined].filter(Boolean).join("\n")||undefined,documents,contacts:parsedContacts,kinds:strings(body.kinds,"kinds"),createdBy:actor.userId,updatedBy:actor.userId}, personalResponsePurpose && this.canReadPersonal(actor) ? { actorId: actor.userId, fieldClass: "PERSONAL_DATA", purpose: personalResponsePurpose } : undefined);}
  list(actor:PartyActor,query:Raw){const documentKey=optional(query.document,"document");return this.repository.list({tenantId:actor.tenantId,documentKey,search:optional(query.search,"search")});}
  registry(actor: PartyActor, query: Raw) {
    const filter = registryFilter(query.filter);
    const page = positiveInt(query.page, "page", 1, 100000);
    const pageSize = positiveInt(query.page_size ?? query.pageSize, "page_size", 25, 100);
    return this.repository.registry({
      tenantId: actor.tenantId,
      search: optional(query.search, "search"),
      kind: optional(query.kind, "kind"),
      createdIn: registrationMonthRange(query.month),
      filter,
      page,
      pageSize,
    });
  }
  searchRegistry(actor:PartyActor,body:Raw){rejectExternalScope(body);const search=searchTerm(body.search);const page=positiveInt(body.page,"page",1,100000);const pageSize=positiveInt(body.page_size??body.pageSize,"page_size",25,100);return this.repository.searchRegistry({tenantId:actor.tenantId,search,page,pageSize});}
  getPreference(actor:PartyActor){return this.repository.getRegistryPreference(actor.tenantId,actor.userId);}
  savePreference(actor:PartyActor,body:Raw){const value:PartyRegistryPreference={kind:optional(body.kind,"kind"),filter:body.filter===undefined?undefined:registryFilter(body.filter),pageSize:body.page_size===undefined&&body.pageSize===undefined?undefined:positiveInt(body.page_size??body.pageSize,"page_size",25,100)};return this.repository.saveRegistryPreference(actor.tenantId,actor.userId,value);}
  getProcessFilters(actor:PartyActor){return this.repository.getProcessFilters(actor.tenantId,actor.userId);}
  saveProcessFilters(actor:PartyActor,body:Raw){const raw=body.person_gap??body.personGap;let personGap:ProcessFiltersPreference["personGap"];if(raw===undefined||raw===null||raw===""){personGap=undefined;}else{const value=String(raw);if(value!=="missing_owner"&&value!=="owner_missing_address")throw new PartyError(422,"PARTY_VALIDATION_ERROR","person_gap","person_gap is invalid.");personGap=value;}return this.repository.saveProcessFilters(actor.tenantId,actor.userId,personGap===undefined?{}:{personGap});}
  async get(actor:PartyActor,id:string){const party=await this.repository.findById(actor.tenantId,uuid(id,"partyId"));if(!party)throw new PartyError(404,"PARTY_NOT_FOUND","not_found","Person was not found.");return party;}
  async getPersonal(actor:PartyActor,id:string,purposeValue:unknown){const purpose=required(purposeValue,"purpose");const party=await this.get(actor,id);await this.repository.logAccess({tenantId:actor.tenantId,partyId:party.id,actorId:actor.userId,fieldClass:"PERSONAL_DATA",purpose});return party;}
  async update(actor:PartyActor,id:string,body:Raw, auditPersonalResponse = false){const current=await this.get(actor,id);if(current.identityConfidence==="MERGED"||current.canonicalPartyId)throw new PartyError(409,"PARTY_MERGED","merged_party_read_only","A merged person is read-only; undo the merge first.");if(Array.isArray(body.documents)&&body.documents.length===0&&current.documents.some(d=>!d.validTo))throw new PartyError(422,"PARTY_VALIDATION_ERROR","document_required","documents: informe o documento.");if(Array.isArray(body.contacts)&&body.contacts.length===0&&current.contacts.some(c=>c.isCurrent))throw new PartyError(422,"PARTY_VALIDATION_ERROR","contact_required","contacts: informe o contato.");const documents=body.documents===undefined?undefined:arrays(body.documents,"documents").map((d,i):Omit<PartyDocument,"id"|"validFrom"|"validTo">=>({type:required(d.type,`documents.${i}.type`),value:required(d.value,`documents.${i}.value`),issuer:optional(d.issuer,`documents.${i}.issuer`),source:required(d.source,`documents.${i}.source`)}));const updated=await this.repository.update({tenantId:actor.tenantId,partyId:uuid(id,"partyId"),displayName:body.display_name===undefined&&body.displayName===undefined?undefined:required(body.display_name??body.displayName,"display_name"),tradeName:body.trade_name===undefined&&body.tradeName===undefined?undefined:optional(body.trade_name??body.tradeName,"trade_name"),isActive:bool(body.is_active??body.isActive,"is_active"),notes:body.notes===undefined?undefined:optional(body.notes,"notes"),documents,contacts:body.contacts===undefined?undefined:contacts(body.contacts).map(toContact),kinds:body.kinds===undefined?undefined:strings(body.kinds,"kinds"),updatedBy:actor.userId}, auditPersonalResponse && this.canReadPersonal(actor) ? { actorId: actor.userId, fieldClass: "PERSONAL_DATA", purpose: "party_update" } : undefined);if(!updated)throw new PartyError(404,"PARTY_NOT_FOUND","not_found","Person was not found.");return updated;}
  canReadPersonal(actor:PartyActor){return actor.permissions.includes("parties:read_personal");}
  async createAuthorizedTransporter(actor:PartyActor,body:Raw):Promise<Party>{const contactsValue=contacts(body.contacts);const kinds=new Set(strings(body.kinds,"kinds"));kinds.add("AUTHORIZED_TRANSPORTER");const next={...body,kind:"PERSON",kinds:[...kinds],contacts:contactsValue};const doc=document(body.document_type??body.documentType,body.document);if(doc.type==="NONE")throw new PartyError(400,"PARTY_VALIDATION_ERROR","document","Owner document is required.");const contactKinds=new Set(contactsValue.map(c=>String(c.kind)));if(!contactKinds.has("PHONE")||!contactKinds.has("EMAIL"))throw new PartyError(400,"PARTY_VALIDATION_ERROR","contacts","Phone and email are required.");return this.create(actor,next);}
  listAuthorizedTransporters(actor:PartyActor,query:Raw){return this.repository.list({tenantId:actor.tenantId,kind:"AUTHORIZED_TRANSPORTER",search:optional(query.search,"search")});}
  async linkLegalParty(actor: PartyActor, partyIdValue: string, target: LegalPartyTarget): Promise<Party> {
    if (target.type === "BRANCH") {
      try {
        await this.assertBranchWritable(actor, target.id);
      } catch (error) {
        if (error instanceof BranchError && error.statusCode === 404) throw legalPartyTargetMissing();
        throw error;
      }
    }
    const party = await this.get(actor, partyIdValue);
    assertIssuerParty(party);
    if (!await this.repository.linkLegalParty(actor.tenantId, party.id, target)) throw legalPartyTargetMissing();
    return party;
  }
  async getLegalParty(actor:PartyActor,target:LegalPartyTarget):Promise<Party>{const party=await this.repository.findLegalParty(actor.tenantId,target);if(!party)throw new PartyError(404,"LEGAL_PARTY_NOT_FOUND","not_found","Legal entity was not configured.");return party;}
}
function legalPartyTargetMissing(): PartyError {
  return new PartyError(404, "LEGAL_PARTY_TARGET_NOT_FOUND", "not_found", "Legal entity target was not found.");
}

function assertIssuerParty(party:Party):void{const current=party.contacts.filter(c=>c.isCurrent);const address=current.find(c=>c.kind==="ADDRESS");if(party.kind!=="COMPANY"||party.documentType!=="CNPJ"||!party.documentKey)throw new PartyError(422,"LEGAL_PARTY_INCOMPLETE","company_document","Legal entity requires a company with CNPJ.");if(!address?.street||!address.city||!address.state||!address.postalCode||!address.ibgeCode)throw new PartyError(422,"LEGAL_PARTY_INCOMPLETE","address","Legal entity requires a complete address with CEP and IBGE code.");if(!current.some(c=>c.kind==="PHONE"&&c.phone)||!current.some(c=>c.kind==="EMAIL"&&c.email))throw new PartyError(422,"LEGAL_PARTY_INCOMPLETE","contacts","Legal entity requires phone and email.");}
function registryFilter(value:unknown):PartyRegistryFilter{const filter=value??"all";if(!["all","active","inactive","no_document","no_address","with_process"].includes(String(filter)))throw new PartyError(400,"PARTY_VALIDATION_ERROR","filter","filter is invalid.");return filter as PartyRegistryFilter;}
function positiveInt(value:unknown,field:string,fallback:number,max:number){if(value===undefined)return fallback;const parsed=Number(value);if(!Number.isInteger(parsed)||parsed<1||parsed>max)throw new PartyError(400,"PARTY_VALIDATION_ERROR",field,`${field} is invalid.`);return parsed;}
function searchTerm(value:unknown):string{if(typeof value!=="string")throw new PartyError(400,"PARTY_VALIDATION_ERROR","search","search is required.");const search=value.trim();if(search.length<3||search.length>120)throw new PartyError(400,"PARTY_VALIDATION_ERROR","search","search must contain between 3 and 120 characters.");return search;}
function rejectExternalScope(body:Raw):void{for(const field of ["tenant_id","tenantId","organization_id","organizationId","yard_id","yardId"]){if(Object.hasOwn(body,field))throw new PartyError(400,"PARTY_VALIDATION_ERROR",field,`${field} is not accepted.`);}}
function toContact(raw:Raw):Omit<PartyContact,"id"|"validFrom"|"validTo"|"isCurrent">{return {kind:raw.kind as PartyContact["kind"],source:String(raw.source),street:optional(raw.street,"street"),number:optional(raw.number,"number"),complement:optional(raw.complement,"complement"),neighborhood:optional(raw.neighborhood,"neighborhood"),city:optional(raw.city,"city"),state:optional(raw.state,"state"),postalCode:optional(raw.postal_code??raw.postalCode,"postal_code"),ibgeCode:optional(raw.ibge_code??raw.ibgeCode,"ibge_code"),phone:optional(raw.phone,"phone"),email:optional(raw.email,"email")};}
const memory = new InMemoryPartyRepository();
const receipts = new MemoryPartyWriteReceipts();
let defaultPromise: Promise<PartyService> | undefined;

export function createMemoryPartyService() { return new PartyService(memory, receipts.run); }
export function getMemoryPartyRepositoryForTests() { return memory; }
export function resetPartyRuntimeForTests() { memory.reset(); receipts.reset(); defaultPromise = undefined; }

export async function createDefaultPartyService() {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return createMemoryPartyService();
  defaultPromise ??= import("./party-prisma.repository.js").then((m) => m.createPrismaPartyService());
  return defaultPromise;
}

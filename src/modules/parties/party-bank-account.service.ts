import { env } from "../../config/env.js";
import type { PartyActor } from "./party.types.js";
import { PartyBankAccountError } from "./party-bank-account.types.js";
import { InMemoryPartyBankAccountRepository, type PartyBankAccountRepository } from "./party-bank-account.repository.js";
import { createDefaultPartyService, createMemoryPartyService, type PartyService } from "./party.service.js";

type Raw=Record<string,unknown>;
export class PartyBankAccountService {
  constructor(private readonly repository:PartyBankAccountRepository,private readonly parties:PartyService){}
  async create(actor:PartyActor,partyId:string,body:Raw){const party=await this.parties.get(actor,partyId);if(party.kind!=="COMPANY")throw new PartyBankAccountError(422,"BANK_ACCOUNT_COMPANY_REQUIRED","party_kind","Bank accounts can only be registered for companies.");return this.repository.create({tenantId:actor.tenantId,partyId:party.id,bankCode:digits(body.bank_code??body.bankCode,"bank_code",3,3),agency:digits(body.agency,"agency",1,5),agencyDigit:digits(body.agency_digit??body.agencyDigit,"agency_digit",1,2),account:digits(body.account,"account",1,20),accountDigit:digits(body.account_digit??body.accountDigit,"account_digit",1,2),accountType:accountType(body.account_type??body.accountType),proposedBy:actor.userId});}
  async list(actor:PartyActor,partyId:string){const party=await this.parties.get(actor,partyId);return this.repository.list(actor.tenantId,party.id);}
  async confirm(actor:PartyActor,accountId:string,body:Raw){return this.repository.confirm(actor.tenantId,accountId,actor.userId,required(body.reason,"reason"));}
  listEvents(actor:PartyActor,accountId:string){return this.repository.listEvents(actor.tenantId,accountId);}
}
function required(value:unknown,field:string){if(typeof value!=="string"||!value.trim())throw new PartyBankAccountError(400,"BANK_ACCOUNT_VALIDATION_ERROR",field,`${field} is required.`);return value.trim();}
function digits(value:unknown,field:string,min:number,max:number){const parsed=required(value,field);if(!/^\d+$/.test(parsed)||parsed.length<min||parsed.length>max)throw new PartyBankAccountError(400,"BANK_ACCOUNT_VALIDATION_ERROR",field,`${field} must contain ${min===max?min:`${min} to ${max}`} digits.`);return parsed;}
function accountType(value:unknown):"CHECKING"|"SAVINGS"|"PAYMENT"{if(value!=="CHECKING"&&value!=="SAVINGS"&&value!=="PAYMENT")throw new PartyBankAccountError(400,"BANK_ACCOUNT_VALIDATION_ERROR","account_type","account_type is invalid.");return value;}
const memory=new InMemoryPartyBankAccountRepository();let defaultPromise:Promise<PartyBankAccountService>|undefined;
export function createMemoryPartyBankAccountService(){return new PartyBankAccountService(memory,createMemoryPartyService());}
export function getMemoryPartyBankAccountRepositoryForTests(){return memory;}
export function resetPartyBankAccountRuntimeForTests(){memory.reset();defaultPromise=undefined;}
export async function createDefaultPartyBankAccountService(){if(env.CORE_SAAS_PERSISTENCE!=="prisma")return createMemoryPartyBankAccountService();defaultPromise??=Promise.all([import("./party-bank-account.repository.js").then(m=>m.createPrismaPartyBankAccountRepository()),createDefaultPartyService()]).then(([repository,parties])=>new PartyBankAccountService(repository,parties));return defaultPromise;}

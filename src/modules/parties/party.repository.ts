import { randomUUID } from "node:crypto";
import type { CreatePartyInput, LegalPartyTarget, ListPartiesInput, Party, PartyDataAccess, UpdatePartyInput } from "./party.types.js";
import { PartyError } from "./party.types.js";

export interface PartyRepository { create(input: CreatePartyInput): Promise<Party>; list(input: ListPartiesInput): Promise<readonly Party[]>; findById(tenantId: string, id: string): Promise<Party | undefined>; update(input: UpdatePartyInput): Promise<Party | undefined>; linkLegalParty(tenantId: string, partyId: string, target: LegalPartyTarget): Promise<boolean>; findLegalParty(tenantId: string, target: LegalPartyTarget): Promise<Party | undefined>; logAccess(input: Omit<PartyDataAccess,"id"|"accessedAt">): Promise<PartyDataAccess>; reset?(): void; }
export class InMemoryPartyRepository implements PartyRepository {
  private readonly rows = new Map<string, Party>(); readonly accesses: PartyDataAccess[] = [];
  private readonly legalLinks = new Map<string, string>();
  async create(input: CreatePartyInput): Promise<Party> {
    if (input.documentKey && [...this.rows.values()].some(p=>p.tenantId===input.tenantId&&p.documentType===input.documentType&&p.documentKey===input.documentKey)) throw new PartyError(409,"PARTY_CONFLICT","duplicate_document","A person with this document already exists.");
    const now=new Date(); const row: Party={...input,id:randomUUID(),documents:input.documents.map(d=>({...d,id:randomUUID()})),contacts:input.contacts.map(c=>({...c,id:randomUUID(),validFrom:now,isCurrent:true})),kinds:[...new Set(input.kinds)],createdAt:now,updatedAt:now}; this.rows.set(row.id,row); return row;
  }
  async list(input: ListPartiesInput): Promise<readonly Party[]> { const q=input.search?.toLowerCase(); return [...this.rows.values()].filter(p=>p.tenantId===input.tenantId).filter(p=>!input.documentKey||p.documentKey===input.documentKey).filter(p=>!input.kind||p.kinds.includes(input.kind)).filter(p=>!q||p.displayName.toLowerCase().includes(q)); }
  async findById(tenantId:string,id:string):Promise<Party|undefined>{const p=this.rows.get(id);return p?.tenantId===tenantId?p:undefined;}
  async update(input:UpdatePartyInput):Promise<Party|undefined>{const current=await this.findById(input.tenantId,input.partyId);if(!current)return undefined;const now=new Date();let contacts=current.contacts;if(input.contacts?.length){const kinds=new Set(input.contacts.map(c=>c.kind));contacts=[...contacts.map(c=>c.isCurrent&&kinds.has(c.kind)?{...c,isCurrent:false,validTo:now}:c),...input.contacts.map(c=>({...c,id:randomUUID(),validFrom:now,isCurrent:true}))];}const row={...current,...(input.displayName!==undefined?{displayName:input.displayName}:{}),...(input.tradeName!==undefined?{tradeName:input.tradeName}:{}),...(input.isActive!==undefined?{isActive:input.isActive}:{}),contacts,updatedBy:input.updatedBy,updatedAt:now};this.rows.set(row.id,row);return row;}
  async logAccess(input:Omit<PartyDataAccess,"id"|"accessedAt">):Promise<PartyDataAccess>{const row={...input,id:randomUUID(),accessedAt:new Date()};this.accesses.push(row);return row;}
  async linkLegalParty(tenantId:string,partyId:string,target:LegalPartyTarget):Promise<boolean>{if(!await this.findById(tenantId,partyId))return false;this.legalLinks.set(linkKey(tenantId,target),partyId);return true;}
  async findLegalParty(tenantId:string,target:LegalPartyTarget):Promise<Party|undefined>{const partyId=this.legalLinks.get(linkKey(tenantId,target));return partyId?this.findById(tenantId,partyId):undefined;}
  reset():void{this.rows.clear();this.legalLinks.clear();this.accesses.length=0;}
}
function linkKey(tenantId:string,target:LegalPartyTarget):string{return `${tenantId}:${target.type}:${target.type==="ORGANIZATION"?tenantId:target.id}`;}

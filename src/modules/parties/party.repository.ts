import { randomUUID } from "node:crypto";
import type { CreatePartyInput, LegalPartyTarget, ListPartiesInput, Party, PartyDataAccess, PartyMutationAccess, PartyRegistryInput, PartyRegistryPreference, PartyRegistryResult, PartyRegistrySearchInput, PartyRegistrySearchResult, UpdatePartyInput } from "./party.types.js";
import { PartyAccessLogError, PartyError, partyAccessRetention } from "./party.types.js";

// B-LEG-M08-03b — preferência de filtro de processos (User.ui_preferences.processFilters).
export type ProcessFiltersPreference = { readonly personGap?: "missing_owner" | "owner_missing_address" };

export interface PartyRepository { create(input: CreatePartyInput, access?: PartyMutationAccess): Promise<Party>; list(input: ListPartiesInput): Promise<readonly Party[]>; registry(input: PartyRegistryInput): Promise<PartyRegistryResult>; searchRegistry(input: PartyRegistrySearchInput): Promise<PartyRegistrySearchResult>; findById(tenantId: string, id: string): Promise<Party | undefined>; update(input: UpdatePartyInput, access?: PartyMutationAccess): Promise<Party | undefined>; linkLegalParty(tenantId: string, partyId: string, target: LegalPartyTarget): Promise<boolean>; findLegalParty(tenantId: string, target: LegalPartyTarget): Promise<Party | undefined>; logAccess(input: Omit<PartyDataAccess,"id"|"accessedAt"|"legalBasis"|"retentionUntil">): Promise<PartyDataAccess>; getRegistryPreference(tenantId:string,userId:string):Promise<PartyRegistryPreference>; saveRegistryPreference(tenantId:string,userId:string,value:PartyRegistryPreference):Promise<PartyRegistryPreference>; getProcessFilters(tenantId:string,userId:string):Promise<ProcessFiltersPreference>; saveProcessFilters(tenantId:string,userId:string,value:ProcessFiltersPreference):Promise<ProcessFiltersPreference>; reset?(): void; }
export class InMemoryPartyRepository implements PartyRepository {
  private readonly rows = new Map<string, Party>(); private readonly preferences=new Map<string,PartyRegistryPreference>(); private readonly processFilters=new Map<string,ProcessFiltersPreference>(); private readonly legalLinks = new Map<string, string>(); readonly accesses: PartyDataAccess[] = [];
  async create(input: CreatePartyInput, access?: PartyMutationAccess): Promise<Party> {
    if (input.documentKey && [...this.rows.values()].some(p=>p.tenantId===input.tenantId&&p.documentType===input.documentType&&p.documentKey===input.documentKey)) throw new PartyError(409,"PARTY_CONFLICT","duplicate_document","A person with this document already exists.");
    const now=new Date(); const row: Party={...input,id:randomUUID(),documents:input.documents.map(d=>({...d,id:randomUUID()})),contacts:input.contacts.map(c=>({...c,id:randomUUID(),validFrom:now,isCurrent:true})),kinds:[...new Set(input.kinds)],createdAt:now,updatedAt:now};
    if (access) this.appendAccess({ ...access, tenantId: input.tenantId, partyId: row.id });
    this.rows.set(row.id,row);
    return row;
  }
  async list(input: ListPartiesInput): Promise<readonly Party[]> { const q=input.search?.toLowerCase(); return [...this.rows.values()].filter(p=>p.tenantId===input.tenantId&&!p.canonicalPartyId).filter(p=>!input.documentKey||p.documentKey===input.documentKey).filter(p=>!input.kind||p.kinds.includes(input.kind)).filter(p=>!q||p.displayName.toLowerCase().includes(q)); }
  async registry(input:PartyRegistryInput):Promise<PartyRegistryResult>{const tenant=[...this.rows.values()].filter(p=>p.tenantId===input.tenantId&&!p.canonicalPartyId);const q=input.search?.toLowerCase();const filtered=tenant.filter(p=>!q||p.displayName.toLowerCase().includes(q)||(p.tradeName??"").toLowerCase().includes(q)||(p.documentKey??"").includes(q))
    .filter(p => !input.createdIn || (p.createdAt >= input.createdIn.gte && p.createdAt < input.createdIn.lt))
    .filter(p=>!input.kind||p.kinds.includes(input.kind)).filter(p=>input.filter==="all"||(input.filter==="active"&&p.isActive)||(input.filter==="inactive"&&!p.isActive)||(input.filter==="no_document"&&!p.documentKey)||(input.filter==="no_address"&&!p.contacts.some(c=>c.kind==="ADDRESS"&&c.isCurrent))||(input.filter==="with_process"&&false));const start=(input.page-1)*input.pageSize;const byKind:Record<string,number>={};for(const p of tenant)for(const kind of p.kinds)byKind[kind]=(byKind[kind]??0)+1;const months=new Map<string,number>();for(const p of tenant){const key=p.createdAt.toISOString().slice(0,7);months.set(key,(months.get(key)??0)+1);}return {rows:filtered.slice(start,start+input.pageSize).map(p=>({party:p,processCount:0,activeProcessCount:0})),total:filtered.length,page:input.page,pageSize:input.pageSize,summary:{active:tenant.filter(p=>p.isActive).length,noDocument:tenant.filter(p=>!p.documentKey).length,noAddress:tenant.filter(p=>!p.contacts.some(c=>c.kind==="ADDRESS"&&c.isCurrent)).length,withProcess:0},byKind,registrationsByMonth:[...months].sort(([a],[b])=>a.localeCompare(b)).map(([month,total])=>({month,total}))};}
  async searchRegistry(input:PartyRegistrySearchInput):Promise<PartyRegistrySearchResult>{const q=input.search.toLowerCase();const filtered=[...this.rows.values()].filter(p=>p.tenantId===input.tenantId&&!p.canonicalPartyId).filter(p=>p.displayName.toLowerCase().includes(q)||(p.tradeName??"").toLowerCase().includes(q)||(p.documentKey??"").includes(q)).sort((a,b)=>a.displayName.localeCompare(b.displayName)||a.id.localeCompare(b.id));const start=(input.page-1)*input.pageSize;return {rows:filtered.slice(start,start+input.pageSize).map(p=>({party:p,processCount:0,activeProcessCount:0})),total:filtered.length,page:input.page,pageSize:input.pageSize};}
  async findById(tenantId:string,id:string):Promise<Party|undefined>{const p=this.rows.get(id);return p?.tenantId===tenantId?p:undefined;}
  async update(input:UpdatePartyInput, access?: PartyMutationAccess):Promise<Party|undefined>{const current=await this.findById(input.tenantId,input.partyId);if(!current)return undefined;const now=new Date();let contacts=current.contacts;if(input.contacts?.length){const contactKinds=new Set(input.contacts.map(c=>c.kind));contacts=[...contacts.map(c=>c.isCurrent&&contactKinds.has(c.kind)?{...c,isCurrent:false,validTo:now}:c),...input.contacts.map(c=>({...c,id:randomUUID(),validFrom:now,isCurrent:true}))];}let documents=current.documents;if(input.documents?.length){const documentTypes=new Set(input.documents.map(d=>d.type));documents=[...documents.map(d=>!d.validTo&&documentTypes.has(d.type)?{...d,validTo:now}:d),...input.documents.map(d=>({...d,id:randomUUID(),validFrom:now}))];}const row={...current,...(input.displayName!==undefined?{displayName:input.displayName}:{}),...(input.tradeName!==undefined?{tradeName:input.tradeName}:{}),...(input.isActive!==undefined?{isActive:input.isActive}:{}),...(input.notes!==undefined?{notes:input.notes}:{}),...(input.kinds!==undefined?{kinds:[...new Set(input.kinds)]}:{}),documents,contacts,updatedBy:input.updatedBy,updatedAt:now};
    if (access) this.appendAccess({ ...access, tenantId: input.tenantId, partyId: row.id });
    this.rows.set(row.id,row);
    return row;
  }
  async logAccess(input: Omit<PartyDataAccess, "id" | "accessedAt" | "legalBasis" | "retentionUntil">): Promise<PartyDataAccess> {
    return this.appendAccess(input);
  }
  private appendAccess(input: Omit<PartyDataAccess, "id" | "accessedAt" | "legalBasis" | "retentionUntil">): PartyDataAccess {
    const accessedAt = new Date();
    const row = { ...input, id: randomUUID(), accessedAt, ...partyAccessRetention(accessedAt) };
    try {
      this.accesses.push(row);
    } catch (error) {
      throw new PartyAccessLogError(error);
    }
    return row;
  }
  async getRegistryPreference(tenantId:string,userId:string){return this.preferences.get(`${tenantId}:${userId}`)??{};}
  async saveRegistryPreference(tenantId:string,userId:string,value:PartyRegistryPreference){this.preferences.set(`${tenantId}:${userId}`,value);return value;}
  async getProcessFilters(tenantId:string,userId:string):Promise<ProcessFiltersPreference>{return this.processFilters.get(`${tenantId}:${userId}`)??{};}
  async saveProcessFilters(tenantId:string,userId:string,value:ProcessFiltersPreference):Promise<ProcessFiltersPreference>{this.processFilters.set(`${tenantId}:${userId}`,value);return value;}
  // B-LEG-M08-04 — acesso do repositório de fusão em memória às mesmas linhas (sem cópia paralela).
  rowsOfTenant(tenantId:string):Party[]{return [...this.rows.values()].filter(p=>p.tenantId===tenantId);}
  replaceRow(row:Party):void{if(!this.rows.has(row.id))throw new PartyError(404,"PARTY_NOT_FOUND","not_found","Person was not found.");this.rows.set(row.id,row);}
  async linkLegalParty(tenantId:string,partyId:string,target:LegalPartyTarget):Promise<boolean>{if(!await this.findById(tenantId,partyId))return false;this.legalLinks.set(linkKey(tenantId,target),partyId);return true;}
  async findLegalParty(tenantId:string,target:LegalPartyTarget):Promise<Party|undefined>{const partyId=this.legalLinks.get(linkKey(tenantId,target));return partyId?this.findById(tenantId,partyId):undefined;}
  reset():void{this.rows.clear();this.preferences.clear();this.processFilters.clear();this.legalLinks.clear();this.accesses.length=0;}
}
function linkKey(tenantId:string,target:LegalPartyTarget):string{return `${tenantId}:${target.type}:${target.type==="ORGANIZATION"?tenantId:target.id}`;}

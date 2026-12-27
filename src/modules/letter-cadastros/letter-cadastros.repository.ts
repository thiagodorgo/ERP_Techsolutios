import type { ScopedResource } from "../core-saas/access-scope/user-access-scope.js";
import { randomUUID } from "node:crypto";
import { LetterCadastrosError } from "./letter-cadastros.types.js";
import type { IssuerContext, OfficialAuctioneer, OfficialAuthoritySeal, OfficialSignatory, ValidSignatory } from "./letter-cadastros.types.js";

export type AuctioneerWrite = Omit<OfficialAuctioneer, "id" | "createdAt" | "updatedAt"> & { readonly actorUserId: string };
export type SignatoryWrite = Omit<OfficialSignatory, "id" | "createdAt" | "updatedAt"> & { readonly actorUserId: string };
export type SealWrite = Omit<OfficialAuthoritySeal, "id" | "createdAt" | "updatedAt"> & { readonly actorUserId: string };

export type BranchFilter = { readonly branchIds: readonly string[]; readonly includesGlobal: boolean };

function matchesBranch(filter: BranchFilter | undefined, branchId: string | null) {
  if (!filter) return true;
  return branchId === null ? filter.includesGlobal : filter.branchIds.includes(branchId);
}

export interface LetterCadastrosRepository {
  listAuctioneers(tenantId: string, filter?: BranchFilter): Promise<readonly OfficialAuctioneer[]>;
  findAuctioneer(tenantId: string, id: string): Promise<OfficialAuctioneer | undefined>;
  findAuctionEdict(tenantId: string, edictId: string): Promise<ScopedResource | undefined>;
  createAuctioneer(input: AuctioneerWrite): Promise<OfficialAuctioneer>;
  updateAuctioneer(tenantId: string, id: string, patch: Partial<AuctioneerWrite>, actorUserId: string, expectedBranch?: string | null): Promise<OfficialAuctioneer | undefined>;
  deleteAuctioneer(tenantId: string, id: string, actorUserId: string, expectedBranch?: string | null): Promise<OfficialAuctioneer | undefined>;
  assignAuctioneerToEdict(tenantId: string, edictId: string, auctioneerId: string, actorUserId: string): Promise<void>;
  loadAuctioneerForEdict(tenantId: string, edictId: string): Promise<{ readonly name: string; readonly registrationNumber: string | null } | undefined>;
  listSignatories(tenantId: string, filter?: BranchFilter): Promise<readonly OfficialSignatory[]>;
  findSignatory(tenantId: string, id: string): Promise<OfficialSignatory | undefined>;
  createSignatory(input: SignatoryWrite): Promise<OfficialSignatory>;
  updateSignatory(tenantId: string, id: string, patch: Partial<SignatoryWrite>, actorUserId: string): Promise<OfficialSignatory | undefined>;
  deleteSignatory(tenantId: string, id: string, actorUserId: string): Promise<OfficialSignatory | undefined>;
  listSeals(tenantId: string, filter?: BranchFilter): Promise<readonly OfficialAuthoritySeal[]>;
  findSeal(tenantId: string, id: string): Promise<OfficialAuthoritySeal | undefined>;
  createSeal(input: SealWrite): Promise<OfficialAuthoritySeal>;
  updateSeal(tenantId: string, id: string, patch: Partial<SealWrite>, actorUserId: string): Promise<OfficialAuthoritySeal | undefined>;
  deleteSeal(tenantId: string, id: string, actorUserId: string): Promise<OfficialAuthoritySeal | undefined>;
  resolveIssuerContext(tenantId: string, processId: string): Promise<IssuerContext | undefined>;
  loadValidSignatories(tenantId: string, processId: string, documentType: "NOTIFICATION_LETTER", onDate: Date): Promise<{ authority?: ValidSignatory; representative?: ValidSignatory }>;
  loadAuthoritySeal(tenantId: string, processId: string, onDate: Date, roleTitle?: string): Promise<OfficialAuthoritySeal | undefined>;
}
export class InMemoryLetterCadastrosRepository implements LetterCadastrosRepository {
  private auctioneers = new Map<string, OfficialAuctioneer>(); private assignments = new Map<string, string>();
  private auctionEdicts = new Map<string, ScopedResource>();
  private signatories = new Map<string, OfficialSignatory>(); private seals = new Map<string, OfficialAuthoritySeal>();
  private contexts = new Map<string, IssuerContext>();
  private audits: Array<{ entityClass: string; purpose: string }> = [];
  async listAuctioneers(t: string, filter?: BranchFilter) { return [...this.auctioneers.values()].filter((x) => x.tenantId === t && matchesBranch(filter, x.branchId)); }
  async findAuctioneer(t: string, id: string) { const x = this.auctioneers.get(id); return x?.tenantId === t ? x : undefined; }
  async findAuctionEdict(t: string, id: string) { return this.auctionEdicts.get(`${t}:${id}`); }
  async createAuctioneer(i: AuctioneerWrite) { const now = new Date(); const x: OfficialAuctioneer = { ...i, id: randomUUID(), createdAt: now, updatedAt: now }; this.auctioneers.set(x.id, x); this.audit("official_auctioneer"); return x; }
  async updateAuctioneer(t: string, id: string, p: Partial<AuctioneerWrite>, _user?: string, expectedBranch?: string | null) {
    const x = this.auctioneers.get(id);
    if (!x || x.tenantId !== t || (expectedBranch !== undefined && x.branchId !== expectedBranch)) return undefined;
    const updated = { ...x, ...p, tenantId: t, id, updatedAt: new Date() };
    this.auctioneers.set(id, updated);
    return updated;
  }
  async deleteAuctioneer(t: string, id: string, user?: string, expectedBranch?: string | null) {
    return this.updateAuctioneer(t,id,{status:"INACTIVE"},user,expectedBranch);
  }
  async assignAuctioneerToEdict(t:string,e:string,a:string){ if(!await this.findAuctioneer(t,a)) return; this.assignments.set(`${t}:${e}`,a); }
  async loadAuctioneerForEdict(t:string,e:string){ const id=this.assignments.get(`${t}:${e}`); const x=id?await this.findAuctioneer(t,id):undefined; return x?.status === "ACTIVE" ? {name:x.name,registrationNumber:x.registrationNumber}:undefined; }
  async listSignatories(t:string, filter?: BranchFilter){return [...this.signatories.values()].filter(x=>x.tenantId===t && matchesBranch(filter, x.branchId));}
  async findSignatory(t:string,id:string){const x=this.signatories.get(id);return x?.tenantId===t?x:undefined;}
  async createSignatory(i:SignatoryWrite){const now=new Date();const x:OfficialSignatory={...i,id:randomUUID(),createdAt:now,updatedAt:now};this.signatories.set(x.id,x);this.audit("official_signatory");return x;}
  async updateSignatory(t:string,id:string,p:Partial<SignatoryWrite>){const x=await this.findSignatory(t,id);if(!x)return undefined;const y={...x,...p,tenantId:t,id,updatedAt:new Date()};this.signatories.set(id,y);this.audit("official_signatory");return y;}
  async deleteSignatory(t:string,id:string){return this.updateSignatory(t,id,{status:"REVOKED"});}
  async listSeals(t:string, filter?: BranchFilter){return [...this.seals.values()].filter(x=>x.tenantId===t && matchesBranch(filter, x.branchId));}
  async findSeal(t:string,id:string){const x=this.seals.get(id);return x?.tenantId===t?x:undefined;}
  async createSeal(i:SealWrite){const now=new Date();const x:OfficialAuthoritySeal={...i,id:randomUUID(),createdAt:now,updatedAt:now};this.seals.set(x.id,x);return x;}
  async updateSeal(t:string,id:string,p:Partial<SealWrite>){const x=await this.findSeal(t,id);if(!x)return undefined;const y={...x,...p,tenantId:t,id,updatedAt:new Date()};this.seals.set(id,y);return y;}
  async deleteSeal(t:string,id:string){return this.updateSeal(t,id,{status:"REVOKED"});}
  async resolveIssuerContext(t:string,p:string){return this.contexts.get(`${t}:${p}`);}
  registerAuctionEdictForTests(t:string,e:string, reach: ScopedResource = {}){this.auctionEdicts.set(`${t}:${e}`, reach);}
  registerIssuerContextForTests(t:string,p:string,c:IssuerContext){this.contexts.set(`${t}:${p}`,c);}
  async loadValidSignatories(t:string,p:string,_d:"NOTIFICATION_LETTER",date:Date){const c=await this.resolveIssuerContext(t,p);if(!c)return{};const out:{authority?:ValidSignatory;representative?:ValidSignatory}={};for(const x of await this.listSignatories(t)){if(x.branchId!==c.branchId||x.status!=="ACTIVE"||date<x.validFrom||date>x.validUntil||!x.attachmentId)continue;const v={id:x.id,fullName:x.fullName,position:x.position,registrationNumber:x.registrationNumber,functionalCard:x.functionalCard,attachmentId:x.attachmentId};if(x.signatoryRole==="AUTHORITY"&&c.authorityUnitId&&x.authorityUnitId===c.authorityUnitId)out.authority=v;if(x.signatoryRole==="REPRESENTATIVE"&&x.authorityUnitId===null)out.representative=v;}return out;}
  async loadAuthoritySeal(t:string,p:string,date:Date,roleTitle?:string){const c=await this.resolveIssuerContext(t,p);if(!c?.authorityUnitId)return undefined;return selectAuthoritySeal((await this.listSeals(t)).filter(x=>x.branchId===c.branchId&&x.authorityUnitId===c.authorityUnitId&&x.status==="ACTIVE"&&x.authorizedFrom<=date&&(x.authorizedUntil===null||x.authorizedUntil>=date)),roleTitle);}
  listAuditMetadataForTests(){return [...this.audits];}
  private audit(entityClass:string){this.audits.push({entityClass,purpose:"notification_letter"});}
  reset(){this.auctioneers.clear();this.assignments.clear();this.auctionEdicts.clear();this.signatories.clear();this.seals.clear();this.contexts.clear();this.audits=[];}
}

export function selectAuthoritySeal(seals: readonly OfficialAuthoritySeal[], roleTitle?: string): OfficialAuthoritySeal | undefined {
  const matches = roleTitle === undefined ? seals : seals.filter(seal => seal.roleTitle === roleTitle);
  if (matches.length > 1) throw new LetterCadastrosError(409, "LETTER_CADASTROS_CONFLICT", "seal_selection_required", "Há mais de um selo ativo. Escolha o selo para a emissão.");
  return matches[0];
}

import type { Request } from "express";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { toPartyDto } from "./party.dto.js";
import type { PartyService } from "./party.service.js";
import { uuid } from "./party.validators.js";
export type PartyServiceResolver=()=>Promise<PartyService>;
export class PartyController {constructor(private readonly resolve:PartyServiceResolver){} private actor(req:Request){return requireTenantContext(req);} async list(req:Request){const s=await this.resolve(),a=this.actor(req),rows=await s.list(a,req.query as Record<string,unknown>);return {data:rows.map(p=>toPartyDto(p,s.canReadPersonal(a)))};} async registry(req:Request){const s=await this.resolve(),a=this.actor(req),result=await s.registry(a,req.query as Record<string,unknown>);return {data:{...result,rows:result.rows.map(row=>({...row,party:toPartyDto(row.party,false)}))}};} async searchRegistry(req:Request){const s=await this.resolve(),a=this.actor(req),result=await s.searchRegistry(a,req.body??{});return {data:{...result,rows:result.rows.map(row=>({...row,party:toPartyDto(row.party,false)}))}};} async preference(req:Request){const s=await this.resolve();return {data:await s.getPreference(this.actor(req))};} async savePreference(req:Request){const s=await this.resolve();return {data:await s.savePreference(this.actor(req),req.body??{})};}

  async create(req: Request) {
    const service = await this.resolve();
    const actor = this.actor(req);
    const data = await service.writeResponse(actor, "party:create", req.body ?? {}, async (scoped, body) => {
      const party = await scoped.create(actor, body, "party_create");
      return (personal) => toPartyDto(party, personal);
    });
    return { status: 201, data };
  }
  async get(req:Request){const s=await this.resolve(),a=this.actor(req),p=await s.get(a,readRouteParam(req.params.partyId));return {data:toPartyDto(p,s.canReadPersonal(a))};} async personal(req:Request){const s=await this.resolve(),a=this.actor(req),p=await s.getPersonal(a,readRouteParam(req.params.partyId),req.query.purpose);return {data:toPartyDto(p,true)};}

  async update(req: Request) {
    const service = await this.resolve();
    const actor = this.actor(req);
    const partyId = uuid(readRouteParam(req.params.partyId), "partyId");
    const data = await service.writeResponse(actor, `party:update:${partyId}`, req.body ?? {}, async (scoped, body) => {
      const party = await scoped.update(actor, partyId, body, true);
      return (personal) => toPartyDto(party, personal);
    });
    return { data };
  }
  async listAuthorized(req:Request){const s=await this.resolve(),a=this.actor(req),rows=await s.listAuthorizedTransporters(a,req.query as Record<string,unknown>);return {data:rows.map(p=>toPartyDto(p,s.canReadPersonal(a)))};} async createAuthorized(req:Request){const s=await this.resolve(),a=this.actor(req),p=await s.createAuthorizedTransporter(a,req.body??{});return {status:201,data:toPartyDto(p,s.canReadPersonal(a))};} async getLegal(req:Request,target:"ORGANIZATION"|"BRANCH"|"YARD"){const s=await this.resolve(),a=this.actor(req),p=await s.getLegalParty(a,target==="ORGANIZATION"?{type:target}:{type:target,id:uuid(readRouteParam(req.params.targetId),"targetId")});return {data:toPartyDto(p,true)};} async linkLegal(req:Request,target:"ORGANIZATION"|"BRANCH"|"YARD"){const s=await this.resolve(),a=this.actor(req),p=await s.linkLegalParty(a,readRouteParam(req.params.partyId),target==="ORGANIZATION"?{type:target}:{type:target,id:uuid(readRouteParam(req.params.targetId),"targetId")});return {data:toPartyDto(p,true)};}}

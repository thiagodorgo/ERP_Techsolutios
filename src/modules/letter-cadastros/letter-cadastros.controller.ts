import type { Request } from "express";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { toAuctioneerDto, toSealDto, toSignatoryDto } from "./letter-cadastros.dto.js";
import { createDefaultLetterCadastrosService, type LetterCadastrosService } from "./letter-cadastros.service.js";

export type LetterCadastrosServiceResolver=()=>Promise<LetterCadastrosService>;
export class LetterCadastrosController {
  constructor(private readonly resolveService:LetterCadastrosServiceResolver=createDefaultLetterCadastrosService){}
  private async resolved(req:Request){const c=requireTenantContext(req);return [await this.resolveService(),{tenantId:c.tenantId,userId:c.userId,roles:c.roles},c.permissions.includes("impound:update")] as const;}
  async listAuctioneers(req: Request) {
    const [service, actor, hasUpdatePermission] = await this.resolved(req);
    const rows = await service.listAuctioneersWithEditAccess(actor);
    return { data: rows.map(({ auctioneer, canWrite }) => toAuctioneerDto(auctioneer, hasUpdatePermission && canWrite)) };
  }
  async createAuctioneer(req:Request){const[s,a,e]=await this.resolved(req);return{status:201,data:toAuctioneerDto(await s.createAuctioneer(a,(req.body??{}) as Record<string,unknown>),e)};}
  async updateAuctioneer(req:Request){const[s,a,e]=await this.resolved(req);return{data:toAuctioneerDto(await s.updateAuctioneer(a,readRouteParam(req.params.id),(req.body??{}) as Record<string,unknown>),e)};}
  async deleteAuctioneer(req:Request){const[s,a,e]=await this.resolved(req);return{data:toAuctioneerDto(await s.deleteAuctioneer(a,readRouteParam(req.params.id)),e)};}
  async assignAuctioneer(req:Request){const[s,a]=await this.resolved(req);return{data:await s.assignAuctioneer(a,(req.body??{}) as Record<string,unknown>)};}
  async listSignatories(req:Request){const[s,a]=await this.resolved(req);return{data:(await s.listSignatories(a)).map(x=>toSignatoryDto(x,true))};}
  async createSignatory(req:Request){const[s,a]=await this.resolved(req);return{status:201,data:toSignatoryDto(await s.createSignatory(a,(req.body??{}) as Record<string,unknown>),true)};}
  async updateSignatory(req:Request){const[s,a]=await this.resolved(req);return{data:toSignatoryDto(await s.updateSignatory(a,readRouteParam(req.params.id),(req.body??{}) as Record<string,unknown>),true)};}
  async deleteSignatory(req:Request){const[s,a]=await this.resolved(req);return{data:toSignatoryDto(await s.deleteSignatory(a,readRouteParam(req.params.id)),true)};}
  async listSeals(req:Request){const[s,a]=await this.resolved(req);return{data:(await s.listSeals(a,req.query as Record<string,unknown>)).map(toSealDto)};}
  async createSeal(req:Request){const[s,a]=await this.resolved(req);return{status:201,data:toSealDto(await s.createSeal(a,(req.body??{}) as Record<string,unknown>))};}
  async updateSeal(req:Request){const[s,a]=await this.resolved(req);return{data:toSealDto(await s.updateSeal(a,readRouteParam(req.params.id),(req.body??{}) as Record<string,unknown>))};}
  async deleteSeal(req:Request){const[s,a]=await this.resolved(req);return{data:toSealDto(await s.deleteSeal(a,readRouteParam(req.params.id)))};}
}

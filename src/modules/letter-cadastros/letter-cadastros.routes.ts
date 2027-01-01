import { Router, type Response } from "express";
import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { registerAuctioneerPortalAccessRoutes, type AuctioneerPortalAccessResolver } from "./auctioneer-portal-access.routes.js";
import { LetterCadastrosController, type LetterCadastrosServiceResolver } from "./letter-cadastros.controller.js";
import { createDefaultLetterCadastrosService } from "./letter-cadastros.service.js";

type Result={readonly status?:number;readonly data?:unknown};
export function createLetterCadastrosRouter(resolve:LetterCadastrosServiceResolver=createDefaultLetterCadastrosService,resolvePortalAccess?:AuctioneerPortalAccessResolver):Router{
 const router=Router();const c=new LetterCadastrosController(resolve);const read=requirePermission("impound:read");const write=requirePermission("impound:update");
 const requireSignatoryManage = requirePermission("authority_credentials:manage");
 router.use(tenantContextMiddleware);router.use(createPersistentRbacContextMiddleware());
 const send=(res:Response,r:Result):void=>{res.status(r.status??200).json({data:r.data});};
 router.get("/letter-cadastros/auctioneers/branches",write,handleAsyncRoute(async(req,res)=>{const {requireTenantContext}=await import("../core-saas/middleware/rbac.middleware.js");send(res,{data:await(await resolve()).writableBranches(requireTenantContext(req))});}));
 router.get("/letter-cadastros/auctioneers",read,handleAsyncRoute(async(req,res)=>send(res,await c.listAuctioneers(req))));
 router.post("/letter-cadastros/auctioneers",write,handleAsyncRoute(async(req,res)=>send(res,await c.createAuctioneer(req))));
 router.put("/letter-cadastros/auctioneers/assignments/by-edict",write,handleAsyncRoute(async(req,res)=>send(res,await c.assignAuctioneer(req))));
 router.patch("/letter-cadastros/auctioneers/:id",write,handleAsyncRoute(async(req,res)=>send(res,await c.updateAuctioneer(req))));
 router.delete("/letter-cadastros/auctioneers/:id",write,handleAsyncRoute(async(req,res)=>send(res,await c.deleteAuctioneer(req))));
 registerAuctioneerPortalAccessRoutes(router,resolvePortalAccess);
 router.get("/letter-cadastros/signatories",requireSignatoryManage,handleAsyncRoute(async(req,res)=>send(res,await c.listSignatories(req))));
 router.post("/letter-cadastros/signatories",requireSignatoryManage,handleAsyncRoute(async(req,res)=>send(res,await c.createSignatory(req))));
 router.patch("/letter-cadastros/signatories/:id",requireSignatoryManage,handleAsyncRoute(async(req,res)=>send(res,await c.updateSignatory(req))));
 router.delete("/letter-cadastros/signatories/:id",requireSignatoryManage,handleAsyncRoute(async(req,res)=>send(res,await c.deleteSignatory(req))));
 router.get("/letter-cadastros/authority-seals",read,handleAsyncRoute(async(req,res)=>send(res,await c.listSeals(req))));
 router.post("/letter-cadastros/authority-seals",write,handleAsyncRoute(async(req,res)=>send(res,await c.createSeal(req))));
 router.patch("/letter-cadastros/authority-seals/:id",write,handleAsyncRoute(async(req,res)=>send(res,await c.updateSeal(req))));
 router.delete("/letter-cadastros/authority-seals/:id",write,handleAsyncRoute(async(req,res)=>send(res,await c.deleteSeal(req))));return router;
}

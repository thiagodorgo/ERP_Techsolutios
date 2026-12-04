import { Router, type Response } from "express";
import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { PartyController, type PartyServiceResolver } from "./party.controller.js";
import { createDefaultPartyService } from "./party.service.js";
import { registerPartyMergeRoutes, type PartyMergeServiceResolver } from "./merge/party-merge.routes.js";
import { createDefaultPartyMergeService } from "./merge/party-merge.service.js";
const P={read:"parties:read",personal:"parties:read_personal",create:"parties:create",update:"parties:update"} as const;
export function createPartyRouter(resolve:PartyServiceResolver=createDefaultPartyService,mergeResolve:PartyMergeServiceResolver=createDefaultPartyMergeService){const r=Router(),c=new PartyController(resolve);r.use(tenantContextMiddleware);r.use(createPersistentRbacContextMiddleware());registerPartyMergeRoutes(r,mergeResolve);r.get("/parties",requirePermission(P.read),handleAsyncRoute(async(q,s)=>send(s,await c.list(q))));r.get("/parties/registry",requirePermission(P.read),handleAsyncRoute(async(q,s)=>send(s,await c.registry(q))));r.get("/parties/registry/preferences",requirePermission(P.read),handleAsyncRoute(async(q,s)=>send(s,await c.preference(q))));r.put("/parties/registry/preferences",requirePermission(P.read),handleAsyncRoute(async(q,s)=>send(s,await c.savePreference(q))));r.post("/parties",requirePermission(P.create),handleAsyncRoute(async(q,s)=>send(s,await c.create(q))));r.get("/parties/:partyId/personal-data",requirePermission(P.personal),handleAsyncRoute(async(q,s)=>send(s,await c.personal(q))));r.get("/parties/:partyId",requirePermission(P.read),handleAsyncRoute(async(q,s)=>send(s,await c.get(q))));r.patch("/parties/:partyId",requirePermission(P.update),handleAsyncRoute(async(q,s)=>send(s,await c.update(q))));return r;}
function send(res:Response,result:{status?:number;data?:unknown}){res.status(result.status??200).json({data:result.data});}

import { Router, type NextFunction, type Request, type Response } from "express";
import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { PartyController, type PartyServiceResolver } from "./party.controller.js";
import { createDefaultPartyService } from "./party.service.js";
import { ExternalLookupController, type ExternalLookupServiceResolver } from "./external-lookup/external-lookup.controller.js";
import { createDefaultExternalLookupService } from "./external-lookup/external-lookup.factory.js";
import { ExternalLookupError } from "./external-lookup/external-lookup.types.js";
import { PartyError } from "./party.types.js";
const P={read:"parties:read",personal:"parties:read_personal",create:"parties:create",update:"parties:update"} as const;
export function createPartyRouter(resolve:PartyServiceResolver=createDefaultPartyService,resolveLookup:ExternalLookupServiceResolver=createDefaultExternalLookupService){const r=Router(),c=new PartyController(resolve),lookup=new ExternalLookupController(resolveLookup);r.use(tenantContextMiddleware);r.use(createPersistentRbacContextMiddleware());r.get("/parties",requirePermission(P.read),handleAsyncRoute(async(q,s)=>send(s,await c.list(q))));r.post("/parties",requirePermission(P.create),handleAsyncRoute(async(q,s)=>send(s,await c.create(q))));r.put("/parties/external-lookups/limits/:userId",requirePermission("tenant_settings:update"),handleAsyncRoute(async(q,s)=>send(s,await lookup.configureLimit(q))));r.post("/impound-processes/:processId/external-owner-lookup",requirePermission("parties:external_lookup"),handleAsyncRoute(async(q,s)=>send(s,await lookup.lookupOwner(q))));r.get("/parties/:partyId/personal-data",requirePermission(P.personal),handleAsyncRoute(async(q,s)=>send(s,await c.personal(q))));r.get("/parties/:partyId",requirePermission(P.read),handleAsyncRoute(async(q,s)=>send(s,await c.get(q))));r.patch("/parties/:partyId",requirePermission(P.update),handleAsyncRoute(async(q,s)=>send(s,await c.update(q))));r.use("/parties",domainErrorHandler);r.use("/impound-processes",domainErrorHandler);return r;}
function send(res:Response,result:{status?:number;data?:unknown}){res.status(result.status??200).json({data:result.data});}
function domainErrorHandler(error:unknown,_request:Request,response:Response,next:NextFunction){if(error instanceof PartyError||error instanceof ExternalLookupError){response.status(error.statusCode).json({error:{code:error.code,reason:error.reason,message:error.message}});return;}next(error);}

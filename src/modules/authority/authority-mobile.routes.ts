import { Router, type NextFunction, type Request, type Response } from "express";

import { env } from "../../config/env.js";
import { createLogger } from "../../infra/logging/logger.js";
import { CutoverInProgress, runPublicCutoverWork, sendCutoverConflict, type CutoverAdmission } from "../legacy-import/cutover-work.js";
import { createDefaultAuthorityAddressService, parsePosition, type AuthorityAddressService } from "./authority-mobile-address.js";
import type { AuthorityMobileAuthService } from "./authority-mobile-auth.js";
import { createDefaultAuthorityMyRequestsService, type AuthorityMyRequestsService, type MyRequestDto } from "./authority-mobile-my-requests.js";
import { removalPhotoUploadHandler } from "./authority-mobile-removal-photo.js";
import { AuthorityPortalBadRequestError } from "./authority-portal.validators.js";
import { createDefaultAuthorityRemovalService } from "./authority-removal.runtime.js";
import type { AuthorityRemovalService } from "./authority-removal.service.js";
import { authorPhotoReadHandler } from "./authority-removal-photo-read.js";
import { parseRemovalRequest, type RemovalRequestBody } from "./authority-removal.validators.js";

// B-APP-AUTORIDADE-a — capacidades do PWA mobile da AUTORIDADE. M-16 (`AUTHORITY_MOBILE_CAPABILITIES`): a âncora do
// plano ordena EXATAMENTE 3 capacidades para a fatia a — request_removal, my_requests, profile. A negação estrutural
// de approve/reject/release NÃO é "ausência de rota crescente": os caminhos existem e FEcham em 403 FORBIDDEN (M-03).
export const AUTHORITY_MOBILE_CAPABILITIES = ["request_removal", "my_requests", "profile"] as const;

// M-03 (`AUTHORITY_MOBILE_FORBIDDEN_ACTIONS`): os verbos do outro papel (decidir liberação) são MOUNTADOS para
// responder 403 — negar POR PRESENÇA (não por omissão). Um atacante que adivinhe o caminho recebe 403, não 404.
export const AUTHORITY_MOBILE_FORBIDDEN_ACTIONS = ["approve", "reject", "release"] as const;

function readSessionToken(request: Request): string | undefined {
  const header = request.headers["x-authority-session"];
  if (typeof header === "string" && header.length > 0) return header;
  if (Array.isArray(header) && header.length > 0 && typeof header[0] === "string") return header[0];
  return undefined;
}

function readSocketIp(request: Request): string {
  if (typeof request.ip === "string" && request.ip.length > 0) return request.ip;
  if (typeof request.socket.remoteAddress === "string" && request.socket.remoteAddress.length > 0) {
    return request.socket.remoteAddress;
  }
  return "unknown";
}

function readUserAgent(request: Request): string | undefined {
  const header = request.headers["user-agent"];
  if (typeof header === "string" && header.length > 0) return header;
  return undefined;
}

const logger = createLogger();

const SESSION_INVALID_BODY = { error: { code: "SESSION_INVALID" } };
const RATE_LIMITED_BODY = { error: { code: "RATE_LIMITED", message: "Muitas tentativas. Tente novamente mais tarde." } };

// O mesmo corpo do portal web, com o identificador da ação no nome que a fila do app usa. `undefined` = não é um objeto.
function parseMobileRemoval(input: unknown): RemovalRequestBody | undefined {
  try {
    const body = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : undefined;
    return parseRemovalRequest(body ? { ...body, clientActionId: body.client_action_id } : input);
  } catch (error) {
    if (error instanceof AuthorityPortalBadRequestError) return undefined;
    throw error;
  }
}

// Monta as rotas da superfície MÓVEL da autoridade. O serviço é resolvido LAZYMENTE (injeção de app — o BFF móvel é
// um deploy separado; neste app o resolver pode ser undefined e as rotas de SESSÃO fecham em 503). As rotas
// FORBIDDEN e o fallback 404 NÃO dependem do serviço (falham fechado mesmo sem resolver configurado).
export function createAuthorityMobileRouter(
  getService: (() => Promise<AuthorityMobileAuthService>) | undefined,
  resolveRemovalService: () => Promise<AuthorityRemovalService> = createDefaultAuthorityRemovalService,
  resolveMyRequestsService: () => Promise<AuthorityMyRequestsService> = createDefaultAuthorityMyRequestsService,
  resolveAddressService: () => Promise<AuthorityAddressService> = async () => createDefaultAuthorityAddressService(),
  cutoverAdmission?: CutoverAdmission,
): Router {
  const router = Router();

  async function resolveService(response: Response): Promise<AuthorityMobileAuthService | undefined> {
    if (!getService) {
      response.status(503).json({ error: { code: "SERVICE_UNAVAILABLE", message: "Mobile BFF not configured." } });
      return undefined;
    }
    try {
      return await getService();
    } catch {
      response.status(503).json({ error: { code: "SERVICE_UNAVAILABLE", message: "Mobile BFF not configured." } });
      return undefined;
    }
  }

  router.post("/challenge", async (request: Request, response: Response) => {
    const service = await resolveService(response);
    if (!service) return;
    const result = await service.challenge({
      ip: readSocketIp(request),
      userAgent: readUserAgent(request),
    });
    if (result.kind === "rate_limited") {
      response.status(429).json({ error: { code: "RATE_LIMITED", message: "Too many challenges. Try again later." } });
      return;
    }
    // Exatamente 3 chaves: challengeId, salt, difficulty — expiresAt NUNCA sai do BFF (janela efêmera é detalhe
    // interno; o 400 CHALLENGE_FAILED de um desafio vencido é a ÚNICA pista externa, sem oráculo).
    response.status(200).json({
      data: {
        challengeId: result.challenge.challengeId,
        salt: result.challenge.salt,
        difficulty: result.challenge.difficulty,
      },
    });
  });

  router.post("/bootstrap", async (request: Request, response: Response) => {
    const service = await resolveService(response);
    if (!service) return;
    const result = await service.bootstrap(readSessionToken(request));
    if (result.kind === "session_invalid") {
      response.status(401).json({ error: { code: "SESSION_INVALID" } });
      return;
    }
    response.status(200).json({ data: result.value });
  });

  router.post("/logout", async (request: Request, response: Response) => {
    const service = await resolveService(response);
    if (!service) return;
    const result = await service.logout(readSessionToken(request));
    response.status(200).json({ data: { revoked: result.kind === "revoked" } });
  });

  // O endereço de onde o celular está. POST para a posição não entrar no endereço da requisição (nem no log).
  router.post("/location/address", async (request: Request, response: Response) => {
    const service = await resolveService(response);
    if (!service) return;
    const allowed = await service.authorizePosition(readSessionToken(request));
    if (allowed === "session_invalid") {
      response.status(401).json(SESSION_INVALID_BODY);
      return;
    }
    if (allowed === "notice_required") {
      response.status(403).json({ error: { code: "LOCATION_NOTICE_REQUIRED", message: "Aceite o aviso de localização para continuar." } });
      return;
    }
    const position = parsePosition(request.body);
    if (!position) {
      response.status(400).json({ error: { code: "BAD_REQUEST", message: "Requisição inválida." } });
      return;
    }
    const result = await (await resolveAddressService()).lookup(allowed, position);
    response.status(200).json({ data: result });
  });

  // O app sempre envia a chave da ação; os dados do pedido continuam opcionais para a triagem.
  router.post("/removals", async (request: Request, response: Response) => {
    const service = await resolveService(response);
    if (!service) return;
    const body = parseMobileRemoval(request.body);
    if (!body) {
      response.status(400).json({ error: { code: "BAD_REQUEST", message: "Requisição inválida." } });
      return;
    }
    const principal = await service.authenticate(readSessionToken(request));
    const tenantId = principal?.tenantId ?? env.PORTAL_TENANT_ID;
    let result: Awaited<ReturnType<AuthorityRemovalService["requestRemovalFromApp"]>>;
    try {
      result = await runPublicCutoverWork(tenantId, async () => {
        const removals = await resolveRemovalService();
        return removals.requestRemovalFromApp({ principal, body, ip: readSocketIp(request), userAgent: readUserAgent(request) });
      }, cutoverAdmission);
    } catch (error) {
      if (!(error instanceof CutoverInProgress)) throw error;
      if (principal) sendCutoverConflict(response);
      else response.status(401).json(SESSION_INVALID_BODY);
      return;
    }
    if (result.kind === "rate_limited") {
      response.status(429).json(RATE_LIMITED_BODY);
      return;
    }
    if (result.kind === "session_invalid" || !principal) {
      response.status(401).json(SESSION_INVALID_BODY);
      return;
    }
    if (result.kind === "missing_client_action_id") {
      response.status(400).json({ error: { code: "BAD_REQUEST", message: "Informe client_action_id com até 100 caracteres." } });
      return;
    }
    // A gravação já confirmou o pedido. A consulta só enriquece o recibo.
    let own: MyRequestDto | undefined;
    try {
      own = await (await resolveMyRequestsService()).findOwn(principal, result.requestId);
    } catch (error) {
      logger.warn({ error: error instanceof Error ? error.name : "unknown" }, "Pedido de remoção confirmado sem os detalhes do recibo.");
    }
    response.status(200).json({
      data: {
        received: true,
        result: result.changed ? "applied" : "already_applied",
        joined: result.joined,
        request: own ?? null,
        photo_target_ref: result.photoTargetRef,
      },
    });
  });

  router.post("/removals/:photoTargetRef/photos", removalPhotoUploadHandler(async (request, response) => {
    const service = await resolveService(response);
    if (!service) return undefined;
    const session = await service.authenticateSession(readSessionToken(request));
    if (!session) {
      response.status(401).json(SESSION_INVALID_BODY);
      return undefined;
    }
    const capabilities: readonly string[] = AUTHORITY_MOBILE_CAPABILITIES;
    if (!capabilities.includes("request_removal")) {
      response.status(403).json({ error: { code: "FORBIDDEN" } });
      return undefined;
    }
    return session;
  }, cutoverAdmission));

  const readPhoto = authorPhotoReadHandler(async (request, response) => {
    const service = await resolveService(response);
    if (!service) return undefined;
    const principal = await service.authenticate(readSessionToken(request));
    if (!principal) {
      response.status(401).json(SESSION_INVALID_BODY);
      return undefined;
    }
    return principal;
  });
  router.get("/removals/:photoTargetRef/photos", readPhoto);
  router.get("/removals/:photoTargetRef/photos/:photoRef", readPhoto);

  // Meus pedidos: só os da credencial da sessão.
  router.get("/removals", async (request: Request, response: Response) => {
    const service = await resolveService(response);
    if (!service) return;
    const principal = await service.authenticate(readSessionToken(request));
    const result = await (await resolveMyRequestsService()).list({
      principal,
      limit: request.query.limit,
      cursor: request.query.cursor,
      ip: readSocketIp(request),
      userAgent: readUserAgent(request),
    });
    switch (result.kind) {
      case "ok":
        response.status(200).json({ data: result.value });
        return;
      case "invalid_cursor":
        response.status(400).json({ error: { code: "INVALID_CURSOR", message: "Recarregue a lista." } });
        return;
      case "rate_limited":
        response.status(429).json(RATE_LIMITED_BODY);
        return;
      case "session_invalid":
        response.status(401).json(SESSION_INVALID_BODY);
    }
  });

  // M-03 — deny-by-PRESENCE: approve/reject/release respondem 403 FORBIDDEN COM ou SEM sessão (o papel de decidir
  // liberação NÃO existe no mobile da fatia a — mesmo um token válido não destrava). Não chama o serviço.
  for (const action of AUTHORITY_MOBILE_FORBIDDEN_ACTIONS) {
    router.post(`/${action}`, (_request: Request, response: Response) => {
      response.status(403).json({ error: { code: "FORBIDDEN" } });
    });
  }

  // Fallback 404 (método/verbo desconhecido na base /portal/v1/authority-mobile). Falha fechado — "não é desta casa".
  router.use((_request: Request, response: Response, _next: NextFunction) => {
    if (response.headersSent) return;
    response.status(404).json({ error: { code: "NOT_FOUND" } });
  });

  return router;
}
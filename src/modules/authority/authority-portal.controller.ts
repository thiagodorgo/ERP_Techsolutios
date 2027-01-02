import { createDefaultAuthorityUnitService } from "./authority-unit.service.js";

import { buildNoticeEdictPdf, parseNoticeEdictConferenceMark } from "../impound/impound.notification-edict.service.js";
import { parseNotificationEdictMonth } from "../impound/impound.notification-edict.validators.js";
import type { Request } from "express";

import { CepError } from "../registry/geo/cep.types.js";
import type { AuthorityAccessLinkRedeemService } from "./authority-access-link-redeem.service.js";
import { parsePosition, type AuthorityAddressService } from "./authority-mobile-address.js";
import type { AuthorityPortalService } from "./authority-portal.service.js";
import {
  AuthorityPortalBadRequestError,
  parseLocationNoticeAcceptRequest,
  parseLoginRequest,
} from "./authority-portal.validators.js";
import type { AuthorityRemovalService } from "./authority-removal.service.js";
import type { AuthorityRemovalTrackingService } from "./authority-removal-tracking.service.js";
import { toAuthorityRemovalTrackingDto, toAuthorityRemovalUnderReviewDto } from "./authority-portal.dto.js";
import { parseRemovalRequest } from "./authority-removal.validators.js";

export type AuthorityPortalServiceResolver = () => Promise<AuthorityPortalService>;
export type AuthorityRemovalServiceResolver = () => Promise<AuthorityRemovalService>;
export type AuthorityAccessLinkRedeemServiceResolver = () => Promise<AuthorityAccessLinkRedeemService>;
export type AuthorityRemovalTrackingServiceResolver = () => Promise<AuthorityRemovalTrackingService>;

export type ControllerResult = {
  readonly status: number;
  // OPCIONAL: ausente ⇒ a rota responde status .end() SEM corpo (ex.: 204 do aceite do aviso de localização).
  readonly body?: unknown;
};

// IP resolvido pelo leitor compartilhado em portal-app, com saltos fixos por entrada.
function clientIp(request: Request): string {
  return request.ip ?? request.socket.remoteAddress ?? "unknown";
}

function userAgent(request: Request): string | undefined {
  const value = request.headers["user-agent"];
  return typeof value === "string" ? value : undefined;
}

// 401 UNIFORME para não-encontrado ≡ senha-errada ≡ status≠ACTIVE ≡ bloqueado — nenhuma razão vaza (§2.8/anti-oráculo).
const AUTH_FAILED_BODY = {
  error: { code: "AUTHENTICATION_FAILED", message: "Usuário ou senha inválidos." },
};
const RATE_LIMITED_BODY = {
  error: { code: "RATE_LIMITED", message: "Muitas tentativas. Tente novamente mais tarde." },
};
const CHALLENGE_FAILED_BODY = {
  error: { code: "CHALLENGE_FAILED", message: "Verificação de segurança inválida. Recarregue e tente novamente." },
};
// 401 UNIFORME para sessão ausente/expirada/forjada/audience-errada ≡ credencial não-ACTIVE (sem oráculo de revogação).
const SESSION_INVALID_BODY = {
  error: { code: "SESSION_INVALID", message: "Sua sessão expirou por segurança. Entre novamente." },
};
// B-GRAVE-LOC-GATE-AUTORIDADE — 409 EXATO (2 chaves no error) quando o aceite traz versão ≠ vigente. Nada é gravado.
const LOCATION_NOTICE_VERSION_MISMATCH_BODY = {
  error: {
    code: "LOCATION_NOTICE_VERSION_MISMATCH",
    message: "A versão do aviso de localização não corresponde à vigente. Atualize e aceite novamente.",
  },
};
// 400 genérico de CORPO malformado (independe da sessão → não é oráculo).
const BAD_REQUEST_BODY = {
  error: { code: "BAD_REQUEST", message: "Requisição inválida." },
};

// B-CRED-AUTORIDADE-LINK — inexistente ≡ vencido ≡ usado ≡ revogado ≡ credencial fora de ACTIVE ≡ outra organização.
const INVALID_LINK_BODY = {
  error: { code: "INVALID_OR_EXPIRED_LINK", reason: "invalid_or_expired_link", message: "Este link não vale mais. Peça um novo a quem fez o seu cadastro." },
};
const INVALID_PASSWORD_BODY = {
  error: { code: "INVALID_PASSWORD", reason: "invalid_password", message: "A senha precisa ter de 10 a 200 caracteres e ser diferente do usuário." },
};

// Transporte da sessão = SÓ o header Authorization (Bearer <jwe>). NUNCA lemos credentialId do corpo/query (anti-spoof
// do órgão): a sessão é a única autorização; o serviço a verifica e extrai o credentialId da JWE.
function authorization(request: Request): string | undefined {
  const value = request.headers["authorization"];
  return typeof value === "string" ? value : undefined;
}

export class AuthorityPortalController {
  constructor(
    private readonly resolveService: AuthorityPortalServiceResolver,
    private readonly resolveRemovalService: AuthorityRemovalServiceResolver,
    private readonly resolveTrackingService: AuthorityRemovalTrackingServiceResolver,
    private readonly resolveRedeemService: AuthorityAccessLinkRedeemServiceResolver,
  ) {}

  async removalYards(request: Request): Promise<ControllerResult> {
    const [service, units] = await Promise.all([this.resolveService(), createDefaultAuthorityUnitService()]);
    const result = await service.listRemovalYards(authorization(request), units);
    return result
      ? { status: 200, body: { data: result } }
      : { status: 401, body: SESSION_INVALID_BODY };
  }

  // A posição vem no corpo, nunca no endereço da requisição; não é gravada e não vai a log nem à trilha.
  async locationAddress(request: Request, resolveAddressService: () => Promise<AuthorityAddressService>): Promise<ControllerResult> {
    const allowed = await (await this.resolveService()).authorizePosition(authorization(request));
    if (allowed === "session_invalid") return { status: 401, body: SESSION_INVALID_BODY };
    if (allowed === "notice_required") {
      return { status: 403, body: { error: { code: "LOCATION_NOTICE_REQUIRED", message: "Aceite o aviso de localização para continuar." } } };
    }
    const position = parsePosition(request.body);
    if (!position) return { status: 400, body: { error: { code: "BAD_REQUEST", message: "Requisição inválida." } } };
    return { status: 200, body: { data: await (await resolveAddressService()).lookup(allowed, position) } };
  }

  async challenge(request: Request): Promise<ControllerResult> {
    const service = await this.resolveService();
    const result = await service.challenge({ ip: clientIp(request), userAgent: userAgent(request) });
    if (result.kind === "rate_limited") {
      return { status: 429, body: RATE_LIMITED_BODY };
    }
    return { status: 200, body: { data: result.challenge } };
  }

  async login(request: Request): Promise<ControllerResult> {
    const service = await this.resolveService();
    let parsed;
    try {
      parsed = parseLoginRequest((request.body ?? {}) as Record<string, unknown>);
    } catch (error) {
      if (error instanceof AuthorityPortalBadRequestError) {
        // Erro de FORMATO — genérico (independe da existência do username → não é oráculo).
        return { status: 400, body: { error: { code: "BAD_REQUEST", message: "Requisição inválida." } } };
      }
      throw error;
    }

    const result = await service.login({ ...parsed, ip: clientIp(request), userAgent: userAgent(request) });
    switch (result.kind) {
      case "authenticated":
        // §2.8: SÓ { session, authorityName } — nunca credentialId/tenant_id/hash/contador.
        return { status: 200, body: { data: result.response } };
      case "invalid":
        return { status: 401, body: AUTH_FAILED_BODY };
      case "rate_limited":
        return { status: 429, body: RATE_LIMITED_BODY };
      case "challenge_failed":
        return { status: 400, body: CHALLENGE_FAILED_BODY };
    }
  }

  // POST /portal/v1/authority/access-link/redeem — { token, password } → 204. O token só chega no corpo.
  async redeemAccessLink(request: Request): Promise<ControllerResult> {
    const service = await this.resolveRedeemService();
    const body = (request.body ?? {}) as Record<string, unknown>;
    const result = await service.redeem({ token: body.token, password: body.password, ip: clientIp(request), userAgent: userAgent(request) });
    switch (result.kind) {
      case "redeemed":
        return { status: 204 };
      case "rate_limited":
        return { status: 429, body: RATE_LIMITED_BODY };
      case "invalid_password":
        return { status: 400, body: INVALID_PASSWORD_BODY };
      case "invalid_link":
        return { status: 400, body: INVALID_LINK_BODY };
    }
  }

  // GET /portal/v1/authority/location-notice — estado do aviso (versão + texto + aceite + required). A credencial vem
  // SEMPRE da sessão JWE (nunca query/body); resposta 200 {data:{version,notice,accepted,locationNoticeRequired}}.
  async locationNotice(request: Request): Promise<ControllerResult> {
    const service = await this.resolveService();
    const result = await service.getLocationNoticeState(authorization(request));
    if (result.kind === "ok") return { status: 200, body: { data: result.value } };
    return { status: 401, body: SESSION_INVALID_BODY };
  }

  // POST /portal/v1/authority/location-notice/accept — corpo EXATO {version:string}. 204 (vigente, idempotente) /
  // 409 LOCATION_NOTICE_VERSION_MISMATCH (divergente, sem escrita) / 400 (extra/malformado) / 401 (sessão inválida).
  async acceptLocationNotice(request: Request): Promise<ControllerResult> {
    const service = await this.resolveService();
    let parsed;
    try {
      parsed = parseLocationNoticeAcceptRequest((request.body ?? {}) as Record<string, unknown>);
    } catch (error) {
      if (error instanceof AuthorityPortalBadRequestError) return { status: 400, body: BAD_REQUEST_BODY };
      throw error;
    }
    const result = await service.acceptLocationNotice({
      authorization: authorization(request),
      version: parsed.version,
      ip: clientIp(request),
      userAgent: userAgent(request),
    });
    switch (result.kind) {
      case "accepted":
        // 204 SEM corpo (o DTO não vaza nada — o log é append-only interno).
        return { status: 204, body: undefined };
      case "version_mismatch":
        return { status: 409, body: LOCATION_NOTICE_VERSION_MISMATCH_BODY };
      case "session_invalid":
        return { status: 401, body: SESSION_INVALID_BODY };
    }
  }

  // POST /portal/v1/authority/removals — exige sessão JWE (Authorization: Bearer). O credentialId vem SEMPRE da
  // sessão; credentialId/authority_name/tenant/service_catalog do CORPO são IGNORADOS (anti-spoof). O corpo só traz
  // placa/local/fundamento/veículo, e nada do que ele traga recusa o pedido: 200 {received:true, joined}, com o pedido
  // gravado. O que faltar, a empresa completa na triagem.
  async requestRemoval(request: Request): Promise<ControllerResult> {
    let body;
    try {
      body = parseRemovalRequest(request.body);
    } catch (error) {
      if (error instanceof AuthorityPortalBadRequestError) {
        // Erro de FORMATO — genérico (independe da sessão/credencial → não é oráculo).
        return { status: 400, body: { error: { code: "BAD_REQUEST", message: "Requisição inválida." } } };
      }
      throw error;
    }

    const service = await this.resolveRemovalService();
    const result = await service.requestRemoval({
      authorization: authorization(request),
      body,
      ip: clientIp(request),
      userAgent: userAgent(request),
    });
    switch (result.kind) {
      case "ok":
        // §2.8: sem id de pedido, OS ou processo. `joined` só fala de pedido anterior da MESMA credencial, nunca de outro órgão.
        // `photoTargetRef` é a referência opaca das fotos do pedido da própria credencial, a mesma que o aplicativo recebe.
        return { status: 200, body: { data: { received: true, joined: result.joined, photoTargetRef: result.photoTargetRef } } };
      case "session_invalid":
        return { status: 401, body: SESSION_INVALID_BODY };
      case "rate_limited":
        return { status: 429, body: RATE_LIMITED_BODY };
    }
  }

  async removalTracking(request: Request): Promise<ControllerResult> {
    const service = await this.resolveTrackingService();
    const result = await service.getRemovalTracking({
      authorization: authorization(request),
      requestId: typeof request.params.id === "string" ? request.params.id : "",
    });
    if (result.kind === "ok") return { status: 200, body: { data: toAuthorityRemovalTrackingDto(result.value) } };
    if (result.kind === "status_only") {
      return { status: 200, body: { data: { status: result.status, terminal: result.terminal } } };
    }
    if (result.kind === "under_review" || result.kind === "awaiting_tow") {
      return { status: 200, body: { data: toAuthorityRemovalUnderReviewDto(result.kind === "awaiting_tow") } };
    }
    if (result.kind === "session_invalid") return { status: 401, body: SESSION_INVALID_BODY };
    return { status: 404, body: { error: { code: "NOT_FOUND", message: "Recurso não encontrado." } } };
  }
}

// ── B-LEG-M09-02 (aditivo) — controller das FILAS só-leitura (A-6..A-9, A-6a) ──────────────────────────────────
import {
  isPortalQueueId,
  type AuthorityPortalQueueService,
  type PortalQueueRequestContext,
} from "./authority-portal-queue.service.js";
import {
  toPortalDashboardDto,
  toPortalPresentationHistoryDto,
  toPortalPresentationItemDto,
  toPortalPresentationPageDto,
  toPortalQueuePageDto,
  toPortalQueuesMetadataDto,
  type PortalQueueMetadataDto,
} from "./authority-portal.dto.js";
import { parseQueuePagination } from "./authority-portal.validators.js";
import { PORTAL_PRESENTATION_STATES } from "./authority-portal-queue.repository.js";

export type AuthorityPortalQueueServiceResolver = () => Promise<AuthorityPortalQueueService>;

// Respostas UNIFORMES (mesmos corpos das demais rotas do portal — sem oráculo): sessão inválida/credencial
// não-ACTIVE ⇒ 401 SESSION_INVALID_BODY; abuso ⇒ 429; paginação inválida ⇒ 400 genérico.
export class AuthorityPortalQueueController {
  constructor(private readonly resolveQueueService: AuthorityPortalQueueServiceResolver) {}

  async queues(request: Request): Promise<ControllerResult> {
    const ctx = this.context(request);
    if ("status" in ctx) return ctx;
    const service = await this.resolveQueueService();
    const result = await service.queues(ctx);
    if (result.kind !== "ok") return this.deny(result.kind);
    return { status: 200, body: { data: toPortalQueuesMetadataDto(result.value.queues as readonly PortalQueueMetadataDto[]) } };
  }

  async listQueue(request: Request, queueId: string): Promise<ControllerResult> {
    if (!isPortalQueueId(queueId)) {
      return { status: 400, body: { error: { code: "BAD_REQUEST", message: "Requisição inválida." } } };
    }
    const ctx = this.context(request);
    if ("status" in ctx) return ctx;
    const service = await this.resolveQueueService();
    const result = await service.listQueue(ctx, queueId);
    if (result.kind !== "ok") return this.deny(result.kind);
    return { status: 200, body: { data: toPortalQueuePageDto(result.value) } };
  }

  async cep(request: Request, lookup: (cep: string) => Promise<unknown>): Promise<ControllerResult> {
    const ctx = this.context(request);
    if ("status" in ctx) return ctx;
    const service = await this.resolveQueueService();
    const result = await service.allowCepLookup(ctx);
    if (result.kind !== "ok") return this.deny(result.kind);
    try {
      return { status: 200, body: { data: await lookup(String(request.params.cep ?? "")) } };
    } catch (error) {
      if (!(error instanceof CepError)) throw error;
      return { status: error.statusCode, body: { error: { code: error.code, message: error.message } } };
    }
  }

  async presentations(request: Request): Promise<ControllerResult> {
    const ctx = this.context(request);
    if ("status" in ctx) return ctx;
    const requestedState = request.query.state;
    const state = PORTAL_PRESENTATION_STATES.find(value => value === requestedState);
    if (requestedState !== undefined && state === undefined) {
      return { status: 400, body: { error: { code: "BAD_REQUEST", message: "Requisição inválida." } } };
    }
    const service = await this.resolveQueueService();
    const result = await service.presentations(ctx, state);
    if (result.kind !== "ok") return this.deny(result.kind);
    return { status: 200, body: { data: toPortalPresentationPageDto(result.value) } };
  }

  async presentation(request: Request, includeHistory = false): Promise<ControllerResult> {
    const service = await this.resolveQueueService();
    const result = await service.presentation({
      authorization: authorization(request), ip: clientIp(request), userAgent: userAgent(request),
    }, {
      processId: String(request.params.processId ?? ""),
      presentationId: String(request.params.presentationId ?? ""),
    }, includeHistory);
    if (result.kind === "not_found") {
      return { status: 404, body: { error: { code: "NOT_FOUND", message: "Recurso não encontrado." } } };
    }
    if (result.kind !== "ok") return this.deny(result.kind);
    const data = includeHistory
      ? toPortalPresentationHistoryDto(result.value.history)
      : toPortalPresentationItemDto(result.value.row);
    return { status: 200, body: { data } };
  }

  async dashboard(request: Request): Promise<ControllerResult> {
    const ctx = this.context(request);
    if ("status" in ctx) return ctx;
    const service = await this.resolveQueueService();
    const result = await service.dashboard(ctx);
    if (result.kind !== "ok") return this.deny(result.kind);
    return { status: 200, body: { data: toPortalDashboardDto(result.value.queues) } };
  }

  // Paginação inválida ⇒ 400 GENÉRICO (erro de formato independe da sessão → não é oráculo). O `handle()`
  // das rotas traduziria qualquer throw em 500, então o 400 é resolvido AQUI e devolvido como resultado.
  private context(request: Request): PortalQueueRequestContext | ControllerResult {
    try {
      const pagination = parseQueuePagination((request.query ?? {}) as Record<string, unknown>);
      return {
        authorization: authorization(request),
        ip: clientIp(request),
        userAgent: userAgent(request),
        pagination,
      };
    } catch (error) {
      if (error instanceof AuthorityPortalBadRequestError) {
        return { status: 400, body: { error: { code: "BAD_REQUEST", message: "Requisição inválida." } } };
      }
      throw error;
    }
  }

  private deny(kind: "session_invalid" | "rate_limited"): ControllerResult {
    return kind === "rate_limited"
      ? { status: 429, body: RATE_LIMITED_BODY }
      : { status: 401, body: SESSION_INVALID_BODY };
  }
}

// ── B-LEG-M10-02a — chamados do órgão e confirmação de chegada ────────────────────────────────────────────────
import type { AuthorityRemovalCallsService } from "./authority-removal-calls.service.js";
import { toAuthorityCallsPageDto } from "./authority-portal.dto.js";
import { parseCallSituation, type QueuePagination } from "./authority-portal.validators.js";
import type { AuthorityCallSituation } from "./authority-removal-calls.types.js";

export type AuthorityRemovalCallsServiceResolver = () => Promise<AuthorityRemovalCallsService>;

export class AuthorityRemovalCallsController {
  constructor(private readonly resolveCallsService: AuthorityRemovalCallsServiceResolver) {}

  async list(request: Request): Promise<ControllerResult> {
    let query: QueuePagination & { readonly situation?: AuthorityCallSituation };
    try {
      query = { ...parseQueuePagination(request.query), situation: parseCallSituation(request.query.situation) };
    } catch (error) {
      if (error instanceof AuthorityPortalBadRequestError) return { status: 400, body: BAD_REQUEST_BODY };
      throw error;
    }
    const service = await this.resolveCallsService();
    const result = await service.listRemovalCalls(this.context(request), query);
    if (result.kind === "session_invalid") return { status: 401, body: SESSION_INVALID_BODY };
    if (result.kind === "rate_limited") return { status: 429, body: RATE_LIMITED_BODY };
    return { status: 200, body: { data: toAuthorityCallsPageDto(result.value, query, result.now) } };
  }

  async confirmArrival(request: Request): Promise<ControllerResult> {
    const callId = String(request.params.callId ?? "");
    const service = await this.resolveCallsService();
    const result = await service.confirmRemovalArrival(this.context(request), callId);
    switch (result.kind) {
      case "confirmed":
      case "already_confirmed":
        return {
          status: 200,
          body: {
            data: {
              callId: callId.toLowerCase(),
              alreadyConfirmed: result.kind === "already_confirmed",
              authorityArrival: { confirmed: true, confirmedAt: result.confirmedAt.toISOString(), canConfirm: false },
            },
          },
        };
      case "call_cancelled":
        return { status: 409, body: { error: { code: "CONFLICT", reason: "call_cancelled", message: "Este chamado foi encerrado pelo pátio." } } };
      case "call_not_dispatched":
        return { status: 409, body: { error: { code: "CONFLICT", reason: "call_not_dispatched", message: "Este chamado ainda não tem guincho designado." } } };
      case "not_found":
        return { status: 404, body: { error: { code: "NOT_FOUND", message: "Recurso não encontrado." } } };
      case "session_invalid":
        return { status: 401, body: SESSION_INVALID_BODY };
      case "rate_limited":
        return { status: 429, body: RATE_LIMITED_BODY };
    }
  }

  private context(request: Request) {
    return { authorization: authorization(request), ip: clientIp(request), userAgent: userAgent(request) };
  }
}

// ── B-LEG-M13-05a — controller do EDITAL mensal da autoridade (reports:org:read CONTRATUAL) ─────────────────
import {
  AuthorityReportService,
  type PortalReportRequestContext,
  type PortalMonthlyInformationOperation,
} from "./authority-report.service.js";
import {
  NOTIFICATION_EDICT_STATUSES,
  type NotificationEdictStatus,
} from "../reports/notification-edict.types.js";
import { ReportError, type ReportExportFile } from "../reports/report.types.js";
import { parseJobId } from "../reports/report.validators.js";
import { parseMonthlyAuthorityFilters } from "../reports/monthly-authority.validators.js";

export type AuthorityReportServiceResolver = () => Promise<AuthorityReportService>;

// Resultado do /print: 200 carrega o documento (ReportExportFile, servido pelo handler DEDICADO da rota com CSP
// `sandbox`); 400/401/429 carregam corpo JSON uniforme (mesmos corpos das demais rotas do portal).
export type AuthorityEdictPrintResult = {
  readonly status: number;
  readonly body?: unknown;
  readonly file?: ReportExportFile;
};

const EDICT_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

function isControllerResult(value: PortalReportRequestContext | ControllerResult): value is ControllerResult {
  return typeof value.status === "number";
}

export class AuthorityReportController {
  constructor(private readonly resolveReportService: AuthorityReportServiceResolver) {}

  async monthlyEdicts(request: Request, pdf = false): Promise<AuthorityEdictPrintResult> {
    // O PDF só sai para a relação conferida: o pedido leva a marca que veio na prévia.
    const mark = pdf ? parseNoticeEdictConferenceMark(request.query.conference_mark) : null;
    try {
      if (Object.keys(request.query).some((key) => key !== "month" && !(pdf && key === "conference_mark"))) throw new AuthorityPortalBadRequestError();
      if (pdf && !mark) throw new AuthorityPortalBadRequestError();
      parseNotificationEdictMonth(request.query.month);
    } catch {
      return { status: 400, body: { error: { code: "BAD_REQUEST", message: "Requisição inválida." } } };
    }
    const ctx = this.context(request);
    if (isControllerResult(ctx)) return ctx;
    const result = await (await this.resolveReportService()).monthlyEdicts(ctx);
    if (result.kind !== "ok") return this.deny(result.kind);
    if (mark) return buildNoticeEdictPdf(result.value, mark);
    return { status: 200, body: { data: result.value } };
  }

  async monthlyInformation(request: Request, kind: PortalMonthlyInformationOperation["kind"]): Promise<AuthorityEdictPrintResult> {
    try {
      const operation = monthlyInformationOperation(request, kind);
      const service = await this.resolveReportService();
      const result = await service.monthlyInformation({
        authorization: authorization(request), ip: clientIp(request), userAgent: userAgent(request),
      }, operation);
      if (result.kind !== "ok") return this.deny(result.kind);
      if (!("status" in result.value)) return { status: 200, body: { data: result.value } };
      const { status, file, jobId } = result.value;
      return file ? { status, file } : { status, body: { data: { status: "queued", export_job_id: jobId } } };
    } catch (error) {
      if (error instanceof ReportError && error.statusCode === 404) {
        return { status: 404, body: { error: { code: "NOT_FOUND", message: "A exportação não foi encontrada." } } };
      }
      if (error instanceof AuthorityPortalBadRequestError || (error instanceof ReportError && error.statusCode === 400)) {
        return { status: 400, body: { error: { code: "BAD_REQUEST", message: "Requisição inválida." } } };
      }
      throw error;
    }
  }

  async listEdicts(request: Request): Promise<ControllerResult> {
    const ctx = this.context(request);
    if (isControllerResult(ctx)) return ctx;
    const service = await this.resolveReportService();
    const result = await service.listEdicts(ctx);
    if (result.kind !== "ok") return this.deny(result.kind);
    return { status: 200, body: { data: result.value } };
  }

  async printEdicts(request: Request): Promise<AuthorityEdictPrintResult> {
    const ctx = this.context(request);
    if (isControllerResult(ctx)) return { status: ctx.status, body: ctx.body };
    const service = await this.resolveReportService();
    const result = await service.printEdicts(ctx);
    if (result.kind !== "ok") return this.deny(result.kind);
    return { status: 200, file: result.value };
  }

  // Filtro de FORMATO ⇒ 400 GENÉRICO (independe da sessão → não é oráculo). Só mês + status + paginação são
  // lidos; `month` é obrigatório (competência civil); branch/yard do cliente são IGNORADOS (não ampliam o escopo).
  private context(request: Request): PortalReportRequestContext | (ControllerResult & { readonly body: unknown }) {
    try {
      const query = (request.query ?? {}) as Record<string, unknown>;
      const month = query.month;
      if (typeof month !== "string" || !EDICT_MONTH.test(month.trim())) {
        throw new AuthorityPortalBadRequestError();
      }
      let status: NotificationEdictStatus | undefined;
      if (query.status !== undefined) {
        if (typeof query.status !== "string" || !(NOTIFICATION_EDICT_STATUSES as readonly string[]).includes(query.status)) {
          throw new AuthorityPortalBadRequestError();
        }
        status = query.status as NotificationEdictStatus;
      }
      const pagination = parseQueuePagination(query);
      return {
        authorization: authorization(request),
        ip: clientIp(request),
        userAgent: userAgent(request),
        month: month.trim(),
        ...(status !== undefined ? { status } : {}),
        limit: pagination.limit,
        offset: pagination.offset,
      };
    } catch (error) {
      if (error instanceof AuthorityPortalBadRequestError) {
        return { status: 400, body: { error: { code: "BAD_REQUEST", message: "Requisição inválida." } } };
      }
      throw error;
    }
  }

  private deny(kind: "session_invalid" | "rate_limited"): ControllerResult {
    return kind === "rate_limited"
      ? { status: 429, body: RATE_LIMITED_BODY }
      : { status: 401, body: SESSION_INVALID_BODY };
  }
}

function monthlyInformationOperation(request: Request, kind: PortalMonthlyInformationOperation["kind"]): PortalMonthlyInformationOperation {
  const query = request.query;
  if (kind === "job") {
    if (Object.keys(query).length > 0) throw new AuthorityPortalBadRequestError();
    return { kind, jobId: parseJobId(request.params.exportJobId) };
  }
  if (query.branchId !== undefined || query.origin !== undefined) throw new AuthorityPortalBadRequestError();
  const filters = parseMonthlyAuthorityFilters(query);
  return kind === "list" ? { kind, filters, page: parseQueuePagination(query) } : { kind, filters };
}

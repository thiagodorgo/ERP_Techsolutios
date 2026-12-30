import { createHash, randomUUID } from "node:crypto";

import type { Request, Response } from "express";

import { createLogger } from "../../infra/logging/logger.js";
import { localDateStr } from "../../utils/local-calendar.js";
import type { ImpoundPaymentService } from "../impound-payments/impound-payment.service.js";
import { ImpoundPaymentError, type PublicPaymentAction, type PublicPaymentMethod, type PublicPaymentSession } from "../impound-payments/impound-payment.types.js";
import { AntiAbuse, OWNER_ANTI_ABUSE_DEFAULTS, ipHash, sessionRateKey, type PortalAccessLogRepository } from "../portal-shared/index.js";
import { resolveOwnerPaymentLink, signOwnerPaymentSession, type OwnerPaymentLinkClaims } from "../portal-shared/portal-session.js";
import { formatMoneyLabel } from "./owner-portal.dto.js";
import type { OwnerPortalChargePort } from "./owner-portal.service.js";
import { readBearerToken, resolveOwnerSession } from "./owner-portal.session.js";
import { OwnerPortalBadRequestError, parseOwnerPaymentAction } from "./owner-portal.validators.js";

type PaymentService = Pick<ImpoundPaymentService, "projectPublicPayment" | "readPublicPayment">;
type Amounts = Awaited<ReturnType<PaymentService["projectPublicPayment"]>>;
type PublicView = Awaited<ReturnType<PaymentService["readPublicPayment"]>>;
type PublicRoutePayments = PaymentService & Pick<ImpoundPaymentService, "createOrReplayPublicView" | "readPublicCheckout" | "requeryPublicPayment">;
type PaymentAudit = "PAYMENT_PROJECTED" | "PAYMENT_INTENT_REQUESTED" | "PAYMENT_REQUERY_REQUESTED" | "PAYMENT_CONFIRMED_VIEWED";

export type OwnerPortalPaymentOptions = {
  readonly tenantId: string;
  readonly sessionSecret: string;
  readonly logSecret: string;
  readonly supportsPublicPix?: boolean;
  readonly resolvePayments: () => Promise<PublicRoutePayments>;
  readonly resolveCharges?: () => Promise<Pick<OwnerPortalChargePort, "getPublicItemizedSummary">>;
  readonly resolveAudit: () => Promise<PortalAccessLogRepository>;
  readonly now?: () => number;
};

function toAmountLabels(amounts: Amounts) {
  const { yardAmountCents, platformFeeCents, providerFeeCents, totalPayableCents, currency } = amounts;
  return {
    yardAmountLabel: formatMoneyLabel(yardAmountCents, currency),
    platformFeeLabel: formatMoneyLabel(platformFeeCents, currency),
    providerFeeLabel: formatMoneyLabel(providerFeeCents, currency),
    totalPayableLabel: formatMoneyLabel(totalPayableCents, currency),
  };
}

export function createOwnerPortalPayment(payments: PaymentService) {
  return {
    async project(session: PublicPaymentSession, method: PublicPaymentMethod, asOf?: string) {
      const projection = await payments.projectPublicPayment(session, method, asOf);
      return { method, ...toAmountLabels(projection) };
    },
    async getCurrent(session: PublicPaymentSession) { return toPublicView(await payments.readPublicPayment(session)); },
  };
}

function toPublicView(view: PublicView) {
  return {
    method: view.method,
    status: view.status,
    expiresAt: view.expiresAt,
    ...toAmountLabels(view),
    ...(view.pixCopyPaste ? { pixCopyPaste: view.pixCopyPaste } : {}),
    checkoutAvailable: view.checkoutAvailable,
    // `paidCents` guarda só o valor do serviço. O que a pessoa pagou inclui a taxa e a tarifa cobradas junto.
    ...(view.paidCents !== undefined ? {
      paidAmountLabel: formatMoneyLabel(view.paidCents + view.totalPayableCents - view.yardAmountCents, view.currency),
    } : {}),
    ...(view.paidAt ? { paidAt: view.paidAt } : {}),
  };
}

const logger = createLogger();
const CHECKOUT_PASSAGE_HEADER = "X-Owner-Checkout-Passage";
const CHECKOUT_PATH = "/portal/v1/owner/payment-intent/checkout";
const CHECKOUT_TTL_MS = 60_000;
const CHECKOUT_COOKIE_OPTIONS = { httpOnly: true, secure: true, sameSite: "strict", path: CHECKOUT_PATH } as const;
const CHECKOUT_MAX_PASSAGES = 10_000;

type CheckoutPassage = PublicPaymentSession & {
  readonly intentId: string;
  readonly sessionDigest: string;
  readonly browserProof: string;
  readonly expiresAt: number;
};

function checkoutCookieName(passage: string) {
  return `owner_checkout_${passage}`;
}

function digestBearer(bearer: string) {
  return createHash("sha256").update(bearer).digest("hex");
}

const CHARGE_LABELS = { REMOVAL: "Remoção", DAILY: "Diárias de estada", ADDITIONAL: "Encargos adicionais" } as const;

function publicError(response: Response, status: number) {
  const messages: Readonly<Record<number, readonly [string, string]>> = {
    400: ["BAD_REQUEST", "Requisição inválida."],
    401: ["SESSION_INVALID", "Sua consulta expirou por segurança. Refaça a consulta."],
    404: ["NOT_FOUND", "Pagamento indisponível nesta consulta."],
    409: ["PAYMENT_CONFLICT", "Atualize a situação do pagamento antes de tentar novamente."],
    422: ["PAYMENT_UNAVAILABLE", "Não há pagamento disponível para esta solicitação."],
    429: ["RATE_LIMITED", "Muitas tentativas. Tente novamente mais tarde."],
    503: ["PAYMENT_UNAVAILABLE", "Não foi possível consultar o pagamento agora."],
  };
  const [code, message] = messages[status] ?? ["PORTAL_ERROR", "Não foi possível processar a solicitação."];
  response.status(status).json({ error: { code, message } });
}

export class OwnerPortalPaymentController {
  private readonly passages = new Map<string, CheckoutPassage>();
  private readonly limits = {
    project: new AntiAbuse(OWNER_ANTI_ABUSE_DEFAULTS),
    read: new AntiAbuse(OWNER_ANTI_ABUSE_DEFAULTS),
    requery: new AntiAbuse(OWNER_ANTI_ABUSE_DEFAULTS),
    create: new AntiAbuse(OWNER_ANTI_ABUSE_DEFAULTS),
    handoff: new AntiAbuse(OWNER_ANTI_ABUSE_DEFAULTS),
    checkout: new AntiAbuse(OWNER_ANTI_ABUSE_DEFAULTS),
    qr: new AntiAbuse(OWNER_ANTI_ABUSE_DEFAULTS),
  };

  constructor(private readonly options: OwnerPortalPaymentOptions) {}

  project(request: Request, response: Response) {
    return this.authorized(request, response, "project", async (session, ip) => {
      const date = request.query.asOf;
      if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return publicError(response, 400);
      const parsed = new Date(`${date}T00:00:00Z`);
      if (!Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== date) return publicError(response, 400);
      const now = new Date(this.options.now?.() ?? Date.now());
      // Hoje é o débito vigente. Amanhã é a projeção do motor de diárias da cobrança, nunca o valor de hoje repetido.
      const today = localDateStr(now, "America/Sao_Paulo");
      const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
      if ((date !== today && date !== tomorrow) || !this.options.resolveCharges) return publicError(response, 422);
      const asOf = date === today ? undefined : date;
      const payments = createOwnerPortalPayment(await this.options.resolvePayments());
      const quote = (method: PublicPaymentMethod) => payments.project(session, method, asOf).catch(error => {
        if (error instanceof ImpoundPaymentError && error.statusCode === 422) return null;
        throw error;
      });
      const pix = this.options.supportsPublicPix ? await quote("pix") : null;
      const card = await quote("credit_card");
      if (!pix && !card) return publicError(response, 422);
      const charges = await this.options.resolveCharges();
      const summary = await charges.getPublicItemizedSummary(session.tenantId, session.processId, now, asOf);
      const due = formatMoneyLabel(summary.totalDueCents, summary.currency);
      if (summary.underReview || [pix, card].some(value => value && value.yardAmountLabel !== due)) {
        return publicError(response, 409);
      }
      const items = summary.items.map(item => ({
        label: CHARGE_LABELS[item.kind],
        quantity: item.count,
        subtotalLabel: formatMoneyLabel(item.subtotalCents, summary.currency),
      }));
      await this.audit("PAYMENT_PROJECTED", session, ip);
      response.json({ data: { asOf: date, items, yardAmountLabel: due, methods: { pix, credit_card: card } } });
    });
  }

  read(request: Request, response: Response) {
    return this.authorized(request, response, "read", async (session, ip, binding) => {
      const payments = await this.options.resolvePayments();
      const view = toPublicView(await payments.readPublicPayment(session, binding));
      if (view.paidAmountLabel) await this.audit("PAYMENT_CONFIRMED_VIEWED", session, ip);
      response.json({ data: view });
    });
  }

  create(request: Request, response: Response) {
    return this.authorized(request, response, "create", async (session, ip) => {
      const action = parseOwnerPaymentAction(request.body);
      if (action.method === "pix" && !this.options.supportsPublicPix) return publicError(response, 422);
      const payments = await this.options.resolvePayments();
      const view = toPublicView(await payments.createOrReplayPublicView(session, {
        method: action.method,
        clientActionId: action.clientActionId, // B-LEG-M03-07 public replay
      } satisfies PublicPaymentAction));
      await this.audit("PAYMENT_INTENT_REQUESTED", session, ip);
      response.json({ data: view });
    });
  }

  requery(request: Request, response: Response) {
    return this.authorized(request, response, "requery", async (session, ip, binding) => {
      if (request.body !== undefined && (request.body === null || typeof request.body !== "object"
        || Array.isArray(request.body) || Object.keys(request.body).length !== 0)) return publicError(response, 400);
      const payments = await this.options.resolvePayments();
      await payments.requeryPublicPayment(session, binding);
      // Só a releitura do livro após o aplicador autoriza mostrar confirmação ao pagador.
      const view = toPublicView(await payments.readPublicPayment(session, binding));
      await this.audit("PAYMENT_REQUERY_REQUESTED", session, ip);
      if (view.paidAmountLabel) await this.audit("PAYMENT_CONFIRMED_VIEWED", session, ip);
      response.json({ data: view });
    });
  }

  handoff(request: Request, response: Response) {
    return this.authorized(request, response, "handoff", async (session, _ip, binding, bearer) => {
      if (request.body !== undefined && (request.body === null || typeof request.body !== "object"
        || Array.isArray(request.body) || Object.keys(request.body).length !== 0)) return publicError(response, 400);
      const payments = await this.options.resolvePayments();
      if (binding && binding.method !== "credit_card") return publicError(response, 404);
      const { intentId } = await payments.readPublicCheckout(session, binding?.intentId);
      const now = this.options.now?.() ?? Date.now();
      if (this.passages.size >= CHECKOUT_MAX_PASSAGES) {
        for (const [id, entry] of this.passages) {
          if (entry.expiresAt <= now) this.passages.delete(id);
        }
        if (this.passages.size >= CHECKOUT_MAX_PASSAGES) return publicError(response, 503);
      }
      const passage = randomUUID();
      const browserProof = randomUUID();
      this.passages.set(passage, {
        ...session, intentId, browserProof, sessionDigest: digestBearer(bearer), expiresAt: now + CHECKOUT_TTL_MS,
      });
      response.cookie(checkoutCookieName(passage), browserProof, { ...CHECKOUT_COOKIE_OPTIONS, maxAge: CHECKOUT_TTL_MS });
      response.set(CHECKOUT_PASSAGE_HEADER, passage).status(204).end();
    });
  }

  async qr(request: Request, response: Response) {
    const ip = this.ip(request);
    if (!this.allow("qr", "anon", ip)) return publicError(response, 429);
    const { body } = request;
    if (typeof body?.code !== "string" || body.code.length > 4096 || Object.keys(body).length !== 1) {
      return publicError(response, 400);
    }
    const claims = await resolveOwnerPaymentLink(body.code, this.options.sessionSecret);
    if (!claims) return publicError(response, 401);
    if (claims.tenantId !== this.options.tenantId) return publicError(response, 404);
    try {
      const payments = await this.options.resolvePayments();
      await payments.readPublicPayment({ tenantId: this.options.tenantId, processId: claims.processId }, claims);
      response.json({ data: { session: await signOwnerPaymentSession(claims, this.options.sessionSecret) } });
    } catch (error) {
      this.respondError(response, error);
    }
  }

  checkout(request: Request, response: Response) {
    const { passage, session: token } = request.body ?? {};
    const valid = request.is("application/x-www-form-urlencoded")
      && typeof passage === "string" && /^[0-9a-f-]{36}$/.test(passage)
      && typeof token === "string" && token.length > 0 && token.length <= 4096
      && Object.keys(request.body).length === 2;

    return this.authorized(request, response, "checkout", async (session, _ip, binding, bearer) => {
      const entry = this.passages.get(passage);
      const cookie = checkoutCookieName(passage);
      const cookies = request.headers.cookie?.split(";").map(part => part.trim()).filter(part => part.startsWith(`${cookie}=`));
      const now = this.options.now?.() ?? Date.now();
      if (!entry || entry.expiresAt <= now || entry.tenantId !== session.tenantId || entry.processId !== session.processId
        || entry.sessionDigest !== digestBearer(bearer) || (binding && binding.method !== "credit_card")
        || cookies?.length !== 1 || cookies[0] !== `${cookie}=${entry.browserProof}`) {
        return publicError(response, 404);
      }
      // Consome antes do primeiro await. Tentativas simultâneas só leem uma vez a intenção.
      this.passages.delete(passage);
      response.clearCookie(cookie, CHECKOUT_COOKIE_OPTIONS);
      const payments = await this.options.resolvePayments();
      const { url } = await payments.readPublicCheckout(session, entry.intentId);
      response.set("Referrer-Policy", "no-referrer").status(303).location(url).end();
    }, valid ? `Bearer ${token}` : "");
  }

  private ip(request: Request) {
    return ipHash(this.options.logSecret, request.ip ?? request.socket.remoteAddress ?? "unknown");
  }

  private allow(operation: keyof OwnerPortalPaymentController["limits"], key: string, ip: string) {
    return !this.limits[operation].checkReadRate(key, ip, this.options.now?.() ?? Date.now()).limited;
  }

  private async authorized(
    request: Request, response: Response, operation: keyof OwnerPortalPaymentController["limits"],
    work: (session: PublicPaymentSession, ip: string, binding: OwnerPaymentLinkClaims | undefined, bearer: string) => Promise<void>,
    authorization = request.get("authorization"),
  ) {
    const ip = this.ip(request);
    const owner = await resolveOwnerSession(authorization, this.options.sessionSecret);
    const bearer = readBearerToken(authorization);
    const binding = !owner && bearer && (operation === "read" || operation === "requery" || operation === "handoff" || operation === "checkout")
      ? await resolveOwnerPaymentLink(bearer, this.options.sessionSecret, true)
      : undefined;
    const claims = owner ?? binding;
    const key = claims ? sessionRateKey(this.options.logSecret, claims.processId) : "anon";
    if (!this.allow(operation, key, ip)) return publicError(response, 429);
    if (!claims || !bearer) return publicError(response, 401);
    if (binding && binding.tenantId !== this.options.tenantId) return publicError(response, 404);
    try {
      await work({ tenantId: this.options.tenantId, processId: claims.processId }, ip, binding, bearer);
    } catch (error) {
      this.respondError(response, error);
    }
  }

  private respondError(response: Response, error: unknown) {
    if (error instanceof OwnerPortalBadRequestError) return publicError(response, 400);
    if (error instanceof ImpoundPaymentError && error.reason === "card_installments_not_allowed") {
      response.status(422).json({ error: {
        code: "CARD_INSTALLMENTS_NOT_ALLOWED", message: "O pagamento com cartão está disponível somente à vista, em uma parcela.",
      } });
      return;
    }
    if (error instanceof ImpoundPaymentError && [400, 404, 409, 422, 503].includes(error.statusCode)) {
      return publicError(response, error.statusCode);
    }
    logger.error("Falha ao processar pagamento do portal.");
    publicError(response, 500);
  }

  private async audit(action: PaymentAudit, session: PublicPaymentSession, ipHash: string) {
    try {
      const audit = await this.options.resolveAudit();
      await audit.append({
        tenantId: session.tenantId, processId: session.processId,
        action, ipHash, portal: "OWNER", outcome: "AUTHORIZED", occurredAt: new Date(),
      });
    } catch {
      // A intenção já foi efetivada. Falha de auditoria posterior não transforma sucesso em erro para o pagador.
      logger.error({ action }, "Falha ao gravar auditoria de pagamento do portal.");
    }
  }
}

import type { Request, RequestHandler, Response } from "express";
import { sendPasswordWorkBusy } from "../../../infra/http/password-work.js";

import { isTransientDbError } from "../../../database/transient-db-error.js";
import { createLogger } from "../../../infra/logging/logger.js";
import { classifyPublicError, publicText } from "../../../infra/logging/public-error.js";
import { isStorageFailure } from "../../../infra/logging/storage-failure.js";
import { CoreSaasError } from "../types/core-saas.types.js";

// B-SEC-LOG-SANITIZA (H1): infra caída responde 500 com mensagem fixa (decisão do dono de 13/11); erro de driver, de
// sistema ou de SDK que não é queda responde 400 com mensagem fixa; o erro fica no log, saneado pela fábrica.
const INFRA_DOWN_STATUS = 500;
const UNEXPECTED_ERROR_MESSAGE = "Unexpected error.";
const INVALID_REQUEST_MESSAGE = "Invalid request.";
const STORAGE_FAILURE_MESSAGE = "O sistema não conseguiu guardar ou ler o arquivo. Tente de novo. Se continuar, avise o suporte.";
const logger = createLogger();

type RouteHandler = (request: Request, response: Response) => void;
type AsyncRouteHandler = (request: Request, response: Response) => Promise<void>;

export function handleRoute(handler: RouteHandler): RequestHandler {
  return (request, response) => {
    try {
      handler(request, response);
    } catch (error) {
      sendRouteError(response, error);
    }
  };
}

export function handleAsyncRoute(
  handler: AsyncRouteHandler,
  options: { readonly databaseBusyReason?: string } = {},
): RequestHandler {
  return async (request, response) => {
    try {
      await handler(request, response);
    } catch (error) {
      sendRouteError(response, error, options.databaseBusyReason);
    }
  };
}

export function sendRouteError(response: Response, error: unknown, databaseBusyReason?: string): void {
  if (sendPasswordWorkBusy(response, error)) return;
  if (error instanceof CoreSaasError) {
    response.status(error.statusCode).json({
      error: {
        code: error.code,
        reason: error.reason,
        message: publicText(error.message, UNEXPECTED_ERROR_MESSAGE),
      },
    });
    return;
  }

  if (isRouteError(error)) {
    response.status(error.statusCode).json({
      error: {
        code: error.code,
        reason: error.reason,
        message: publicText(error.message, UNEXPECTED_ERROR_MESSAGE),
        ...(error.field ? { field: error.field } : {}),
        ...(error.missingFields ? { fields: error.missingFields } : {}),
        ...(error.existingIdentityId ? { existingIdentityId: error.existingIdentityId } : {}),
      },
    });
    return;
  }

  const request = (response as { req?: Partial<Pick<Request, "method" | "originalUrl" | "url">> }).req;
  const url = request?.originalUrl ?? request?.url;
  const where = {
    ...(typeof request?.method === "string" ? { method: request.method } : {}),
    ...(typeof url === "string" ? { path: url.split("?")[0] } : {}),
  };

  if (databaseBusyReason && isTransientDbError(error)) {
    logger.warn({ err: error, ...where }, "route error: database contention");
    response.setHeader("Retry-After", "2");
    response.status(503).json({
      error: {
        code: "SERVICE_UNAVAILABLE",
        reason: databaseBusyReason,
        message: "O sistema está ocupado. Tente de novo em instantes.",
      },
    });
    return;
  }

  const errorClass = classifyPublicError(error);
  if (errorClass === "infra_down") {
    logger.error({ err: error, ...where }, "route error: infrastructure down");
    response.status(INFRA_DOWN_STATUS).json({
      error: {
        code: "INTERNAL_SERVER_ERROR",
        reason: "unknown_error",
        message: UNEXPECTED_ERROR_MESSAGE,
      },
    });
    return;
  }

  if (isStorageFailure(error)) {
    logger.error({ err: error, ...where }, "route error: file storage unavailable");
    response.status(500).json({
      error: {
        code: "INTERNAL_SERVER_ERROR",
        reason: "file_storage_unavailable",
        message: STORAGE_FAILURE_MESSAGE,
      },
    });
    return;
  }

  if (errorClass === "opaque") {
    logger.warn({ err: error, ...where }, "route error: driver, system or SDK error");
    response.status(400).json({
      error: {
        code: "BAD_REQUEST",
        reason: "invalid_request",
        message: INVALID_REQUEST_MESSAGE,
      },
    });
    return;
  }

  if (error instanceof Error) {
    response.status(400).json({
      error: {
        code: "BAD_REQUEST",
        reason: "invalid_request",
        message: publicText(error.message, INVALID_REQUEST_MESSAGE),
      },
    });
    return;
  }

  response.status(500).json({
    error: {
      code: "INTERNAL_SERVER_ERROR",
      reason: "unknown_error",
      message: "Unexpected error.",
    },
  });
}

export function readString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function readRouteParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? "" : value ?? "";
}

export function readStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function isRouteError(error: unknown): error is {
  readonly statusCode: number;
  readonly code: string;
  readonly reason: string;
  readonly message: string;
  readonly field?: string;
  readonly missingFields?: readonly string[];
  readonly existingIdentityId?: string;
} {
  return (
    typeof error === "object" &&
    error !== null &&
    "statusCode" in error &&
    "code" in error &&
    "reason" in error &&
    "message" in error &&
    typeof error.statusCode === "number" &&
    typeof error.code === "string" &&
    typeof error.reason === "string" &&
    typeof error.message === "string"
  );
}

import { createHash, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

import type { Request } from "express";

function normalizeIp(value: string): string | null {
  const unwrapped = value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
  const family = isIP(unwrapped);
  if (family === 0) return null;
  if (family === 4) return unwrapped;

  let canonical: string;
  try {
    const hostname = new URL(`http://[${unwrapped}]`).hostname;
    canonical = hostname.slice(1, -1).toLowerCase();
  } catch {
    return null;
  }

  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(canonical);
  if (!mapped) return canonical;

  const high = Number.parseInt(mapped[1], 16);
  const low = Number.parseInt(mapped[2], 16);
  return `${high >>> 8}.${high & 0xff}.${low >>> 8}.${low & 0xff}`;
}

/**
 * Resolve o IP do emissor sem habilitar `trust proxy` global no Express.
 *
 * Cada salto confiável acrescenta a própria entrada à direita do `X-Forwarded-For`: por isso o cliente fica na
 * `hops`-ésima posição contada da direita. Zero saltos nunca confia no cabeçalho. Cabeçalho ausente, curto ou com a
 * entrada selecionada inválida falha fechado para o endereço do socket.
 */
export function webhookClientIp(req: Request, trustedProxyHops: number): string {
  const rawSocketIp = req.socket.remoteAddress ?? "unknown";
  const socketIp = normalizeIp(rawSocketIp) ?? rawSocketIp;
  if (!Number.isInteger(trustedProxyHops) || trustedProxyHops <= 0) return socketIp;

  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded !== "string") return socketIp;
  const hops = forwarded.split(",").map((entry) => entry.trim());
  const candidate = hops.at(-trustedProxyHops);
  return candidate ? (normalizeIp(candidate) ?? socketIp) : socketIp;
}

/**
 * Chave de LIMITE de um endereço. Uma linha de internet recebe um bloco IPv6 /64 inteiro e pode trocar de endereço a cada
 * pedido; por isso o limite conta o bloco. IPv4 (e o que não é IP) fica como veio.
 */
export function rateLimitAddress(ip: string): string {
  const normalized = normalizeIp(ip);
  if (!normalized || !normalized.includes(":")) return normalized ?? ip;
  const [head, tail] = normalized.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = tail === undefined ? left : [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right];
  return `${groups.slice(0, 4).join(":")}::/64`;
}

export const EDGE_ORIGIN_HEADER = "x-erp-origem";

/**
 * IP do cliente na API, que recebe duas cadeias na mesma porta: cliente → balanceador (app e página de campo) e cliente →
 * CloudFront → balanceador (ERP web). O salto a mais só conta com a chave que o CloudFront acrescenta à origem; quem entra
 * direto no balanceador não a conhece e continua lido pela cadeia curta. Sem chave configurada, vale o número fixo.
 */
export function apiClientIp(req: Request, trustedProxyHops: number, edgeSecret: string): string {
  const presented = req.headers[EDGE_ORIGIN_HEADER];
  const throughEdge = trustedProxyHops > 0 && edgeSecret.length > 0 && typeof presented === "string"
    && timingSafeEqual(createHash("sha256").update(presented).digest(), createHash("sha256").update(edgeSecret).digest());
  return webhookClientIp(req, throughEdge ? trustedProxyHops + 1 : trustedProxyHops);
}

import type { Request } from "express";

/** Origem resumida (rede), sem guardar o endereço completo. */
export function requestIpPrefix(request: Request): string {
  const ip = request.ip || request.socket.remoteAddress || "";
  if (ip.includes(":")) {
    const parts = ip.replace(/^::ffff:/, "").split(":");
    if (parts.length > 2) return `${parts.slice(0, 4).join(":")}::/56`;
  }
  const octets = ip.replace(/^::ffff:/, "").split(".");
  return octets.length === 4 ? `${octets.slice(0, 3).join(".")}.0/24` : "unknown";
}

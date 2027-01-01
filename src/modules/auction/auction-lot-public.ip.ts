import type { Request } from "express";

/** Os 4 primeiros grupos do IPv6 por extenso: cortar a forma abreviada guardaria o endereço inteiro (`2001:db8::1`). */
function ipv6Network(ip: string): string {
  const [head, tail] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const zeros = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  return [...left, ...Array<string>(zeros).fill("0"), ...right].slice(0, 4).map((group) => group.padStart(4, "0")).join(":");
}

/** Origem resumida (rede), sem guardar o endereço completo. */
export function requestIpPrefix(request: Request): string {
  const ip = request.ip || request.socket.remoteAddress || "";
  if (ip.includes(":")) {
    const bare = ip.replace(/^::ffff:/, "");
    if (bare.split(":").length > 2) return `${ipv6Network(bare)}::/56`;
  }
  const octets = ip.replace(/^::ffff:/, "").split(".");
  return octets.length === 4 ? `${octets.slice(0, 3).join(".")}.0/24` : "unknown";
}

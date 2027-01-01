// Módulo PURO (sem import): quem só precisa da chave de limite não leva `node:net` para o próprio grafo de execução.

/** Forma canônica de um IPv6 (ou o IPv4 embutido em `::ffff:`); `null` quando o texto não é IPv6. */
export function canonicalIpv6(value: string): string | null {
  if (!value.includes(":") || !/^[0-9a-f:.]+$/i.test(value)) return null;
  let canonical: string;
  try {
    canonical = new URL(`http://[${value}]`).hostname.slice(1, -1).toLowerCase();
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
 * Chave de LIMITE de um endereço. Uma linha de internet recebe um bloco IPv6 /64 inteiro e pode trocar de endereço a cada
 * pedido; por isso o limite conta o bloco. IPv4 (e o que não é IP) fica como veio.
 */
export function rateLimitAddress(ip: string): string {
  const unwrapped = ip.startsWith("[") && ip.endsWith("]") ? ip.slice(1, -1) : ip;
  const normalized = canonicalIpv6(unwrapped);
  if (!normalized) return ip;
  if (!normalized.includes(":")) return normalized;
  const [head, tail] = normalized.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = tail === undefined ? left : [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right];
  return `${groups.slice(0, 4).join(":")}::/64`;
}

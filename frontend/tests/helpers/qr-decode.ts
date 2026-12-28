// Leitor de QR code dos testes: recebe os módulos (true = preto, sem a margem) e devolve o texto. ZERO dependência.
// Lê o que o gerador desenhou, sem dano: máscara, blocos intercalados e modo byte (ISO/IEC 18004). Não corrige erro.

const EC_PER_BLOCK: Record<string, readonly number[]> = {
  L: [7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22],
  M: [10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24],
  Q: [13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30],
  H: [17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24],
};
const BLOCKS: Record<string, readonly number[]> = {
  L: [1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6],
  M: [1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10],
  Q: [1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12],
  H: [1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18],
};
const ALIGNMENT = [[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50], [6, 30, 54], [6, 32, 58], [6, 34, 62], [6, 26, 46, 66], [6, 26, 48, 70]];
const MASKS: readonly ((y: number, x: number) => boolean)[] = [
  (y, x) => (y + x) % 2 === 0,
  (y) => y % 2 === 0,
  (_y, x) => x % 3 === 0,
  (y, x) => (y + x) % 3 === 0,
  (y, x) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0,
  (y, x) => ((y * x) % 2) + ((y * x) % 3) === 0,
  (y, x) => (((y * x) % 2) + ((y * x) % 3)) % 2 === 0,
  (y, x) => (((y + x) % 2) + ((y * x) % 3)) % 2 === 0,
];

export function decodeQr(modules: readonly (readonly boolean[])[]): string {
  const size = modules.length;
  const version = (size - 17) / 4;
  if (!Number.isInteger(version) || version < 1 || version > 15) throw new Error(`tamanho de QR fora do leitor: ${size}`);

  // Os 5 primeiros bits do formato, ao lado do canto de cima à esquerda: nível de correção e máscara.
  const format = [0, 1, 2, 3, 4].reduce((bits, x) => (bits << 1) | (modules[8][x] ? 1 : 0), 0) ^ 0b10101;
  const level = ["M", "L", "H", "Q"][format >> 3];
  const mask = MASKS[format & 7];

  const centers = ALIGNMENT[version];
  const last = centers.at(-1);
  const inAlignment = (y: number, x: number) =>
    centers.some((cy) => centers.some((cx) =>
      !((cy === 6 && cx === 6) || (cy === 6 && cx === last) || (cy === last && cx === 6)) && Math.abs(cy - y) <= 2 && Math.abs(cx - x) <= 2));
  const reserved = (y: number, x: number) =>
    (y < 9 && x < 9) || (y < 9 && x >= size - 8) || (y >= size - 8 && x < 9) || y === 6 || x === 6 ||
    (version >= 7 && ((y < 6 && x >= size - 11) || (x < 6 && y >= size - 11))) || inAlignment(y, x);

  const bits: number[] = [];
  let up = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const y = up ? size - 1 - step : step;
      for (const x of [right, right - 1]) if (!reserved(y, x)) bits.push(modules[y][x] !== mask(y, x) ? 1 : 0);
    }
    up = !up;
  }
  const codewords = Array.from({ length: Math.floor(bits.length / 8) }, (_, i) => bits.slice(i * 8, i * 8 + 8).reduce((n, bit) => (n << 1) | bit, 0));

  // Desfaz o intercalado: os blocos curtos vêm primeiro e têm um byte de dado a menos.
  const count = BLOCKS[level][version - 1];
  const short = Math.floor(codewords.length / count) - EC_PER_BLOCK[level][version - 1];
  const shortBlocks = count - (codewords.length % count);
  const blocks: number[][] = Array.from({ length: count }, () => []);
  let next = 0;
  for (let i = 0; i <= short; i++) for (let b = 0; b < count; b++) if (i < short || b >= shortBlocks) blocks[b].push(codewords[next++]);

  const data = blocks.flat().map((byte) => byte.toString(2).padStart(8, "0")).join("");
  if (data.slice(0, 4) !== "0100") throw new Error(`modo de QR fora do leitor: ${data.slice(0, 4)}`);
  const lengthBits = version < 10 ? 8 : 16;
  const length = Number.parseInt(data.slice(4, 4 + lengthBits), 2);
  const start = 4 + lengthBits;
  return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from({ length }, (_, i) => Number.parseInt(data.slice(start + i * 8, start + i * 8 + 8), 2)));
}

/** Os módulos a partir do desenho do `QRCodeSVG`: o 2º `path` lista retângulos `M x,y h l v1 H x z`. */
export function modulesFromPath(path: string, sizeWithMargin: number, margin: number): boolean[][] {
  const grid = Array.from({ length: sizeWithMargin }, () => Array<boolean>(sizeWithMargin).fill(false));
  for (const [, x, y, length] of path.matchAll(/M\s?(\d+)[ ,](\d+)\s?h(\d+)/g)) for (let i = 0; i < Number(length); i++) grid[Number(y)][Number(x) + i] = true;
  return grid.slice(margin, sizeWithMargin - margin).map((row) => row.slice(margin, sizeWithMargin - margin));
}

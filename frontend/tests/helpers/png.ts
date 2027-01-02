import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";

export interface PngImage {
  readonly width: number;
  readonly height: number;
  /** false quando o PNG não tem canal alfa (RGB puro). */
  readonly hasAlpha: boolean;
  /** [vermelho, verde, azul, alfa] do ponto. */
  readonly at: (x: number, y: number) => readonly [number, number, number, number];
}

/** Lê um PNG RGB ou RGBA de 8 bits, sem entrelaçamento, sem dependência. */
export function readPng(file: string): PngImage {
  const bytes = readFileSync(file);
  if (bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") throw new Error(`${file} não é PNG`);
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const colorType = bytes[25];
  if (bytes[24] !== 8 || (colorType !== 2 && colorType !== 6) || bytes[28] !== 0) throw new Error(`${file}: esperado RGB ou RGBA de 8 bits`);
  const chunks: Buffer[] = [];
  let transparencyChunk = false;
  for (let offset = 8; offset < bytes.length; ) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    if (type === "IDAT") chunks.push(bytes.subarray(offset + 8, offset + 8 + length));
    if (type === "tRNS") transparencyChunk = true;
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(chunks));
  const channels = colorType === 6 ? 4 : 3;
  const row = width * channels;
  const pixels = Buffer.alloc(row * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (row + 1)];
    for (let x = 0; x < row; x += 1) {
      const left = x >= channels ? pixels[y * row + x - channels] : 0;
      const up = y > 0 ? pixels[(y - 1) * row + x] : 0;
      const upLeft = y > 0 && x >= channels ? pixels[(y - 1) * row + x - channels] : 0;
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - upLeft)];
        predicted = a <= b && a <= c ? left : b <= c ? up : upLeft;
      }
      pixels[y * row + x] = (raw[y * (row + 1) + 1 + x] + predicted) & 255;
    }
  }
  return {
    width,
    height,
    hasAlpha: colorType === 6 || transparencyChunk,
    at: (x, y) => {
      const i = y * row + x * channels;
      return [pixels[i], pixels[i + 1], pixels[i + 2], channels === 4 ? pixels[i + 3] : 255];
    },
  };
}

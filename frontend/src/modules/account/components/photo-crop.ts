// B-CONFIGURACOES-USUARIO (F4) — a conta do recorte quadrado. O recorte é desenhado de novo num canvas e sai em JPG
// 512 × 512, sem os dados da câmera nem a localização.
export const PHOTO_SIDE = 512;
export const PHOTO_MAX_BYTES = 1024 * 1024;

export type CropFrame = { readonly zoom: number; readonly x: number; readonly y: number };

/** Onde desenhar a imagem num quadrado de lado `side`, sem deixar borda vazia. `x`/`y` em frações do lado. */
export function cropPlacement(imageWidth: number, imageHeight: number, side: number, frame: CropFrame) {
  const scale = (side / Math.min(imageWidth, imageHeight)) * frame.zoom;
  const width = imageWidth * scale;
  const height = imageHeight * scale;
  const maxX = (width - side) / 2 / side;
  const maxY = (height - side) / 2 / side;
  const x = Math.max(-maxX, Math.min(maxX, frame.x));
  const y = Math.max(-maxY, Math.min(maxY, frame.y));
  return { dx: (side - width) / 2 + x * side, dy: (side - height) / 2 + y * side, width, height, x, y };
}

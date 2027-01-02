// Caixas móveis: geometria pura (sem DOM). Porte de `moveCx` da maquete aprovada do Mapa Operacional:
// encaixe nas bordas e na vizinha, limite do palco e âncora no lado mais perto.

export const SNAP_DISTANCE = 18;
export const KEY_STEP = 24;
/** Distância de uma caixa encaixada até a borda do palco. */
export const EDGE_MARGIN = 12;
/** A caixa nunca passa deste limite da borda. */
export const STAGE_LIMIT = 4;
/** Vão entre duas caixas encaixadas. */
export const BOX_GAP = 8;

export type Size = { readonly width: number; readonly height: number };
export type Rect = Size & { readonly left: number; readonly top: number };
export type Anchored = {
  readonly ax: "l" | "r";
  readonly ay: "t" | "b";
  readonly x: number;
  readonly y: number;
};

const clamp = (value: number, max: number) => Math.max(STAGE_LIMIT, Math.min(value, max));

/** Quanto a caixa pode descer: sobre o canto inferior direito reservado (controles do mapa) ela para antes. */
export function bottomGap(left: number, width: number, stage: Size, reserved?: Size): number {
  return reserved && left + width > stage.width - reserved.width ? reserved.height : 0;
}

export function clampPoint(left: number, top: number, size: Size, stage: Size, reserved?: Size) {
  const x = clamp(left, stage.width - size.width - STAGE_LIMIT);
  const gap = bottomGap(x, size.width, stage, reserved);
  return { left: x, top: clamp(top, stage.height - size.height - (gap || STAGE_LIMIT)) };
}

/** Converte a posição ancorada (distância do lado guardado) no canto superior esquerdo, já dentro do palco. */
export function rectOf(anchor: Anchored, size: Size, stage: Size, reserved?: Size): Rect {
  const left = anchor.ax === "l" ? anchor.x : stage.width - size.width - anchor.x;
  const top = anchor.ay === "t" ? anchor.y : stage.height - size.height - anchor.y;
  return { ...clampPoint(left, top, size, stage, reserved), width: size.width, height: size.height };
}

/** Guarda o lado mais perto, para a caixa continuar ali quando a janela mudar de tamanho. */
export function anchorBox(left: number, top: number, size: Size, stage: Size): Anchored {
  const ax = left + size.width / 2 > stage.width / 2 ? "r" : "l";
  const ay = top + size.height / 2 > stage.height / 2 ? "b" : "t";
  return {
    ax,
    ay,
    x: ax === "l" ? left : stage.width - size.width - left,
    y: ay === "t" ? top : stage.height - size.height - top,
  };
}

export function snapPoint(left: number, top: number, size: Size, stage: Size, others: readonly Rect[], reserved?: Size) {
  let { left: x, top: y } = clampPoint(left, top, size, stage, reserved);
  const edgeX = stage.width - size.width - EDGE_MARGIN;
  const edgeY = stage.height - size.height - EDGE_MARGIN;
  if (x < EDGE_MARGIN + SNAP_DISTANCE) x = EDGE_MARGIN;
  if (stage.width - size.width - x < EDGE_MARGIN + SNAP_DISTANCE) x = edgeX;
  if (y < EDGE_MARGIN + SNAP_DISTANCE) y = EDGE_MARGIN;
  if (stage.height - size.height - y < EDGE_MARGIN + SNAP_DISTANCE) y = edgeY;
  const onSideEdge = x === EDGE_MARGIN || x === edgeX;
  const onTopEdge = y === EDGE_MARGIN || y === edgeY;
  for (const other of others) {
    if (!onSideEdge && Math.abs(x - other.left) < SNAP_DISTANCE) x = other.left;
    if (!onTopEdge && x < other.left + other.width && x + size.width > other.left) {
      if (Math.abs(y - (other.top + other.height + BOX_GAP)) < SNAP_DISTANCE) y = other.top + other.height + BOX_GAP;
      else if (Math.abs(y + size.height + BOX_GAP - other.top) < SNAP_DISTANCE) y = other.top - size.height - BOX_GAP;
    }
  }
  return clampPoint(x, y, size, stage, reserved);
}

export function moveBox({ left, top, size, stage, others = [], snap = true, reserved }: {
  readonly left: number;
  readonly top: number;
  readonly size: Size;
  readonly stage: Size;
  readonly others?: readonly Rect[];
  readonly snap?: boolean;
  readonly reserved?: Size;
}): Anchored {
  const point = snap ? snapPoint(left, top, size, stage, others, reserved) : clampPoint(left, top, size, stage, reserved);
  return anchorBox(point.left, point.top, size, stage);
}

export function overlaps(a: Rect, b: Rect): boolean {
  return a.left < b.left + b.width - 1 && b.left < a.left + a.width - 1
    && a.top < b.top + b.height - 1 && b.top < a.top + a.height - 1;
}

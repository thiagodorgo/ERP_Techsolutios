// Caixas móveis: estado (aberta, minimizada, posição, quem está na frente) de um conjunto de caixas num palco.
// Genérico: não conhece chamado nem despacho. As regras são funções puras; o hook só as aplica e guarda a escolha.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { KEY_STEP, moveBox, overlaps, rectOf, type Anchored, type Rect, type Size } from "./floating-boxes.geometry";
import { clearStoredBoxes, readStoredBoxes, writeStoredBoxes, type StoredBoxes } from "./floating-boxes.storage";

export type BoxDefault = Anchored & {
  readonly width: number;
  /** Altura máxima: a caixa encolhe quando o conteúdo é menor. */
  readonly height: number;
  readonly aberta: boolean;
  readonly min: boolean;
  readonly z: number;
};
export type Box = BoxDefault & {
  readonly movida: boolean;
  /** Recolhida porque outra caixa abriu por cima; nunca é gravada como escolha da pessoa. */
  readonly collapsedByOpening?: boolean;
};
export type Boxes = Readonly<Record<string, Box>>;
export type PlacedBoxes = Readonly<Record<string, Box & { readonly rect: Rect }>>;

const HEADER_HEIGHT = 40;
const FALLBACK_STAGE: Size = { width: 1200, height: 640 };

const topZ = (boxes: Boxes) => Math.max(0, ...Object.values(boxes).map((box) => box.z));

const patch = <B extends Boxes>(boxes: B, id: string, change: Partial<Box>): B => ({ ...boxes, [id]: { ...boxes[id], ...change } });

export function bringToFront<B extends Boxes>(boxes: B, id: string): B {
  const top = topZ(boxes);
  return boxes[id].z === top && Object.values(boxes).filter((box) => box.z === top).length === 1 ? boxes : patch(boxes, id, { z: top + 1 });
}

export function openBox<B extends Boxes>(boxes: B, id: string): B {
  return bringToFront(patch(boxes, id, { aberta: true, min: false, collapsedByOpening: false }), id);
}

export function closeBox<B extends Boxes>(boxes: B, id: string): B {
  return patch(boxes, id, { aberta: false });
}

export function toggleMinBox<B extends Boxes>(boxes: B, id: string): B {
  return patch(boxes, id, { min: !boxes[id].min, collapsedByOpening: false });
}

export function isCovered(boxes: PlacedBoxes, id: string): boolean {
  const mine = boxes[id];
  return Object.entries(boxes).some(([key, other]) => key !== id && other.aberta && other.z > mine.z && overlaps(mine.rect, other.rect));
}

/** Clique no botão da barra: coberta vem à frente; aberta fecha; minimizada ou fechada abre. */
export function barClick(boxes: PlacedBoxes, id: string): PlacedBoxes {
  const box = boxes[id];
  if (!box.aberta || box.min) return openBox(boxes, id);
  if (isCovered(boxes, id)) return bringToFront(boxes, id);
  return closeBox(boxes, id);
}

/** Ao abrir `opener`, recolhe os alvos que ela cobriria e que a pessoa não moveu. */
export function foldCovered(boxes: PlacedBoxes, opener: string, targets: readonly string[]): PlacedBoxes {
  let next = boxes;
  for (const id of targets) {
    const box = next[id];
    if (!box?.aberta || box.min || box.movida || !overlaps(box.rect, boxes[opener].rect)) continue;
    next = patch(next, id, {
      min: true,
      collapsedByOpening: true,
    });
  }
  return next;
}

export function unfoldAll<B extends Boxes>(boxes: B): B {
  let next = boxes;
  for (const [id, box] of Object.entries(boxes)) if (box.collapsedByOpening) next = patch(next, id, { min: false, collapsedByOpening: false });
  return next;
}

type Override = Partial<Box>;
type Overrides = Readonly<Record<string, Override>>;

/** Caixa que a pessoa não moveu segue o padrão da tela, que pode mudar com o conteúdo das vizinhas. */
const positionOf = (box: Box) => (box.movida ? { ax: box.ax, ay: box.ay, x: box.x, y: box.y } : {});

function toStored(boxes: Boxes): StoredBoxes {
  return Object.fromEntries(Object.entries(boxes).map(([id, box]) => [id, {
    ...positionOf(box), aberta: box.aberta,
    min: box.collapsedByOpening ? false : box.min, z: box.z, movida: box.movida,
  }]));
}

const toOverrides = (boxes: Boxes): Overrides =>
  Object.fromEntries(Object.entries(boxes).map(([id, box]) => [id, {
    ...positionOf(box), aberta: box.aberta, min: box.min, z: box.z, movida: box.movida,
    collapsedByOpening: box.collapsedByOpening,
  }]));

export function useStageSize(initial: Size = FALLBACK_STAGE) {
  const [size, setSize] = useState<Size>(initial);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((element: HTMLElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!element) return;
    const read = () => {
      const { clientWidth: width, clientHeight: height } = element;
      if (width > 0 && height > 0) setSize((current) => (current.width === width && current.height === height ? current : { width, height }));
    };
    read();
    if (typeof ResizeObserver !== "undefined") {
      observer.current = new ResizeObserver(read);
      observer.current.observe(element);
    }
  }, []);
  return [ref, size] as const;
}

export function useFloatingBoxes({ storageKey, ids, defaults, stage, transient = [], foldTargets = {}, reserved }: {
  readonly storageKey: string | null;
  readonly ids: readonly string[];
  readonly defaults: (stage: Size) => Readonly<Record<string, BoxDefault>>;
  readonly stage: Size;
  /** Caixas que sempre nascem fechadas (abertas só pela tela). */
  readonly transient?: readonly string[];
  readonly foldTargets?: Readonly<Record<string, readonly string[]>>;
  /** Canto inferior direito que nenhuma caixa cobre. */
  readonly reserved?: Size;
}) {
  const load = (key: string | null) => {
    const stored = readStoredBoxes(key, ids);
    return Object.fromEntries(Object.entries(stored).map(([id, box]) => {
      if (!transient.includes(id)) return [id, box];
      const { aberta: _aberta, ...rest } = box;
      return [id, rest];
    })) as Overrides;
  };
  const [state, setState] = useState<{ key: string | null; overrides: Overrides }>(() => ({ key: storageKey, overrides: load(storageKey) }));
  let current = state;
  if (state.key !== storageKey) {
    current = { key: storageKey, overrides: load(storageKey) };
    setState(current);
  }

  const merge = useCallback((overrides: Overrides): Boxes => {
    const base = defaults(stage);
    return Object.fromEntries(ids.map((id) => [id, { movida: false, ...base[id], ...overrides[id] }]));
  }, [defaults, ids, stage]);
  const boxes = useMemo(() => merge(current.overrides), [merge, current.overrides]);

  // Os gestos leem o estado mais novo, mesmo entre dois eventos antes de uma nova renderização.
  const live = useRef(current);
  live.current = current;
  const sizes = useRef(new Map<string, Size>());
  const barButtons = useRef(new Map<string, HTMLElement>());
  const dragOrigin = useRef<Overrides | null>(null);

  const sizeOf = useCallback((id: string, box: Box): Size =>
    sizes.current.get(id) ?? { width: box.width, height: box.min ? HEADER_HEIGHT : box.height }, []);

  const place = useCallback((source: Boxes): PlacedBoxes => Object.fromEntries(Object.entries(source).map(([id, box]) =>
    [id, { ...box, rect: rectOf(box, sizeOf(id, box), stage, reserved) }])), [reserved, sizeOf, stage]);

  const apply = useCallback((change: (boxes: PlacedBoxes) => Boxes, persist = true) => {
    const next = change(place(merge(live.current.overrides)));
    const updated = { key: live.current.key, overrides: toOverrides(next) };
    live.current = updated;
    setState(updated);
    if (persist) writeStoredBoxes(updated.key, toStored(next));
  }, [merge, place]);

  /** Abrir medindo pela altura declarada: a caixa ainda não foi desenhada. */
  const withOpening = useCallback((placed: PlacedBoxes, id: string): PlacedBoxes => {
    const targets = foldTargets[id];
    if (!targets) return placed;
    const box = placed[id];
    const opening = { ...placed, [id]: { ...box, rect: rectOf(box, { width: box.width, height: box.height }, stage, reserved) } };
    return foldCovered(opening, id, targets);
  }, [foldTargets, reserved, stage]);

  const open = useCallback((id: string) => apply((placed) => withOpening(openBox(placed, id), id)), [apply, withOpening]);

  const afterClose = useCallback((next: Boxes, id: string) => (foldTargets[id] ? unfoldAll(next) : next), [foldTargets]);

  const close = useCallback((id: string, options: { focusBar?: boolean } = {}) => {
    apply((placed) => afterClose(closeBox(placed, id), id));
    if (options.focusBar) barButtons.current.get(id)?.focus();
  }, [afterClose, apply]);

  const clickBar = useCallback((id: string) => apply((placed) => {
    const next = barClick(placed, id);
    if (!next[id].aberta) return afterClose(next, id);
    return !placed[id].aberta || placed[id].min ? withOpening(next, id) : next;
  }), [afterClose, apply, withOpening]);

  const front = useCallback((id: string) => {
    const before = merge(live.current.overrides);
    if (bringToFront(before, id) !== before) apply((placed) => bringToFront(placed, id));
  }, [apply, merge]);

  const toggleMin = useCallback((id: string) => apply((placed) => toggleMinBox(placed, id)), [apply]);

  const moveTo = useCallback((placed: PlacedBoxes, id: string, left: number, top: number, snap: boolean): Boxes => {
    const others = Object.entries(placed).filter(([key, box]) => key !== id && box.aberta).map(([, box]) => box.rect);
    const size = { width: placed[id].rect.width, height: placed[id].rect.height };
    return patch(placed, id, { ...moveBox({ left, top, size, stage, others, snap, reserved }), movida: true, collapsedByOpening: false });
  }, [reserved, stage]);

  const rectFor = useCallback((id: string) => place(merge(live.current.overrides))[id].rect, [merge, place]);

  const drag = useCallback((id: string, left: number, top: number) => {
    dragOrigin.current ??= live.current.overrides;
    apply((placed) => moveTo(placed, id, left, top, true), false);
  }, [apply, moveTo]);

  const endDrag = useCallback(() => {
    if (!dragOrigin.current) return;
    dragOrigin.current = null;
    apply((placed) => placed);
  }, [apply]);

  const cancelDrag = useCallback(() => {
    const origin = dragOrigin.current;
    if (!origin) return;
    dragOrigin.current = null;
    const restored = { key: live.current.key, overrides: origin };
    live.current = restored;
    setState(restored);
  }, []);

  /** Setas movem um passo; com Shift a caixa vai até a borda e encaixa. */
  const nudge = useCallback((id: string, dx: number, dy: number, toEdge: boolean) => {
    const step = toEdge ? 100_000 : KEY_STEP;
    apply((placed) => {
      const rect = placed[id].rect;
      return moveTo(bringToFront(placed, id), id, rect.left + dx * step, rect.top + dy * step, toEdge);
    });
  }, [apply, moveTo]);

  /** Volta ao padrão; o que a tela mantém aberto por conta própria continua aberto. */
  const restore = useCallback(() => {
    const before = merge(live.current.overrides);
    const kept = transient.filter((id) => before[id]?.aberta);
    clearStoredBoxes(live.current.key);
    const clean = { key: live.current.key, overrides: {} };
    live.current = clean;
    setState(clean);
    for (const id of kept) apply((placed) => withOpening(openBox(placed, id), id), false);
  }, [apply, merge, transient, withOpening]);

  const measure = useCallback((id: string, size: Size | null) => {
    if (size) sizes.current.set(id, size);
    else sizes.current.delete(id);
  }, []);

  const registerBarButton = useCallback((id: string, element: HTMLElement | null) => {
    if (element) barButtons.current.set(id, element);
    else barButtons.current.delete(id);
  }, []);

  useEffect(() => { dragOrigin.current = null; }, [storageKey]);

  return { boxes, stage, reserved, open, close, clickBar, front, toggleMin, rectFor, drag, endDrag, cancelDrag, nudge, restore, measure, registerBarButton };
}

export type FloatingBoxesApi = ReturnType<typeof useFloatingBoxes>;

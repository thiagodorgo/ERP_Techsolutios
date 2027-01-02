// Caixa móvel: cabeçalho arrasta (ponteiro), alça move pelo teclado, minimiza e fecha. O corpo não arrasta.

import { GripVertical, Maximize2, Minus, X } from "lucide-react";
import { useCallback, useLayoutEffect, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";

import { bottomGap, STAGE_LIMIT } from "./floating-boxes.geometry";
import type { FloatingBoxesApi } from "./useFloatingBoxes";

const DRAG_THRESHOLD = 4;

const ARROWS: Readonly<Record<string, readonly [number, number, string]>> = {
  ArrowLeft: [-1, 0, "para a esquerda"],
  ArrowRight: [1, 0, "para a direita"],
  ArrowUp: [0, -1, "para cima"],
  ArrowDown: [0, 1, "para baixo"],
};

type Closest = { closest?: (selector: string) => unknown } | null;

/** Só o cabeçalho arrasta, e os botões de minimizar e fechar ficam de fora. */
export function isHeaderTarget(target: unknown): boolean {
  const element = target as Closest;
  return Boolean(element?.closest?.(".opmap-box__head")) && !element?.closest?.(".opmap-box__ic");
}

export function FloatingBox({ id, title, api, count, countLabel, countClassName, headerExtra, onContentHeight, children }: {
  readonly id: string;
  readonly title: string;
  readonly api: FloatingBoxesApi;
  readonly count?: number | null;
  readonly countLabel?: string;
  readonly countClassName?: string;
  readonly headerExtra?: ReactNode;
  readonly children: ReactNode;
  /** Altura que a caixa teria sem teto (0 quando fechada), para a tela repartir a coluna. */
  readonly onContentHeight?: (height: number) => void;
}) {
  const box = api.boxes[id];
  const drag = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const apiRef = useRef(api);
  apiRef.current = api;
  const observer = useRef<ResizeObserver | null>(null);

  const section = useRef<HTMLElement | null>(null);
  const body = useRef<HTMLDivElement | null>(null);
  const contentHeight = useRef(onContentHeight);
  contentHeight.current = onContentHeight;
  const reportContent = useCallback(() => {
    const element = section.current;
    if (!element) return contentHeight.current?.(0);
    if (!(element.offsetHeight > 0)) return;
    const hidden = !body.current || body.current.hidden;
    contentHeight.current?.(hidden ? element.offsetHeight : element.offsetHeight - body.current!.clientHeight + body.current!.scrollHeight);
  }, []);
  useLayoutEffect(reportContent);

  const measureRef = useCallback((element: HTMLElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    section.current = element;
    if (!element) {
      reportContent();
      return apiRef.current.measure(id, null);
    }
    const read = () => {
      if (element.offsetWidth > 0 && element.offsetHeight > 0) apiRef.current.measure(id, { width: element.offsetWidth, height: element.offsetHeight });
      reportContent();
    };
    read();
    if (typeof ResizeObserver !== "undefined") {
      observer.current = new ResizeObserver(read);
      observer.current.observe(element);
    }
  }, [id, reportContent]);

  // Esc durante o arrasto desfaz o arrasto, antes de qualquer outro atalho da tela.
  useEffect(() => {
    if (!dragging) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      drag.current = null;
      setDragging(false);
      apiRef.current.cancelDrag();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [dragging]);

  if (!box?.aberta) return null;

  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    api.front(id);
    if (!isHeaderTarget(event.target)) return;
    // Em tela estreita as caixas ficam empilhadas abaixo do mapa: não há o que arrastar.
    if (event.button || window.matchMedia?.("(max-width: 768px)").matches) return;
    const rect = api.rectFor(id);
    drag.current = { x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, moved: false };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    const start = drag.current;
    if (!start) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (!start.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    if (!start.moved) {
      start.moved = true;
      setDragging(true);
    }
    api.drag(id, start.left + dx, start.top + dy);
  };
  const finish = () => {
    if (drag.current?.moved) api.endDrag();
    drag.current = null;
    setDragging(false);
  };
  const onHandleKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const arrow = ARROWS[event.key];
    if (!arrow) return;
    event.preventDefault();
    api.nudge(id, arrow[0], arrow[1], event.shiftKey);
    setAnnouncement(`${title} movida ${arrow[2]}`);
  };

  const maxX = Math.max(STAGE_LIMIT, api.stage.width - Math.min(box.width, api.stage.width) - STAGE_LIMIT);
  const x = Math.max(STAGE_LIMIT, Math.min(box.x, maxX));
  const width = Math.min(box.width, api.stage.width - STAGE_LIMIT * 2);
  const left = box.ax === "l" ? x : api.stage.width - width - x;
  const gap = bottomGap(left, width, api.stage, api.reserved) || STAGE_LIMIT;
  // Ancorada embaixo, sobe acima do canto reservado; ancorada em cima, encolhe antes de chegar nele.
  const y = box.ay === "b" ? Math.max(gap, box.y) : Math.max(STAGE_LIMIT, Math.min(box.y, api.stage.height - gap - 40));
  const room = api.stage.height - y - (box.ay === "b" ? STAGE_LIMIT : gap);

  return (
    <section
      ref={measureRef}
      className={`opmap-box${dragging ? " is-moving" : ""}`}
      aria-label={title}
      data-box={id}
      data-min={box.min ? "true" : "false"}
      style={{
        width: box.width,
        maxWidth: api.stage.width - STAGE_LIMIT * 2,
        maxHeight: box.min ? undefined : Math.min(box.height, room),
        ...(box.ax === "l" ? { left: x } : { right: x }),
        ...(box.ay === "t" ? { top: y } : { bottom: y }),
        zIndex: 10 + box.z,
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={finish}
    >
      <header className="opmap-box__head">
        <button
          type="button"
          className="opmap-box__handle"
          aria-label={`Mover ${title}`}
          title="Mover"
          aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Shift+ArrowUp Shift+ArrowDown Shift+ArrowLeft Shift+ArrowRight"
          onKeyDown={onHandleKey}
        >
          <GripVertical size={16} aria-hidden="true" />
        </button>
        <h2>{title}</h2>
        {count === null || count === undefined ? null : <span className={`opmap-cnt${countClassName ? ` ${countClassName}` : ""}`} aria-label={countLabel}>{count}</span>}
        {headerExtra}
        <span className="opmap-box__end">
          <button
            type="button"
            className="opmap-box__ic"
            aria-label={`${box.min ? "Expandir" : "Minimizar"} ${title}`}
            title={box.min ? "Expandir" : "Minimizar"}
            aria-expanded={!box.min}
            onClick={() => api.toggleMin(id)}
          >
            {box.min ? <Maximize2 size={15} aria-hidden="true" /> : <Minus size={17} aria-hidden="true" />}
          </button>
          <button type="button" className="opmap-box__ic" aria-label={`Fechar ${title}`} title="Fechar" onClick={() => api.close(id, { focusBar: true })}>
            <X size={17} aria-hidden="true" />
          </button>
        </span>
      </header>
      <div ref={body} className="opmap-box__body" hidden={box.min}>{children}</div>
      <span className="opmap-sr-only" role="status">{announcement}</span>
    </section>
  );
}

import { ChevronLeft, ChevronRight } from "lucide-react";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";

import { Modal } from "../ui";
import { VehiclePositionEmpty, type VehicleDrawingSide } from "../vehicle-drawing";

// D-FOTOS-DESLIZANTES — o ÚNICO componente para "várias fotos": uma fileira de altura fixa que anda com o dedo, o mouse
// ou o teclado; setas nas pontas, escondidas no começo e no fim; legenda em cada foto; contagem e quantas faltam; clique
// abre grande com Anterior/Próxima; arrastar não abre. Só recebe o que o servidor entregou — nunca foto de exemplo.

export type PhotoStripItem = {
  readonly id: string;
  readonly caption: string;
  /** URL da foto; `undefined` = ainda carregando; `null` = não há foto para mostrar (lugar marcado). */
  readonly src?: string | null;
  /** Texto do lugar sem foto. Padrão: "Falta". */
  readonly emptyStatus?: string;
  /** Etapa da foto (ex.: "Antes", "Depois"): a fileira separa os grupos; os itens vêm já ordenados por grupo. */
  readonly group?: string;
  readonly side?: VehicleDrawingSide | null;
  readonly dialogCaption?: string;
  readonly originNote?: string;
};

const STEP = 224;
const DRAG_THRESHOLD = 4;

export function photoStripSummary(items: readonly PhotoStripItem[]): string {
  const missing = items.filter((item) => item.src === null).length;
  const total = items.length - missing;
  const count = `${total} ${total === 1 ? "foto" : "fotos"}`;
  return missing > 0 ? `${count} · ${missing} ${missing === 1 ? "falta" : "faltam"}` : count;
}

export function PhotoStrip({ items, label, title }: { readonly items: readonly PhotoStripItem[]; readonly label: string; readonly title?: string }) {
  const track = useRef<HTMLUListElement>(null);
  const drag = useRef<{ readonly x: number; readonly left: number; moved: boolean } | null>(null);
  const [edges, setEdges] = useState({ start: true, end: true });
  const [openId, setOpenId] = useState<string | null>(null);

  const measure = useCallback(() => {
    const element = track.current;
    if (!element) return;
    const start = element.scrollLeft <= 1;
    const end = element.scrollLeft + element.clientWidth >= element.scrollWidth - 1;
    setEdges((current) => (current.start === start && current.end === end ? current : { start, end }));
  }, []);

  useEffect(() => {
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [measure, items]);

  const photos = items.filter((item) => typeof item.src === "string");
  const openIndex = photos.findIndex((item) => item.id === openId);
  const open = openIndex >= 0 ? photos[openIndex] : null;
  const go = (offset: number) => {
    const next = photos[openIndex + offset];
    if (next) setOpenId(next.id);
  };

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpenId(null);
      if (event.key === "ArrowLeft") go(-1);
      if (event.key === "ArrowRight") go(1);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function scroll(direction: -1 | 1) {
    track.current?.scrollBy({ left: direction * STEP, behavior: "smooth" });
  }

  return (
    <div className="ui-photo-strip">
      <div className="ui-photo-strip__head">
        {title ? <h3 className="ui-photo-strip__title">{title}</h3> : null}
        <span className="ui-photo-strip__summary">{photoStripSummary(items)}</span>
      </div>
      <div className="ui-photo-strip__box">
        {!edges.start ? (
          <button type="button" className="ui-photo-strip__arrow ui-photo-strip__arrow--left" aria-label="Fotos anteriores" onClick={() => scroll(-1)}>
            <ChevronLeft size={16} aria-hidden="true" />
          </button>
        ) : null}
        <ul
          ref={track}
          className="ui-photo-strip__track"
          aria-label={label}
          tabIndex={0}
          onScroll={measure}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
              event.preventDefault();
              scroll(event.key === "ArrowLeft" ? -1 : 1);
            }
          }}
          onPointerDown={(event) => {
            // O dedo já rola sozinho; o mouse precisa do gesto.
            drag.current = event.pointerType === "mouse" && event.button === 0 ? { x: event.clientX, left: event.currentTarget.scrollLeft, moved: false } : null;
          }}
          onPointerMove={(event) => {
            const current = drag.current;
            if (!current || event.buttons !== 1) return;
            const dx = event.clientX - current.x;
            if (!current.moved && Math.abs(dx) > DRAG_THRESHOLD) {
              current.moved = true;
              // Durante o gesto a fileira acompanha o mouse, mesmo fora dela ou sobre a seta, e só encaixa ao soltar.
              event.currentTarget.setPointerCapture?.(event.pointerId);
              event.currentTarget.style.scrollSnapType = "none";
            }
            if (current.moved) event.currentTarget.scrollLeft = current.left - dx;
          }}
          onPointerUp={(event) => {
            event.currentTarget.style.scrollSnapType = "";
          }}
          onPointerCancel={(event) => {
            event.currentTarget.style.scrollSnapType = "";
          }}
          onDragStart={(event) => event.preventDefault()}
        >
          {items.map((item, index) => (
            <Fragment key={item.id}>
            {item.group && item.group !== items[index - 1]?.group ? <li className="ui-photo-strip__group">{item.group}</li> : null}
            <li className="ui-photo-strip__item">
              <figure>
                {typeof item.src === "string" ? (
                  <button
                    type="button"
                    className="ui-photo-strip__photo"
                    aria-label={`Abrir foto: ${item.caption}`}
                    onClick={() => {
                      // Quem arrastou não quis abrir.
                      if (drag.current?.moved) {
                        drag.current = null;
                        return;
                      }
                      setOpenId(item.id);
                    }}
                    onFocus={measure}
                  >
                    <img src={item.src} alt="" draggable={false} onLoad={measure} />
                  </button>
                ) : item.src === null ? (
                  <VehiclePositionEmpty side={item.side ?? null} label={item.caption} status={item.emptyStatus ?? "Falta"} showLabel={false} size="fill" />
                ) : (
                  <span className="ui-photo-strip__loading" role="status">Carregando…</span>
                )}
                <figcaption title={item.caption}>{item.caption}</figcaption>
              </figure>
            </li>
            </Fragment>
          ))}
        </ul>
        {!edges.end ? (
          <button type="button" className="ui-photo-strip__arrow ui-photo-strip__arrow--right" aria-label="Próximas fotos" onClick={() => scroll(1)}>
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      <Modal title={open?.dialogCaption ?? open?.caption ?? ""} open={open !== null} onClose={() => setOpenId(null)} size="lg">
        {open ? (
          <div className="ui-photo-strip__large">
            <img src={open.src ?? undefined} alt={open.caption} />
            {open.originNote ? <p className="pat-ab-detail-note">{open.originNote}</p> : null}
            <div className="ui-photo-strip__nav">
              <button type="button" className="pat-btn" disabled={openIndex === 0} onClick={() => go(-1)}>Anterior</button>
              <span>{`Foto ${openIndex + 1} de ${photos.length}`}</span>
              <button type="button" className="pat-btn" onClick={() => setOpenId(null)}>Fechar</button>
              <button type="button" className="pat-btn" disabled={openIndex === photos.length - 1} onClick={() => go(1)}>Próxima</button>
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}

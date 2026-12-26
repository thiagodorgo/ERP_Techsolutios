// B-CONFIGURACOES-USUARIO (F4) — janela em paisagem para recortar a foto (D-DONO-1112-POPUP-PAISAGEM).
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { Modal } from "../../../components/ui";
import { PHOTO_MAX_BYTES, PHOTO_SIDE, cropPlacement, type CropFrame } from "./photo-crop";

const STEP = 0.03;
const ARROWS: Readonly<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-STEP, 0],
  ArrowRight: [STEP, 0],
  ArrowUp: [0, -STEP],
  ArrowDown: [0, STEP],
};

function draw(canvas: HTMLCanvasElement | null, image: HTMLImageElement, frame: CropFrame) {
  const context = canvas?.getContext("2d");
  if (!canvas || !context) return;
  const place = cropPlacement(image.naturalWidth, image.naturalHeight, canvas.width, frame);
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, place.dx, place.dy, place.width, place.height);
}

export type PhotoCropModalProps = {
  readonly source: string;
  readonly onCancel: () => void;
  readonly onUnreadable: () => void;
  readonly onConfirm: (photo: Blob) => void;
};

export function PhotoCropModal({ source, onCancel, onUnreadable, onConfirm }: PhotoCropModalProps) {
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [frame, setFrame] = useState<CropFrame>({ zoom: 1, x: 0, y: 0 });
  const mainRef = useRef<HTMLCanvasElement>(null);
  const previewRef = useRef<HTMLCanvasElement>(null);
  const smallRef = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number; frame: CropFrame } | null>(null);
  const unreadable = useRef(onUnreadable);
  unreadable.current = onUnreadable;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const next = new Image();
    next.onload = () => setImage(next);
    next.onerror = () => unreadable.current();
    next.src = source;
    return () => {
      next.onload = null;
      next.onerror = null;
      previous?.focus?.();
    };
  }, [source]);

  useEffect(() => {
    if (!image) return;
    draw(mainRef.current, image, frame);
    draw(previewRef.current, image, frame);
    draw(smallRef.current, image, frame);
    mainRef.current?.focus();
  }, [image, frame]);

  // Guarda o deslocamento já limitado, para a seta voltar na hora depois de bater na borda.
  function move(zoom: number, x: number, y: number) {
    if (!image) return;
    const place = cropPlacement(image.naturalWidth, image.naturalHeight, PHOTO_SIDE, { zoom, x, y });
    setFrame({ zoom, x: place.x, y: place.y });
  }

  function onKeyDown(event: KeyboardEvent<HTMLCanvasElement>) {
    const step = ARROWS[event.key];
    if (!step) return;
    event.preventDefault();
    move(frame.zoom, frame.x + step[0], frame.y + step[1]);
  }

  function onPointerMove(event: PointerEvent<HTMLCanvasElement>) {
    const start = drag.current;
    if (!start) return;
    const side = event.currentTarget.clientWidth || 1;
    move(start.frame.zoom, start.frame.x + (event.clientX - start.x) / side, start.frame.y + (event.clientY - start.y) / side);
  }

  function confirm() {
    if (!image) return;
    const canvas = document.createElement("canvas");
    canvas.width = PHOTO_SIDE;
    canvas.height = PHOTO_SIDE;
    draw(canvas, image, frame);
    const send = (quality: number) =>
      canvas.toBlob(
        (blob) => {
          if (!blob) return onUnreadable();
          if (blob.size > PHOTO_MAX_BYTES && quality > 0.5) return send(quality - 0.15);
          onConfirm(blob);
        },
        "image/jpeg",
        quality,
      );
    send(0.9);
  }

  return (
    <Modal title="Recortar foto" size="lg" open onClose={onCancel}>
      <div className="cfg-recorte" onKeyDown={(event) => (event.key === "Escape" ? onCancel() : undefined)}>
        <div className="cfg-recorte__quadro">
          <canvas
            ref={mainRef}
            width={PHOTO_SIDE}
            height={PHOTO_SIDE}
            tabIndex={0}
            role="img"
            aria-label="Foto a recortar. Arraste, ou use as setas do teclado, para mudar o enquadramento."
            onKeyDown={onKeyDown}
            onPointerDown={(event) => {
              drag.current = { x: event.clientX, y: event.clientY, frame };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={onPointerMove}
            onPointerUp={() => (drag.current = null)}
            onPointerCancel={() => (drag.current = null)}
          />
        </div>
        <div>
          <h3 className="cfg__titulo">Como vai ficar</h3>
          <div className="cfg-recorte__previas" aria-hidden="true">
            <canvas ref={previewRef} width={192} height={192} />
            <canvas ref={smallRef} width={68} height={68} />
          </div>
          <label className="cfg-recorte__zoom">
            <span>Aproximar</span>
            <input type="range" min={1} max={3} step={0.05} value={frame.zoom} onChange={(event) => move(Number(event.target.value), frame.x, frame.y)} />
          </label>
          <p className="cfg__sub">Arraste a foto, ou use as setas do teclado, para escolher o enquadramento.</p>
          <div className="cfg__acoes cfg-recorte__pe">
            <button type="button" className="pat-btn" onClick={onCancel}>Cancelar</button>
            <button type="button" className="pat-btn pat-btn--primary" disabled={!image} onClick={confirm}>Usar esta foto</button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

// B-JANELA-FOCO-ESCAPA — com uma janela aberta (`aria-modal="true"`), a tecla Tab gira dentro dela e nunca chega ao fundo
// da tela. Um ouvinte só, no documento, vale para toda janela: as da biblioteca e as montadas à mão. A janela que já trata
// o Tab por conta própria chama `preventDefault`, e aqui nada muda.

const FOCUSABLE =
  "a[href], button, input, select, textarea, summary, iframe, audio[controls], video[controls], [tabindex], [contenteditable='true']";

function isRendered(element: HTMLElement): boolean {
  return element.getClientRects().length > 0;
}

/** O que o Tab alcança dentro da janela, na ordem da tela. De um grupo de opções, só a marcada (ou a que tem o foco). */
function tabStops(dialog: HTMLElement, active: Element | null): HTMLElement[] {
  const reachable = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (element) => element.tabIndex >= 0 && !element.matches(":disabled") && isRendered(element),
  );
  const radios = reachable.filter(
    (element): element is HTMLInputElement => element.localName === "input" && (element as HTMLInputElement).type === "radio",
  );
  return reachable.filter((element) => {
    const radio = element as HTMLInputElement;
    if (!radios.includes(radio) || !radio.name) return true;
    const group = radios.filter((other) => other.name === radio.name && other.form === radio.form);
    return radio === (group.find((other) => other === active) ?? group.find((other) => other.checked) ?? group[0]);
  });
}

export function keepTabInsideModal(event: KeyboardEvent, root: Document): void {
  if (event.key !== "Tab" || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
  // A janela aberta por cima vem depois na página.
  const dialog = Array.from(root.querySelectorAll<HTMLElement>('[aria-modal="true"]')).filter(isRendered).at(-1);
  if (!dialog) return;
  const active = root.activeElement;
  const stops = tabStops(dialog, active);
  if (stops.length === 0) {
    event.preventDefault();
    return;
  }
  const edge = event.shiftKey ? stops[0] : stops[stops.length - 1];
  // Dentro da janela o navegador anda sozinho; só a ponta e o foco que ficou no fundo são desviados.
  if (active !== edge && active !== dialog && dialog.contains(active)) return;
  if (active === dialog && !event.shiftKey) return;
  event.preventDefault();
  (event.shiftKey ? stops[stops.length - 1] : stops[0]).focus();
}

export function installModalFocusGuard(root: Document): () => void {
  const onKeyDown = (event: KeyboardEvent) => keepTabInsideModal(event, root);
  root.addEventListener("keydown", onKeyDown);
  return () => root.removeEventListener("keydown", onKeyDown);
}

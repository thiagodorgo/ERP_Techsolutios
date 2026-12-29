// Ajudante de TESTE (B-CONFIGURACOES-USUARIO, D1): a Ficha do processo tem um desenho só (C), com uma seção aberta por
// vez. Os testes que leem várias seções abrem todas pelo botão da própria tela.
import { elements, propsOf, text, type MiniDomNode } from "./mini-dom";

export async function abrirTodas(root: MiniDomNode, act: (callback: () => Promise<void> | void) => Promise<void>): Promise<boolean> {
  const button = elements(root, (el) => el.localName === "button" && text(el).trim() === "Abrir todas")[0];
  if (!button) return false;
  await act(async () => void (propsOf(button).onClick as ((event: unknown) => void) | undefined)?.({ preventDefault() {}, stopPropagation() {} }));
  return true;
}

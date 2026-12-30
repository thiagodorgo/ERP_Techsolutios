// B-CONFIGURACOES-USUARIO (F4) — os textos de "Minhas configurações" ficam juntos aqui, para a tradução pegar de uma vez.
import type { ThemeColor } from "../appearance/theme.storage";

export const ACCOUNT_PAGE_TITLE = "Minhas configurações";
export const ACCOUNT_PATH = "/minhas-configuracoes";
export const PLATFORM_ACCOUNT_PATH = "/platform/minhas-configuracoes";

export const SCHEME_HINTS: Readonly<Record<ThemeColor, string>> = {
  grafite: "Menu cinza-escuro. É o de fábrica.",
  branca: "Menu claro, com letras escuras.",
  preta: "Menu preto, com destaque amarelo.",
  azul: "Menu e botões azuis.",
  escuro: "Tudo escuro, com letras claras.",
  contraste: "Fundo preto, letras brancas e bordas fortes.",
};

export const LOCAL_ONLY_SCHEME_NOTICE = "Configurações salvas. Esta cor fica guardada só neste navegador.";
export const SAVED_NOTICE = "Configurações salvas";

export const PHOTO_MAX_SOURCE_BYTES = 5 * 1024 * 1024;
export const PHOTO_SOURCE_TYPES: readonly string[] = ["image/jpeg", "image/png"];

const PHOTO_ERRORS: Readonly<Record<string, string>> = {
  file_too_large: "A foto é grande demais. Escolha outra.",
  unsupported_media_type: "A foto precisa ser JPG ou PNG.",
  photo_metadata_present: "Esta foto guarda outras informações além da imagem. Escolha outra.",
  photo_dimensions_invalid: "Recorte a foto em quadrado e envie de novo.",
  evidence_rejected: "Este arquivo foi recusado pela verificação de segurança. Escolha outra foto.",
  scan_unavailable: "A verificação de segurança está fora do ar. Tente de novo mais tarde.",
};

export function photoErrorMessage(reason: string | undefined): string {
  return (reason && PHOTO_ERRORS[reason]) || "Não foi possível guardar a foto. Tente de novo.";
}

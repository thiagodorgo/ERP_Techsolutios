import { PATIOSUL_LOGO, PATIOSUL_LOGO_ALT, PATIOSUL_LOGO_ESCURO } from "./patiosul";

/**
 * O logo completo da marca. Os dois arquivos ficam na página e `styles/marca.css` mostra o certo para a cor do sistema:
 * letras amarelas sobre fundo escuro, letras pretas sobre fundo claro.
 * `sobre="painel"`: o painel da entrada (claro só na Branca; o menu lateral usa só a caminhonete); `sobre="pagina"`: o fundo das telas (escuro só no Escuro e no
 * Alto contraste).
 */
export function PatioSulLogo({ sobre }: { readonly sobre: "painel" | "pagina" }) {
  return (
    <span className="ps-logo" data-sobre={sobre}>
      <img className="ps-logo__amarelo" src={PATIOSUL_LOGO} width={1200} height={426} alt={PATIOSUL_LOGO_ALT} />
      <img className="ps-logo__escuro" src={PATIOSUL_LOGO_ESCURO} width={1200} height={426} alt={PATIOSUL_LOGO_ALT} />
    </span>
  );
}

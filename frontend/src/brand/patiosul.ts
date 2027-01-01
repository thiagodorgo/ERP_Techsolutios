// B-MARCA-LOGIN-SIDEBAR (fatia L) — a marca Pátio Sul ERP (D-DONO-2511-MARCA-PATIOSUL): o nome e o endereço das imagens.
// `new URL(…, import.meta.url)` (risco R1 do plano): no build o Vite resolve o arquivo e põe a marca de versão no nome
// (`dist/assets/`); nos testes, que rodam em Node sem carregador de imagem, vira um endereço de arquivo.
// Um desenho só no sistema inteiro: o selo do app de campo (mobile/flutter_app/assets/brand/patiosul-icone.png), amarelo e
// transparente, sem a linha do site (P-MARCA-LOGO-SEM-SITE). Guarda: `frontend/tests/marca-icone-unico.guard.test.ts`.

// D-DONO-1612-SO-PATIO-SUL-NO-SHELL (vale no sistema inteiro): o nome na tela é só "Pátio Sul", lido da fonte única.
export const PATIOSUL_MARCA_CURTA = "Pátio Sul";
export const PATIOSUL_NOME = PATIOSUL_MARCA_CURTA;
export const PATIOSUL_SLOGAN = "Gestão de pátio, guincho e leilão em um só sistema.";
export const PATIOSUL_LOGO_ALT = "Pátio Sul Brasil";

// O selo: 192 × 192, transparente, byte a byte igual ao do app.
export const PATIOSUL_ICONE = new URL("./patiosul-icone.png", import.meta.url).href;
// O mesmo desenho em 768 × 768, para o tamanho grande do login e para telas de alta densidade.
export const PATIOSUL_ICONE_768 = new URL("./patiosul-icone-768.png", import.meta.url).href;
export const PATIOSUL_ICONE_SRCSET = `${PATIOSUL_ICONE} 192w, ${PATIOSUL_ICONE_768} 768w`;

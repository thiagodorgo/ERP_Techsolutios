// B-MARCA-LOGIN-SIDEBAR (fatia L) — a marca Pátio Sul ERP (D-DONO-2511-MARCA-PATIOSUL): o nome e o endereço das imagens.
// `new URL(…, import.meta.url)` (risco R1 do plano): no build o Vite resolve o arquivo e põe a marca de versão no nome
// (`dist/assets/`); nos testes, que rodam em Node sem carregador de imagem, vira um endereço de arquivo.
// A marca é a caminhonete amarela com o guincho cinza (pedido do dono, 2027-01-01), em três arquivos da mesma arte, todos
// transparentes e sem a linha do site (P-MARCA-LOGO-SEM-SITE):
//   - o logo de letras amarelas, para fundo escuro, e o de letras pretas, para fundo claro (1200 × 426; no app, os mesmos arquivos);
//   - só a caminhonete (384 × 107): a matriz dos ícones da aba e do celular e, nas telas, o desenho do menu lateral.
// Guarda: `frontend/tests/marca-icone-unico.guard.test.ts`.

// D-DONO-1612-SO-PATIO-SUL-NO-SHELL (vale no sistema inteiro): o nome na tela é só "Pátio Sul", lido da fonte única.
export const PATIOSUL_MARCA_CURTA = "Pátio Sul";
export const PATIOSUL_NOME = PATIOSUL_MARCA_CURTA;
export const PATIOSUL_SLOGAN = "Gestão de pátio, guincho e leilão em um só sistema.";
export const PATIOSUL_LOGO_ALT = "Pátio Sul Brasil";

// Nas telas, o logo completo entra por `PatioSulLogo`, que escolhe a versão pela cor do fundo.
export const PATIOSUL_LOGO = new URL("./patiosul-logo.png", import.meta.url).href;
export const PATIOSUL_CAMINHONETE = new URL("./patiosul-caminhonete.png", import.meta.url).href;
export const PATIOSUL_LOGO_ESCURO = new URL("./patiosul-logo-escuro.png", import.meta.url).href;

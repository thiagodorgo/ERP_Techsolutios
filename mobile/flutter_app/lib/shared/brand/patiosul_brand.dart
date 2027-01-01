// B-MARCA-SO-PATIO-SUL (devmarca-ms2-1950 · D-DONO-2312-APP-MARCA-PATIO-SUL) —
// a fonte única da marca no app, espelhando frontend/src/brand/patiosul.ts
// (nome + imagem) da web. Quem mostrar a marca lê daqui; o nome nunca é
// escreto solto nas telas.

/// O nome curto da marca — o único que aparece na tela
/// (D-DONO-1612-SO-PATIO-SUL-NO-SHELL).
const patiosulMarcaCurta = 'Pátio Sul';

/// Alias de leitura, como o `PATIOSUL_NOME` do patiosul.ts da web.
const patiosulNome = patiosulMarcaCurta;

/// O logo completo (a caminhonete com o guincho e "Pátio Sul Brasil"), os
/// mesmos arquivos de frontend/src/brand/. Letras amarelas: fundo escuro.
/// Nas telas, entra pelo `PatiosulLogo`, que escolhe a versão pelo fundo.
const patiosulLogoAsset = 'assets/brand/patiosul-logo.png';

/// Letras pretas: fundo claro.
const patiosulLogoEscuroAsset = 'assets/brand/patiosul-logo-escuro.png';

/// O nome lido pelo leitor de tela, igual ao `PATIOSUL_LOGO_ALT` da web.
const patiosulLogoRotulo = 'Pátio Sul Brasil';

/// Largura dividida pela altura (1200 × 426).
const patiosulLogoProporcao = 1200 / 426;

// B-LEG-M08-05 (E4.20, E4.22 A1/A2/A3, R1.1, R2.1, R2.3) — o MOLDE da carta ao proprietário do sistema velho
// (`imprNotifica8New`), transcrito do fonte lido FORA do repositório. Aqui só entram texto fixo, rótulos, ordem,
// posição (pt, jsPDF 'p','pt','a4'), tamanho e negrito de cada linha, e a geometria das marcas. Nenhum nome,
// documento, telefone, endereço, e-mail, cidade, contrato ou imagem do sistema velho foi copiado: onde o molde
// tem um valor, a fixture diz de QUAL campo da carta ele vem.
//
// Divergência do molde, declarada (E4.22 A2): a geometria das marcas é por emissor. Quatro variantes usam 70×70
// (esquerda, x=20) e 120×70 (direita, x=450); uma usa 270×99 em x=20 e x=300; todas em y=15. A fatia 21A desenha e
// prova só a 70×70/120×70; a 270×99 e o seletor por filial são da 21B, depois do B-LEG-M08-05C (R2.3).
//
// Fica para a 21B (depende do B-LEG-M08-05C): o corpo, o fecho com a cidade, as duas assinaturas e o brasão.

export type LinhaDoMolde = {
  readonly bloco: string;
  readonly x: number;
  readonly y: number;
  readonly tamanho: 8 | 12;
  readonly peso: "normal" | "negrito";
  /** Texto fixo do molde (rótulo), antes do valor do campo, quando houver. */
  readonly fixo: string;
  /** De onde vem o valor que segue o texto fixo, ou `null` quando a linha é só texto fixo. */
  readonly campo: string | null;
};

export const CARTA_LEGADO_PAGINA = { formato: "a4", orientacao: "retrato", unidade: "pt" } as const;

export const CARTA_LEGADO_MARCAS = {
  "70x70/120x70": {
    esquerda: { x: 20, y: 15, largura: 70, altura: 70, conteudo: "brasão do órgão" },
    direita: { x: 450, y: 15, largura: 120, altura: 70, conteudo: "marca da organização emissora" },
  },
  "270x99": {
    esquerda: { x: 20, y: 15, largura: 270, altura: 99, conteudo: "brasão do órgão" },
    direita: { x: 300, y: 15, largura: 270, altura: 99, conteudo: "marca da organização emissora" },
  },
} as const;

/** As linhas da fatia 21A, na ORDEM em que o molde as escreve, iguais nas duas páginas (só a pessoa muda). */
export const CARTA_LEGADO_LINHAS_21A: readonly LinhaDoMolde[] = [
  { bloco: "titulo", x: 110, y: 150, tamanho: 12, peso: "normal", fixo: "NOTIFICAÇÃO PARA RETIRADA DE VEÍCULO APREENDIDO", campo: null },
  { bloco: "destinatario-rotulo", x: 20, y: 180, tamanho: 8, peso: "normal", fixo: "Notificação para o Sr(a): ", campo: null },
  { bloco: "endereco-rotulo", x: 20, y: 190, tamanho: 8, peso: "normal", fixo: "Endereço: ", campo: null },
  { bloco: "veiculo-rotulo", x: 20, y: 200, tamanho: 8, peso: "normal", fixo: "Veículo: ", campo: null },
  { bloco: "destinatario-valor", x: 110, y: 180, tamanho: 8, peso: "negrito", fixo: "", campo: "pessoa.nome + sufixo CPF/CNPJ" },
  { bloco: "endereco-valor", x: 60, y: 190, tamanho: 8, peso: "negrito", fixo: "", campo: "pessoa.endereco + sufixo Fone (só p.1)" },
  { bloco: "veiculo-valor", x: 55, y: 200, tamanho: 8, peso: "negrito", fixo: "", campo: "veiculo" },
  { bloco: "patio-fone", x: 20, y: 400, tamanho: 8, peso: "normal", fixo: "Pátio Fone: ", campo: "filial.telefone" },
  { bloco: "patio-endereco", x: 20, y: 410, tamanho: 8, peso: "normal", fixo: "Endereço: ", campo: "filial.endereco" },
  { bloco: "rodape-divisor", x: 60, y: 770, tamanho: 8, peso: "normal", fixo: "_".repeat(107), campo: null },
  { bloco: "rodape-endereco", x: 140, y: 780, tamanho: 8, peso: "normal", fixo: "", campo: "sede.endereco" },
  { bloco: "rodape-telefone", x: 250, y: 790, tamanho: 8, peso: "normal", fixo: "Telefone: ", campo: "sede.telefone" },
  { bloco: "rodape-email", x: 240, y: 800, tamanho: 8, peso: "normal", fixo: "", campo: "sede.email" },
];

/** O rodapé do molde: quatro linhas fixas de sede, distintas do bloco do pátio. */
export const CARTA_LEGADO_RODAPE = ["rodape-divisor", "rodape-endereco", "rodape-telefone", "rodape-email"] as const;

/** Sufixos da linha do nome e da linha do endereço (o Fone só na página do proprietário). */
export const CARTA_LEGADO_SUFIXOS = { documento: " - CPF/CNPJ: ", telefone: " - Fone: " } as const;

/** Rótulos da linha do veículo, na ordem do molde (a grafia "Renavan" é a do molde). */
export const CARTA_LEGADO_VEICULO = [" - ", " - Cor: ", " - Ano: ", " - Placas: ", " - Chassi: ", " - Renavan: "] as const;

// B-LEG-M08-05 fatia 21A (E4.20, E4.21 Q1/Q2, E4.22 A1–A4, R1.1, R1.2, R2.1, R2.3) — a CARTA ao proprietário no molde
// do sistema velho. Renderiza `CartaProprietarioDocument` (o documento REAL) e compara cada linha — bloco, posição,
// tamanho, negrito e texto — com a fixture transcrita do molde (`fixtures/notificacao-proprietario-legado.ts`),
// campo a campo e na ORDEM, nunca por `includes` de palavra solta nem por snapshot do próprio componente.
// O corpo, o fecho com a cidade, as assinaturas e o brasão são da 21B (depois do B-LEG-M08-05C): fora daqui.
// Todo dado é sintético (repositório público).

import assert from "node:assert/strict";
import test from "node:test";

import { installMiniDom } from "./helpers/mini-dom";
import {
  CARTA_LEGADO_LINHAS_21A,
  CARTA_LEGADO_MARCAS,
  CARTA_LEGADO_RODAPE,
  CARTA_LEGADO_SUFIXOS,
} from "./fixtures/notificacao-proprietario-legado";

process.env.VITE_USE_MOCKS = "false";
installMiniDom();

const React = await import("react");
const { renderToString } = await import("react-dom/server");
const { CartaProprietarioDocument } = await import(
  "../src/modules/patios/notifications/components/NotificacaoProprietarioDocument"
);
type Letter = import("../src/modules/patios/notifications/notifications.types").NotificationLetter;
const h = React.createElement;

const PROCESS = {
  id: "proc-sintetico",
  vehiclePlate: "XYZ0A00",
  vehicleUnidentified: false,
  yardId: "yard-sintetico",
  profileId: "perfil-sintetico",
  status: "ACTIVE_CUSTODY",
  statusLabel: "Custódia ativa",
  enteredAt: "2026-07-20T10:00:00.000Z",
  frozenAt: null,
  originAuthority: "Autoridade Exemplo",
  custodySeqHead: 1,
  createdAt: "2026-07-20T10:00:00.000Z",
  vehicleChassis: "CHASSISINTETICO01",
  vehicleRenavam: "RENAVAMSINT",
  vehicleBrand: "Marca Exemplo",
  vehicleModel: "Modelo Exemplo",
  vehicleColor: "Cinza",
  vehicleYear: 2010,
  unidentifiedReason: null,
  originAgentName: null,
  authorityCaseNumber: null,
  incidentReportNumber: null,
  legalBasis: null,
  serviceOrderId: null,
  custodyHashHead: "selo",
  updatedAt: "2026-07-20T12:00:00.000Z",
} as never;

const ADDRESS_OWNER = { street: "Rua Proprietaria Exemplo", number: "10", complement: "Casa 2", neighborhood: "Bairro Exemplo", city: "Cidade Exemplo", state: "SP", postalCode: "00000-010" };
const ADDRESS_BUYER = { street: "Rua Compradora Exemplo", number: "20", complement: null, neighborhood: null, city: "Cidade Exemplo", state: "SP", postalCode: null };

function letter(overrides: Partial<Letter> = {}): Letter {
  return {
    source: "dispatch",
    restricted: false,
    recipient: {
      roleLabel: "Proprietário",
      label: "Proprietário · P. E.",
      hasAddress: true,
      name: "Proprietaria Exemplo",
      address: ADDRESS_OWNER,
      documentType: "CPF",
      documentNumber: "DOC-SINTETICO-1",
      phone: "FONE-SINTETICO-1",
    },
    buyer: null,
    issuer: {
      organizationName: "Organização Exemplo",
      branchCity: "Cidade Exemplo",
      branchAddress: "ENDERECO-PATIO-SINTETICO",
      branchPhone: "FONE-PATIO-SINTETICO",
      branchEmail: "patio@exemplo.test",
      footer: { address: "ENDERECO-SEDE-SINTETICO", phone: "FONE-SEDE-SINTETICO", email: "sede@exemplo.test" },
    },
    marks: { primaryLogoAvailable: false },
    ...overrides,
  };
}
const BUYER = {
  roleLabel: "Comprador",
  name: "Compradora Exemplo",
  address: ADDRESS_BUYER,
  documentType: "CPF" as const,
  documentNumber: "DOC-SINTETICO-2",
};

const decode = (value: string) =>
  value.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

type Linha = { bloco: string; x: number; y: number; tamanho: number; peso: string; texto: string };
type Marca = { lado: string; x: number; y: number; largura: number; altura: number };

/** As páginas renderizadas, cada uma com as linhas e as marcas na ordem do HTML. */
function render(value: Letter): Array<{ linhas: Linha[]; marcas: Marca[] }> {
  const html = renderToString(h(CartaProprietarioDocument, { letter: value, process: PROCESS }));
  return html
    .split(/<section /)
    .slice(1)
    .map((chunk) => ({
      linhas: [...chunk.matchAll(/<p data-carta-bloco="([^"]+)" data-x="(\d+)" data-y="(\d+)" data-tamanho="(\d+)" data-peso="(\w+)"[^>]*>([^<]*)<\/p>/g)].map(
        (m) => ({ bloco: m[1]!, x: Number(m[2]), y: Number(m[3]), tamanho: Number(m[4]), peso: m[5]!, texto: decode(m[6]!) }),
      ),
      marcas: [...chunk.matchAll(/<div data-carta-marca="(\w+)" data-x="(\d+)" data-y="(\d+)" data-largura="(\d+)" data-altura="(\d+)"/g)].map((m) => ({
        lado: m[1]!,
        x: Number(m[2]),
        y: Number(m[3]),
        largura: Number(m[4]),
        altura: Number(m[5]),
      })),
    }));
}
const textOf = (page: { linhas: Linha[] }, bloco: string) => {
  const found = page.linhas.filter((linha) => linha.bloco === bloco);
  assert.equal(found.length, 1, `uma linha "${bloco}" por página`);
  return found[0]!.texto;
};

test("T-E421-IMP marcas nas posições e geometria da variante (p.1 e p.2)", () => {
  const pages = render(letter({ buyer: BUYER }));
  assert.equal(pages.length, 2);
  const alvo = CARTA_LEGADO_MARCAS["70x70/120x70"];
  for (const [index, page] of pages.entries()) {
    assert.deepEqual(
      page.marcas,
      [
        { lado: "esquerda", x: alvo.esquerda.x, y: alvo.esquerda.y, largura: alvo.esquerda.largura, altura: alvo.esquerda.altura },
        { lado: "direita", x: alvo.direita.x, y: alvo.direita.y, largura: alvo.direita.largura, altura: alvo.direita.altura },
      ],
      `p.${index + 1}: brasão à esquerda, organização à direita, na geometria 70×70/120×70`,
    );
  }
});

test("T-E421-IMP sequência das linhas da 21A igual à fixture, nas duas páginas", () => {
  const pages = render(letter({ buyer: BUYER }));
  for (const [index, page] of pages.entries()) {
    assert.deepEqual(
      page.linhas.map(({ bloco, x, y, tamanho, peso }) => ({ bloco, x, y, tamanho, peso })),
      CARTA_LEGADO_LINHAS_21A.map(({ bloco, x, y, tamanho, peso }) => ({ bloco, x, y, tamanho, peso })),
      `p.${index + 1}: mesmas linhas, ordem, posição, tamanho e negrito do molde`,
    );
    for (const linha of CARTA_LEGADO_LINHAS_21A)
      assert.ok(textOf(page, linha.bloco).startsWith(linha.fixo), `p.${index + 1} ${linha.bloco}: começa pelo texto fixo do molde`);
    assert.equal(
      textOf(page, "veiculo-valor"),
      "Marca Exemplo - Modelo Exemplo - Cor: Cinza - Ano: 2010 - Placas: XYZ0A00 - Chassi: CHASSISINTETICO01 - Renavan: RENAVAMSINT",
    );
    assert.equal(textOf(page, "titulo"), "NOTIFICAÇÃO PARA RETIRADA DE VEÍCULO APREENDIDO");
  }
});

test("T-E421-IMP rodapé: quatro linhas na ordem da fixture", () => {
  const [page] = render(letter());
  const rodape = page!.linhas.filter((linha) => linha.bloco.startsWith("rodape-"));
  assert.deepEqual(rodape.map((linha) => linha.bloco), [...CARTA_LEGADO_RODAPE]);
  const esperado = CARTA_LEGADO_LINHAS_21A.filter((linha) => linha.bloco.startsWith("rodape-"));
  assert.deepEqual(
    rodape.map((linha) => linha.texto),
    [esperado[0]!.fixo, "ENDERECO-SEDE-SINTETICO", `${esperado[2]!.fixo}FONE-SEDE-SINTETICO`, "sede@exemplo.test"],
  );
});

test("T-E421-IMP rodapé da sede distinto do pátio", () => {
  const [page] = render(letter());
  assert.equal(textOf(page!, "patio-fone"), "Pátio Fone: FONE-PATIO-SINTETICO");
  assert.equal(textOf(page!, "patio-endereco"), "Endereço: ENDERECO-PATIO-SINTETICO");
  assert.equal(textOf(page!, "rodape-endereco"), "ENDERECO-SEDE-SINTETICO", "rodapé com a sede, não com o pátio");
  assert.equal(textOf(page!, "rodape-telefone"), "Telefone: FONE-SEDE-SINTETICO");
  assert.equal(textOf(page!, "rodape-email"), "sede@exemplo.test");
  // Sede sem dado: rótulos e ordem fixos, valor vazio; nunca cai no pátio.
  const [vazio] = render(letter({ issuer: { ...letter().issuer, footer: { address: "", phone: "", email: "" } } }));
  assert.deepEqual(
    ["rodape-endereco", "rodape-telefone", "rodape-email"].map((bloco) => textOf(vazio!, bloco)),
    ["", "Telefone: ", ""],
  );
});

test("T-E421-Q1 sufixos somente com valor autorizado", () => {
  const [page] = render(letter());
  assert.equal(textOf(page!, "destinatario-valor"), `Proprietaria Exemplo${CARTA_LEGADO_SUFIXOS.documento}DOC-SINTETICO-1`);
  assert.equal(
    textOf(page!, "endereco-valor"),
    `Rua Proprietaria Exemplo, 10 - Casa 2 - Bairro Exemplo - Cidade Exemplo-SP - CEP: 00000-010${CARTA_LEGADO_SUFIXOS.telefone}FONE-SINTETICO-1`,
  );
  // Modo restrito: nada pessoal no documento, nem sufixo.
  const [restrito] = render(
    letter({
      restricted: true,
      restrictedReason: "personal_data_permission_required",
      recipient: { roleLabel: null, label: "Proprietário · P. E.", hasAddress: true, name: null, address: null, documentType: null, documentNumber: null, phone: null },
    }),
  );
  assert.equal(textOf(restrito!, "destinatario-valor"), "");
  assert.equal(textOf(restrito!, "endereco-valor"), "");
});

test("T-E421-IMP nome/endereço sem sufixo vazio", () => {
  const [page] = render(letter({ recipient: { ...letter().recipient, documentType: null, documentNumber: null, phone: null } }));
  assert.equal(textOf(page!, "destinatario-valor"), "Proprietaria Exemplo");
  assert.equal(textOf(page!, "endereco-valor"), "Rua Proprietaria Exemplo, 10 - Casa 2 - Bairro Exemplo - Cidade Exemplo-SP - CEP: 00000-010");
});

test("T-E421-IMP sem proprietário ativo: rótulos com valor vazio", () => {
  const [page] = render(
    letter({ recipient: { roleLabel: "Proprietário", label: "Destinatário", hasAddress: false, name: null, address: null, documentType: null, documentNumber: null, phone: null } }),
  );
  assert.equal(textOf(page!, "destinatario-rotulo"), "Notificação para o Sr(a): ");
  assert.equal(textOf(page!, "endereco-rotulo"), "Endereço: ");
  assert.equal(textOf(page!, "destinatario-valor"), "", "sem traço nem texto de ausência");
  assert.equal(textOf(page!, "endereco-valor"), "");
});

test("T-E421-Q2 duas páginas no mesmo documento, a segunda com o comprador sem Fone; sem comprador, uma", () => {
  assert.equal(render(letter()).length, 1, "sem comprador, uma página");
  const pages = render(letter({ buyer: BUYER }));
  assert.equal(pages.length, 2);
  assert.equal(textOf(pages[0]!, "destinatario-valor"), `Proprietaria Exemplo${CARTA_LEGADO_SUFIXOS.documento}DOC-SINTETICO-1`, "p.1 do proprietário");
  assert.equal(textOf(pages[1]!, "destinatario-valor"), `Compradora Exemplo${CARTA_LEGADO_SUFIXOS.documento}DOC-SINTETICO-2`, "p.2 do comprador");
  assert.equal(textOf(pages[1]!, "endereco-valor"), "Rua Compradora Exemplo, 20 - Cidade Exemplo-SP", "p.2 sem Fone");
  assert.equal(textOf(pages[1]!, "rodape-endereco"), "ENDERECO-SEDE-SINTETICO", "p.2 repete o molde");
});

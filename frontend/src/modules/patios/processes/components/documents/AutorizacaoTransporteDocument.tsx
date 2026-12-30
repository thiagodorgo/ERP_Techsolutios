import type { ReactNode } from "react";

import { TERMO_LOGO_BOX, TERMO_PAGE_WIDTH_PT, TERMO_TEXT_FILL } from "../../../../registry/branches/components/BranchLetterhead";
import { QrCode } from "../../../../../components/QrCode";
import type { ExitDocumentPayload } from "../../exit-documents.types";

// B-LEG-M08-06b — a folha da Autorização de Transporte no MOLDE do sistema velho (D-DONO-0512-IMPRESSOS-IGUAL-LEGADO):
// página A4 em pt (jsPDF `new jsPDF('p', 'pt', 'a4')`), y = linha de base, texto cinza 40, mesma ordem de desenho, mesmo
// texto fixo e mesma geometria. Componente PURO: tudo chega por propriedade. Cabeçalho próprio do velho para este
// documento (sem CNPJ, com os rótulos da Ouvidoria); a Ouvidoria sai vazia até o cadastro próprio (B-EMPRESA-OUVIDORIA).
// Sem pessoa (decisão do dono de 12/12): "Retirado Por" e "Autorizado Por" são linhas para assinar à mão.
// Endereço e cidade do pátio na concatenação do velho (`rua, número` e `cidade - UF`); pátio sem UF no cadastro sai só com
// a cidade, sem o traço solto. `N.Inquérito` é o número do procedimento da ficha (é para lá que a importação leva
// `ve_num_inquerito`). `N.Processo` (processo judicial) e `N.RE` não vêm nesta carga: a célula fica vazia.
// As primitivas da folha (página, texto, forma) são compartilhadas pelos três documentos de saída.

export const EXIT_SHEET_HEIGHT_PT = 841.89;
const FONT_FAMILY = "Helvetica, Arial, sans-serif";
const SHEET_WHITE = "var(--color-neutral-0)";
const STROKE = "var(--color-neutral-900)";

export function ExitSheet({ kind, children }: { readonly kind: string; readonly children: ReactNode }) {
  return (
    <svg
      viewBox={`0 0 ${TERMO_PAGE_WIDTH_PT} ${EXIT_SHEET_HEIGHT_PT}`}
      width="100%"
      fontFamily={FONT_FAMILY}
      style={{ display: "block", background: SHEET_WHITE, fontKerning: "none" }}
      data-exit-folha={kind}
    >
      {children}
    </svg>
  );
}

export function SheetText({
  campo,
  x,
  y,
  size,
  bold = false,
  children,
}: {
  readonly campo: string;
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly bold?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <text x={x} y={y} fontSize={size} fontWeight={bold ? "bold" : "normal"} fill={TERMO_TEXT_FILL} data-campo={campo} xmlSpace="preserve">
      {children}
    </text>
  );
}

/** `doc.roundedRect(x, y, w, h, rx, ry)` do velho. */
export function SheetRect({ forma, x, y, width, height, radius = 0 }: { readonly forma: string; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly radius?: number }) {
  return <rect x={x} y={y} width={width} height={height} rx={radius} ry={radius} fill="none" stroke={STROKE} strokeWidth={0.2} data-forma={forma} />;
}

/** `doc.line(x1, y1, x2, y2)` do velho. */
export function SheetLine({ forma, x1, y1, x2, y2 }: { readonly forma: string; readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number }) {
  return <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={STROKE} strokeWidth={0.2} data-forma={forma} />;
}

/** Logo da organização na caixa 70×70 do velho; sem logo, a caixa fica vazia. */
export function SheetLogo({ logoUrl, name }: { readonly logoUrl: string | null; readonly name: string }) {
  if (!logoUrl) return null;
  return (
    <image
      href={logoUrl}
      x={TERMO_LOGO_BOX.x}
      y={TERMO_LOGO_BOX.y}
      width={TERMO_LOGO_BOX.width}
      height={TERMO_LOGO_BOX.height}
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label={name ? `Logo de ${name}` : "Logo do emitente"}
      data-branch-logo=""
    />
  );
}

type Row = { readonly campo: string; readonly label: string; readonly x: number; readonly y: number; readonly valueX: number; readonly value: string };

export function AutorizacaoTransporteDocument({ payload, logoUrl, version, qrCode }: {
  readonly payload: ExitDocumentPayload;
  readonly logoUrl: string | null;
  readonly version?: number;
  readonly qrCode?: string;
}) {
  const { process, print } = payload;
  const vehicleRows: readonly Row[] = [
    { campo: "tipo", label: "Tipo:", x: 30, y: 195, valueX: 75, value: print.vehicleTypeName },
    { campo: "placa", label: "Placa:", x: 380, y: 195, valueX: 422, value: process.vehiclePlate },
    { campo: "marca", label: "Marca:", x: 30, y: 205, valueX: 75, value: process.vehicleBrand },
    { campo: "modelo", label: "Modelo:", x: 200, y: 205, valueX: 247, value: process.vehicleModel },
    { campo: "ano", label: "Ano:", x: 380, y: 205, valueX: 422, value: process.vehicleYear },
    { campo: "cor", label: "Cor:", x: 30, y: 215, valueX: 75, value: process.vehicleColor },
    { campo: "chassi", label: "Chassi:", x: 200, y: 215, valueX: 247, value: process.vehicleChassis },
    { campo: "renavam", label: "Renavam:", x: 380, y: 215, valueX: 422, value: process.vehicleRenavam },
    { campo: "inquerito", label: "N.Inquérito:", x: 30, y: 235, valueX: 75, value: process.authorityCaseNumber },
    { campo: "processo", label: "N.Processo:", x: 200, y: 235, valueX: 247, value: "" },
    { campo: "re", label: "N.RE:", x: 380, y: 235, valueX: 422, value: "" },
  ];
  const deliveryRows: readonly Row[] = [
    { campo: "entrega_endereco", label: "Endereço:", x: 30, y: 305, valueX: 75, value: `${print.yard.street}, ${print.yard.number}` },
    { campo: "entrega_bairro", label: "Bairro:", x: 310, y: 305, valueX: 340, value: print.yard.neighborhood },
    { campo: "entrega_cidade", label: "Cidade:", x: 440, y: 305, valueX: 470, value: [print.yard.city, print.yard.state].filter(Boolean).join(" - ") },
  ];

  return (
    <ExitSheet kind="autorizacao-transporte">
      <g data-grupo="cabecalho">
        <SheetLogo logoUrl={logoUrl} name={print.issuer.legalName} />
        <SheetText campo="razao_social" x={130} y={42} size={16} bold>
          {print.issuer.legalName}
        </SheetText>
        <SheetText campo="endereco" x={130} y={61} size={8}>
          {print.letterhead.address}
        </SheetText>
        <SheetText campo="fone_ouvidoria" x={130} y={69} size={8}>
          {`Fone Ouvidoria: ${print.ombudsman.phone}`}
        </SheetText>
        <SheetText campo="email_ouvidoria" x={130} y={77} size={8}>
          {`e-mail Ouvidoria: ${print.ombudsman.email}`}
        </SheetText>
      </g>
      <g data-grupo="titulo">
        <SheetRect forma="titulo" x={30} y={95} width={540} height={20} />
        <SheetText campo="titulo" x={165} y={110} size={12} bold>
          AUTORIZAÇÃO DE TRANSPORTE DE VEÍCULO
        </SheetText>
      </g>
      <g data-grupo="veiculo">
        <SheetText campo="veiculo_titulo" x={30} y={180} size={12} bold>
          Dados do Veículo
        </SheetText>
        {vehicleRows.map((row) => (
          <SheetText key={`rotulo:${row.campo}`} campo={`rotulo_${row.campo}`} x={row.x} y={row.y} size={8}>
            {row.label}
          </SheetText>
        ))}
        {vehicleRows.map((row) => (
          <SheetText key={`valor:${row.campo}`} campo={`valor_${row.campo}`} x={row.valueX} y={row.y} size={8} bold>
            {row.value}
          </SheetText>
        ))}
        <SheetLine forma="regua" x1={20} y1={270} x2={580} y2={270} />
      </g>
      <g data-grupo="entrega">
        <SheetText campo="entrega_titulo" x={30} y={290} size={12} bold>
          Local de Entrega
        </SheetText>
        {deliveryRows.map((row) => (
          <SheetText key={`rotulo:${row.campo}`} campo={`rotulo_${row.campo}`} x={row.x} y={row.y} size={8}>
            {row.label}
          </SheetText>
        ))}
        {deliveryRows.map((row) => (
          <SheetText key={`valor:${row.campo}`} campo={`valor_${row.campo}`} x={row.valueX} y={row.y} size={8} bold>
            {row.value}
          </SheetText>
        ))}
      </g>
      <g data-grupo="assinaturas">
        <SheetText campo="linha_retirado" x={50} y={430} size={8} bold>
          ________________________________________
        </SheetText>
        <SheetText campo="retirado_por" x={100} y={445} size={8} bold>
          Retirado Por
        </SheetText>
        <SheetText campo="linha_autorizado" x={300} y={430} size={8} bold>
          _________________________________________
        </SheetText>
        <SheetText campo="autorizado_por" x={350} y={445} size={8} bold>
          Autorizado Por
        </SheetText>
      </g>
      {qrCode && version !== undefined ? (
        <g data-grupo="verificacao" transform="translate(470 710)">
          <QrCode value={qrCode} label="Código da autorização de transporte" size={80} />
          <SheetText campo="versao" x={0} y={94} size={8}>Versão {version}</SheetText>
        </g>
      ) : null}
    </ExitSheet>
  );
}

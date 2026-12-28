import { QRCodeSVG } from "qrcode.react";

type Props = {
  /** O texto que o leitor recebe. Só vira desenho no navegador: não sai daqui nem aparece como texto na página. */
  readonly value: string;
  /** O que o desenho é, para leitor de tela. Nunca o conteúdo do código. */
  readonly label: string;
  /** Lado em px, com a margem branca incluída. */
  readonly size?: number;
  readonly className?: string;
};

/** QR code do sistema: sempre preto no branco, com a margem de 4 módulos que os leitores exigem, em qualquer tema. */
export function QrCode({ value, label, size = 216, className }: Props) {
  return (
    <QRCodeSVG
      value={value}
      size={size}
      level="M"
      marginSize={4}
      bgColor="white"
      fgColor="black"
      className={className}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
    />
  );
}

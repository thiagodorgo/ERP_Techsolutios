/// Escala tipográfica semântica compartilhada pelos temas do aplicativo.
abstract final class PsLetra {
  const PsLetra._();

  static const double tituloTela = 22;
  static const double tituloCartao = 17;
  static const double corpo = 16;
  static const double rotulo = 14;
  static const double legenda = 12;

  static const List<double> escala = [
    tituloTela,
    tituloCartao,
    corpo,
    rotulo,
    legenda,
  ];
}

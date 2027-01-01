import 'package:flutter/material.dart';

import 'ps_cores.dart';

/// COMUM-APP-VISUAL-2412 — as medidas do padrão visual do app de campo.
///
/// A tabela "O padrão que vai para as outras telas" (pilotos/index.html) fixa
/// sete tamanhos de letra, seis espaços, os cantos, duas alturas de toque e
/// três durações com uma curva. Estas constantes são a ÚNICA fonte dessas
/// medidas: tela nenhuma escreve `fontSize`, `BorderRadius` ou `Duration`
/// soltos quando o valor é um destes do padrão.
///
/// Só medidas, nenhuma cor — cor mora em [PsCores]. O alto contraste e o
/// "menos movimento" do aparelho zeram qualquer animação por meio de
/// [movimento] (e do atalho [PsMedidasContexto.movimento]).
abstract final class PsMedidas {
  const PsMedidas._();

  // ── Letra (os 7 tamanhos do padrão) ────────────────────────────────────
  /// 28 — só para número.
  static const double letra28 = 28;

  /// 22 — título.
  static const double letra22 = 22;

  /// 18 — subtítulo.
  static const double letra18 = 18;

  /// 16 — texto de leitura maior.
  static const double letra16 = 16;

  /// 14 — texto de leitura.
  static const double letra14 = 14;

  /// 13 — apoio/etiqueta.
  static const double letra13 = 13;

  /// 12 — corpo pequeno/legenda.
  static const double letra12 = 12;

  // ── Espaço ─────────────────────────────────────────────────────────────
  static const double espaco4 = 4;
  static const double espaco8 = 8;
  static const double espaco12 = 12;
  static const double espaco16 = 16;
  static const double espaco20 = 20;
  static const double espaco24 = 24;

  /// A margem da tela é sempre 16.
  static const double margemTela = 16;

  // ── Canto ──────────────────────────────────────────────────────────────
  /// 8 — selo e etiqueta que não é pílula.
  static const double cantoSelo = 8;

  /// 14 — botão.
  static const double cantoBotao = 14;

  /// 14 — campo (igual ao botão).
  static const double cantoCampo = 14;

  /// 18 — cartão.
  static const double cantoCartao = 18;

  /// 20 — diálogo.
  static const double cantoDialogo = 20;

  /// 24 — painel (folha que sobe).
  static const double cantoPainel = 24;

  // ── Altura de toque ────────────────────────────────────────────────────
  /// 48 — alvo de toque mínimo.
  static const double toqueMinimo = 48;

  /// 52 — altura do botão principal.
  static const double botaoPrincipal = 52;

  // ── Movimento ──────────────────────────────────────────────────────────
  /// 110 ms — resposta ao toque.
  static const Duration movimentoToque = Duration(milliseconds: 110);

  /// 220 ms — troca de tela.
  static const Duration movimentoTroca = Duration(milliseconds: 220);

  /// 240 ms — página que entra (deslize e esmaecer curtos).
  static const Duration movimentoPagina = Duration(milliseconds: 240);

  /// O quanto o botão principal encolhe ao toque.
  static const double encolheToque = 0.97;

  /// 280 ms — painel (folha que sobe).
  static const Duration movimentoPainel = Duration(milliseconds: 280);

  /// A curva do padrão: acelera no começo e freia no fim.
  static const Curve curva = Cubic(0.2, 0, 0, 1);

  /// Zero o movimento pedido quando o tema é alto contraste ou o aparelho
  /// pede menos movimento; fora desses dois casos, devolve [pedido] como está.
  ///
  /// `menosMovimento` é o `MediaQuery.disableAnimations` do `BuildContext`
  /// (a preferência de "reduzir movimento" do aparelho).
  static Duration movimento({
    required Duration pedido,
    required bool altoContraste,
    required bool menosMovimento,
  }) {
    if (altoContraste || menosMovimento) return Duration.zero;
    return pedido;
  }
}

/// Atalho de medida no `BuildContext`: zero o movimento conforme o tema em uso
/// e a preferência de movimento do aparelho.
extension PsMedidasContexto on BuildContext {
  /// O aparelho pede menos movimento (`MediaQuery.disableAnimations`).
  bool get prefereMenosMovimento => MediaQuery.of(this).disableAnimations;

  /// [PsMedidas.movimento] com o contexto medido aqui: alto contraste vem dos
  /// tokens do tema (`context.psCores`) e "menos movimento" da `MediaQuery`.
  Duration movimento(Duration pedido) => PsMedidas.movimento(
    pedido: pedido,
    altoContraste: psCores.altoContraste,
    menosMovimento: prefereMenosMovimento,
  );
}

import 'package:flutter/material.dart';

import 'patiosul_brand.dart';

/// O logo completo da marca, na versão certa para a cor do fundo: letras
/// amarelas sobre fundo escuro, letras pretas sobre fundo claro.
class PatiosulLogo extends StatelessWidget {
  const PatiosulLogo({required this.fundo, this.largura = 200, super.key});

  /// A cor sobre a qual o logo é desenhado.
  final Color fundo;

  final double largura;

  @override
  Widget build(BuildContext context) {
    final escuro =
        ThemeData.estimateBrightnessForColor(fundo) == Brightness.dark;
    return Image.asset(
      escuro ? patiosulLogoAsset : patiosulLogoEscuroAsset,
      width: largura,
      height: largura / patiosulLogoProporcao,
      fit: BoxFit.contain,
      // O nome faz parte do desenho; o leitor de tela o lê daqui.
      semanticLabel: patiosulLogoRotulo,
    );
  }
}

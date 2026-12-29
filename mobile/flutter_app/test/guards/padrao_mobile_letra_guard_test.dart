import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

import 'support/padrao_mobile_catraca.dart';
import 'support/padrao_mobile_letra_analisador.dart';

const fixture = 'test/fixtures/padrao_mobile_letra_fora.json';

void main() {
  final fontes = lerFontesDaCatraca();

  test('L1/L2: a catraca tipográfica por arquivo está atualizada', () {
    final baseline = jsonDecode(File(fixture).readAsStringSync()) as Map;
    final atual = jsonDecode(gerarJsonCatraca(fontes)) as Map;
    expect(
      compararCatraca(
        Map<String, int>.from(baseline),
        Map<String, int>.from(atual),
      ),
      isEmpty,
      reason: 'Converta os usos novos para PsLetra e registre os ganhos.',
    );
  });

  test('L3: nenhuma letra abaixo de 12 sp', () {
    expect(_violacoes(fontes, 'L3'), isEmpty);
  });

  test('L4: ninguém trava a escala de letra do aparelho', () {
    expect(_violacoes(fontes, 'L4'), isEmpty);
  });
}

List<String> _violacoes(Map<String, String> fontes, String regra) {
  return [
    for (final MapEntry(:key, :value) in fontes.entries)
      for (final ocorrencia in analisarLetra(value))
        if (ocorrencia.categoria == regra) '$key:${ocorrencia.linha}',
  ];
}

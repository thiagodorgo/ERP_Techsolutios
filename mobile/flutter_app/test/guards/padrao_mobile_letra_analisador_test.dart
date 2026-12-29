import 'package:flutter_test/flutter_test.dart';

import 'support/padrao_mobile_letra_analisador.dart';

void main() {
  test(
    'só PsLetra passa: número, variável, ternário, conta e copyWith contam',
    () {
      final ocorrencias = analisarLetra('''
void exemplo() {
  f(fontSize: PsLetra.tituloTela);
  f(fontSize: PsLetra.tituloCartao);
  f(fontSize: PsLetra.corpo);
  f(fontSize: PsLetra.rotulo);
  f(fontSize: PsLetra.legenda);
  f(fontSize: 12);
  f(fontSize: tamanho);
  f(fontSize: ok ? PsLetra.corpo : PsLetra.rotulo);
  style.copyWith(fontSize: PsLetra.rotulo + 1);
  f(fontSize: PsLetra.escala);
  f(fontSize: outro.PsLetra.corpo);
}
''');
      expect(ocorrencias.map((o) => (o.linha, o.categoria)).toList(), [
        (7, 'L1'),
        (8, 'L1'),
        (9, 'L1'),
        (10, 'L1'),
        (10, 'L3'),
        (11, 'L1'),
        (12, 'L1'),
      ]);
    },
  );

  test('nome com fontSize em parâmetro ou campo conta na catraca', () {
    final ocorrencias = analisarLetra('''
// fontSize: 10; double fakeFontSize;
class Exemplo {
  final double fontSize, valueFontSize;
  Exemplo(this.fontSize, {required double maxFontSize});
  void f(double fontSizeParam) {
    const texto = "fontSize: 10 e outroFontSize";
    print(this.fontSize);
    final localFontSize = 14;
    final (patternFontSize, outro) = (12, 1);
  }
}
''');
    expect(ocorrencias.map((o) => (o.linha, o.categoria)).toList(), [
      (3, 'L2'),
      (3, 'L2'),
      (4, 'L2'),
      (4, 'L2'),
      (5, 'L2'),
      (8, 'L2'),
      (9, 'L2'),
    ]);
  });

  test('nenhuma letra abaixo de 12 sp', () {
    final ocorrencias = analisarLetra('''
const miudo = 11.5;
void exemplo(bool grande) {
  f(fontSize: 11.9);
  f(fontSize: grande ? 16 : 11);
  f(fontSize: miudo);
  f(fontSize: 12);
  f(fontSize: PsLetra.corpo);
  // f(fontSize: 1);
}
''');
    expect(ocorrencias.where((o) => o.categoria == 'L3').map((o) => o.linha), [
      3,
      4,
      5,
    ]);
  });

  test('ninguém trava a escala de letra do aparelho', () {
    final ocorrencias = analisarLetra('''
void exemplo(context) {
  f(textScaler: TextScaler.noScaling);
  f(textScaleFactor: 1.0);
  f(textScaler: TextScaler.linear(1.0));
  f(textScaler: const TextScaler.linear(1.0));
  f(textScaler: const OutroScaler.linear(1.0));
  f(textScaler: MediaQuery.textScalerOf(context));
  // f(textScaler: TextScaler.noScaling);
}
''');
    expect(ocorrencias.where((o) => o.categoria == 'L4').map((o) => o.linha), [
      2,
      3,
      4,
      5,
    ]);
  });
}

import 'package:flutter_test/flutter_test.dart';

import 'support/padrao_mobile_catraca.dart';

void main() {
  test('contagem igual é aceita', () {
    expect(compararCatraca({'lib/a.dart': 2}, {'lib/a.dart': 2}), isEmpty);
  });
  test('crescimento em arquivo conhecido reprova', () {
    expect(compararCatraca({'lib/a.dart': 2}, {'lib/a.dart': 3}), isNotEmpty);
  });
  test('ocorrência em arquivo novo reprova', () {
    expect(compararCatraca({}, {'lib/novo.dart': 1}), isNotEmpty);
  });
  test('redução parcial exige atualizar o baseline', () {
    expect(compararCatraca({'lib/a.dart': 3}, {'lib/a.dart': 2}), isNotEmpty);
    expect(compararCatraca({'lib/a.dart': 2}, {'lib/a.dart': 2}), isEmpty);
  });
  test('arquivo zerado não pode ficar no baseline', () {
    expect(compararCatraca({'lib/a.dart': 1}, {}), isNotEmpty);
    expect(compararCatraca({}, {}), isEmpty);
  });
  test('geração ordena caminhos, normaliza separadores e conta L1 e L2', () {
    final fontes = {
      r'lib\z.dart': 'void f(double fontSize) { g(fontSize: 12); }',
      'lib/a.dart': 'void f() { g(fontSize: tamanho); }',
      'lib/zero.dart': 'void f() { g(fontSize: PsLetra.corpo); }',
    };
    expect(
      gerarJsonCatraca(fontes),
      '{\n  "lib/a.dart": 1,\n  "lib/z.dart": 2\n}\n',
    );
  });
}

// appvis1-2412 (COMUM-APP-VISUAL-2412, item 1.c) — guarda do Marionette.
//
// O Marionette é SÓ de desenvolvimento: vive numa entrada separada FORA de
// `lib/` (`dev/main_marionette.dart`), aberta com `flutter run -t`. Esta guarda
// reprova qualquer citação de `marionette` dentro de `lib/` — o `main.dart` de
// produção nunca o importa, e o pacote não entra no APK de release.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

Map<String, String> _fontes() {
  final out = <String, String>{};
  for (final e in Directory('lib').listSync(recursive: true)) {
    if (e is! File || !e.path.endsWith('.dart')) continue;
    out[e.path.replaceAll(r'\', '/')] = e.readAsStringSync();
  }
  return out;
}

void main() {
  final fontes = _fontes();

  test('a árvore lib/ foi lida', () {
    expect(fontes.length, greaterThan(50));
  });

  test('nenhuma citação de marionette dentro de lib/', () {
    final achados = <String>[];
    final re = RegExp('marionette', caseSensitive: false);
    for (final entry in fontes.entries) {
      final linhas = entry.value.split('\n');
      for (var i = 0; i < linhas.length; i++) {
        for (final m in re.allMatches(linhas[i])) {
          achados.add('${entry.key}:${i + 1}: ${m.group(0)}');
        }
      }
    }
    expect(achados, isEmpty, reason: achados.join('\n'));
  });

  test('a entrada de desenvolvimento existe FORA de lib/', () {
    final caminho = 'dev/main_marionette.dart';
    final arquivo = File(caminho);
    expect(arquivo.existsSync(), isTrue, reason: '$caminho deve existir');
    expect(
      arquivo.readAsStringSync(),
      contains('MarionetteBinding.ensureInitialized'),
    );
  });
}

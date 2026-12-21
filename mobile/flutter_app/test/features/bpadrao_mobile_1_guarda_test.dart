// B-PADRAO-MOBILE — fatia MB-1 (cores com o tema ativo em colorsFor /
// detalheOsPrazoCores + guarda).
//
// T-01 (CA-01): nenhuma função de cor em `lib/` tem um tema fixo como valor
// padrão; toda chamada de `colorsFor` passa o tema ativo. A quebra vem dos dois
// sentidos:
//   - um parâmetro de cor com `= PsCores.<tema>` (ex.: re-adicionar
//     `PsCores c = PsCores.claro,` em `MobilePill.colorsFor`) — o regex de
//     padrão (`=\s*PsCores\.\w+\s*[,)\]]`) pega o default antes de qualquer
//     vírgula, parêntese ou colchete que o siga;
//   - uma chamada `colorsFor(PillTone.x)` sem o tema — o regex de chamada com
//     um único argumento (`colorsFor\(\s*[^,()]*\s*\)`) só não casa quando o
//     segundo argumento está presente.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

const _tokens = 'lib/shared/theme/ps_cores.dart';

/// Os arquivos Dart de `lib/`, com o caminho em barras normais.
Map<String, String> _fontes() {
  final out = <String, String>{};
  for (final e in Directory('lib').listSync(recursive: true)) {
    if (e is! File || !e.path.endsWith('.dart')) continue;
    out[e.path.replaceAll(r'\', '/')] = e.readAsStringSync();
  }
  return out;
}

/// Cada ocorrência de [re] por arquivo, como `caminho:linha: trecho`.
List<String> _ocorrencias(
  Map<String, String> fontes,
  RegExp re, {
  Set<String> fora = const {},
}) {
  final achados = <String>[];
  for (final entry in fontes.entries) {
    if (fora.contains(entry.key)) continue;
    final linhas = entry.value.split('\n');
    for (var i = 0; i < linhas.length; i++) {
      for (final m in re.allMatches(linhas[i])) {
        achados.add('${entry.key}:${i + 1}: ${m.group(0)}');
      }
    }
  }
  return achados;
}

void main() {
  final fontes = _fontes();

  test('a árvore lib/ foi lida', () {
    expect(fontes.length, greaterThan(50));
    expect(fontes.containsKey(_tokens), isTrue);
  });

  group('T-01 · nenhuma função de cor com tema fixo', () {
    test('nenhuma função de cor tem tema fixo como valor padrão', () {
      final padroes = _ocorrencias(
        fontes,
        RegExp(r'=\s*PsCores\.\w+\s*[,)\]]'),
      );
      expect(padroes, isEmpty, reason: padroes.join('\n'));
    });

    test('toda chamada de colorsFor passa o tema ativo (2 argumentos)', () {
      final semTema = _ocorrencias(
        fontes,
        RegExp(r'colorsFor\(\s*[^,()]*\s*\)'),
      );
      expect(semTema, isEmpty, reason: semTema.join('\n'));
    });
  });
}

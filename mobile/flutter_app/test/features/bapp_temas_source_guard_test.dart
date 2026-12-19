// B-APP-TEMAS — a guarda do código-fonte do app de campo.
//
// T-06 (CA-06): o app tem um layout por tela; nenhum diretório `aparencias`,
// nada de `core/appearance` e nenhum símbolo do mecanismo A/B/C em `lib/`.
// T-07 (CA-07): nenhuma cor solta fora de `ps_cores.dart` (a única fonte de
// cor), nenhum `Colors.*`, `MaterialColor` nem cor estática do
// `ErpMobileTheme`; os azuis, o navy e o ciano antigos não voltam; o azul da
// Informação do Claro aparece uma vez só, no token.
//
// Exceção nominal: `features/checklists/domain/signature_image.dart` desenha a
// assinatura em PNG (fundo branco e traço escuro do arquivo gerado), fora da
// apresentação.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

const _tokens = 'lib/shared/theme/ps_cores.dart';
const _assinatura = 'lib/features/checklists/domain/signature_image.dart';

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

  group('T-06 · um layout por tela, sem o mecanismo A/B/C', () {
    test('nenhum diretório aparencias e nada em core/appearance', () {
      final proibidos = [
        for (final e in Directory('lib').listSync(recursive: true))
          if (e.path.replaceAll(r'\', '/').contains('/aparencias') ||
              e.path.replaceAll(r'\', '/').startsWith('lib/core/appearance'))
            e.path.replaceAll(r'\', '/'),
      ];
      expect(proibidos, isEmpty, reason: proibidos.join(' | '));
    });

    test('nenhum símbolo da escolha de aparência em lib/', () {
      final achados = _ocorrencias(
        fontes,
        RegExp(
          r'AppAppearance|screenAppearanceProvider|appAppearance|'
          r'AppearanceKey|aparencia-',
        ),
      );
      expect(achados, isEmpty, reason: achados.join('\n'));
    });
  });

  group('T-07 · nenhuma cor solta', () {
    test('cor RGB só em ps_cores.dart (e na assinatura em PNG)', () {
      final achados = _ocorrencias(
        fontes,
        RegExp(r'Color\(\s*0x|Color\.from(ARGB|RGBO)\('),
        fora: {_tokens, _assinatura},
      );
      expect(achados, isEmpty, reason: achados.join('\n'));
    });

    test(
      'nenhum Colors.*, MaterialColor nem cor estática do ErpMobileTheme',
      () {
        final achados = _ocorrencias(
          fontes,
          RegExp(
            r'\bColors\.\w+|\bMaterialColor\b|'
            r'ErpMobileTheme\.(?!light\(|dark\(|highContrast\(|_)\w+',
          ),
        );
        expect(achados, isEmpty, reason: achados.join('\n'));
      },
    );

    test('o azul, o navy e o ciano antigos não voltam', () {
      final achados = _ocorrencias(
        fontes,
        RegExp(r'2563EB|0D1B2A|16324A|F1F5F9|00E5FF', caseSensitive: false),
      );
      expect(achados, isEmpty, reason: achados.join('\n'));
    });

    test('o azul da Informação aparece uma vez, no token do Claro', () {
      final achados = _ocorrencias(
        fontes,
        RegExp('1D4ED8', caseSensitive: false),
      );
      expect(achados, hasLength(1), reason: achados.join('\n'));
      expect(achados.single, startsWith('$_tokens:'));

      final tokens = fontes[_tokens]!;
      final inicio = tokens.indexOf('static const claro = PsCores(');
      final fim = tokens.indexOf('static const escuro = PsCores(');
      expect(inicio, greaterThanOrEqualTo(0));
      expect(fim, greaterThan(inicio));
      expect(
        tokens.substring(inicio, fim),
        contains('informacao: Color(0xFF1D4ED8)'),
      );
    });
  });
}

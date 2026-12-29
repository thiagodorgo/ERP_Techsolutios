import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

/// B-LEG-M10-08 08a · T-A07 — guarda de superfície do app de campo.
///
/// Regra vigente (mandato): só Técnico de Campo (guincho) e autoridade usam o
/// app; o escritório usa a web. Este teste NÃO substitui os widget tests dos
/// blocos donos; ele valida o registro docs/migracao-legado/m10 contra o
/// inventário real de rotas do app (lib/app/router.dart):
/// - as telas móveis decididas estão no registro com canal `app` e prova real;
/// - telas de escritório/leilão/relatório/consulta BIN NÃO existem no app;
/// - telas saídas do app não voltam como canal `app` no registro.
void main() {
  // O cwd do `flutter test` é mobile/flutter_app; o repo fica dois níveis acima.
  final repo = Directory('../../').absolute.path;
  String ler(String relativo) => File('$repo/$relativo').readAsStringSync();

  List<List<String>> linhasRegistro() {
    final csv = ler('docs/migracao-legado/m10/paridade-app-campo.csv');
    final linhas = csv.trimRight().split(RegExp(r'\r?\n'));
    linhas.removeAt(0); // cabeçalho
    return linhas.map((l) => l.split(';')).toList();
  }

  group(
    'M10-08 08a Flutter: o app contém só guincho e cobre as telas móveis decididas',
    () {
      test('rotas do guincho existem no inventário do app', () {
        final router = ler('mobile/flutter_app/lib/app/router.dart');
        expect(router.contains("path: '/login'"), isTrue);
        expect(router.contains("path: '/work-orders'"), isTrue);
        expect(router.contains("path: '/work-orders/:workOrderId'"), isTrue);
        expect(router.contains("path: '/checklists/:checklistId/run'"), isTrue);
        expect(router.contains("path: '/authority/request-removal'"), isTrue);
      });

      test('nenhuma rota de escritório/leilão/relatório/BIN existe no app', () {
        final router = ler('mobile/flutter_app/lib/app/router.dart');
        expect(router.contains("'/releases'"), isFalse);
        expect(router.contains("'/auctions'"), isFalse);
        expect(router.contains("'/reports'"), isFalse);
        expect(router.contains("'/leiloes'"), isFalse);
        expect(router.contains("'/bin'"), isFalse);
      });

      test(
        'registro: telas com canal app são exatamente o conjunto móvel decidido',
        () {
          final telasApp =
              linhasRegistro()
                  .where((c) => c[0] == 'SCREEN' && c[3] == 'app')
                  .map((c) => c[1])
                  .toList()
                ..sort();
          const decididas = <String>[
            'app-campo-030',
            'app-campo-032',
            'app-campo-034',
            'app-campo-035',
            'app-campo-036',
            'app-campo-037',
            'app-campo-038',
            'app-campo-039',
            'app-campo-046',
          ];
          expect(telasApp, equals(decididas));
        },
      );

      test(
        'registro: cada tela do app cita prova que existe no repositório',
        () {
          for (final c in linhasRegistro().where(
            (c) => c[0] == 'SCREEN' && c[3] == 'app',
          )) {
            final status = c[9];
            if (status == 'pendente') continue;
            expect(
              status,
              equals('covered'),
              reason: 'status inválido em ${c[1]}',
            );
            final arquivo = c[6];
            final titulo = c[7];
            expect(
              arquivo.isNotEmpty,
              isTrue,
              reason: '${c[1]} sem arquivo de prova',
            );
            expect(
              File('$repo/$arquivo').existsSync(),
              isTrue,
              reason: '${c[1]}: prova ausente $arquivo',
            );
            expect(
              ler(arquivo).contains(titulo),
              isTrue,
              reason: '${c[1]}: título não literal em $arquivo',
            );
          }
        },
      );

      test('registro: telas saídas do app nunca têm canal app', () {
        const saidas = <String>{
          'SCREEN:app-campo-031',
          'SCREEN:app-campo-040',
          'SCREEN:app-campo-041',
          'SCREEN:app-campo-042',
          'SCREEN:app-campo-045',
          'FLOW:app-campo-025',
          'FLOW:app-campo-040',
          'FLOW:app-campo-042',
        };
        for (final c in linhasRegistro()) {
          if (saidas.contains('${c[0]}:${c[1]}')) {
            expect(
              c[3],
              isNot(equals('app')),
              reason: '${c[0]}:${c[1]} saiu do app e não pode ter canal app',
            );
          }
        }
      });
    },
  );
}

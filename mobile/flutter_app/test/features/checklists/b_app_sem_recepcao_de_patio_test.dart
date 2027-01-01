import 'dart:io';

import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:flutter_test/flutter_test.dart';

// D-DONO-2312-RECEBER-CARRO-SO-NA-WEB e D-DONO-2512-OPERADOR-PATIO-SO-WEB: o
// guincheiro só entrega no pátio. D-DONO-0101 trouxe o operador de pátio para o
// app, em telas só dele (`yard_operation`), abertas pelo acesso do servidor. O
// guincheiro continua sem receber nem vistoriar no pátio.

const _operadorDePatio = 'lib/features/yard_operation/';

// A vistoria de uma OS também termina em "Concluir vistoria" (antes "Concluir
// checklist"): só este rótulo, só nesta tela, e ela não fala em pátio.
const _vistoriaDaOs = 'lib/features/checklists/ui/checklist_run_screen.dart';

String _lib() => Directory('lib')
    .listSync(recursive: true)
    .whereType<File>()
    .where((f) => f.path.endsWith('.dart'))
    .where((f) => !f.path.replaceAll(r'\', '/').startsWith(_operadorDePatio))
    .map(
      (f) => f.path.replaceAll(r'\', '/') == _vistoriaDaOs
          ? f.readAsStringSync().replaceAll("'Concluir vistoria'", '')
          : f.readAsStringSync(),
    )
    // Só o que a pessoa lê: comentários não contam.
    .expand((s) => s.split('\n'))
    .where((l) => !l.trimLeft().startsWith('//'))
    .join('\n');

void main() {
  test('o app não tem rota de pátio (lista, fotos da entrada, recepção)', () {
    final router = File('lib/app/router.dart').readAsStringSync();
    expect(router, isNot(contains('/yard-processes')));
    expect(router, isNot(contains('YardProcessesScreen')));
  });

  test('o app não tem botão Receber nem Concluir vistoria de pátio, nem '
      'entrada para a vistoria de pátio', () {
    final source = _lib();
    for (final label in const [
      r'''['"]Receber( no pátio| (o )?(carro|veículo))?['"]''',
      r'''['"]Concluir (a )?vistoria( de pátio)?['"]''',
      r'''['"]Dados da recepção['"]''',
    ]) {
      expect(source, isNot(matches(RegExp(label))), reason: label);
    }
    final home = File('lib/shared/ui/home_screen.dart').readAsStringSync();
    expect(home, isNot(contains('Vistoria de pátio')));
    expect(home, isNot(contains('yard-processes')));
  });

  test('a operação do pátio só abre pelo acesso do servidor', () {
    final router = File('lib/app/router.dart').readAsStringSync();
    expect(
      router,
      contains(
        "if ((yardRoute || loc == '/field-operations') && !yard) return home;",
      ),
    );
    final screen = File(
      '${_operadorDePatio}yard_operation_home_screen.dart',
    ).readAsStringSync();
    expect(screen, contains('if (!access.enabled)'));
  });

  test('a tabela local de rascunho da recepção continua no aparelho', () async {
    final db = AppDatabase.openInMemory();
    addTearDown(db.close);
    expect(
      await db.customSelect('SELECT id FROM yard_reception_drafts').get(),
      isEmpty,
    );
  });
}

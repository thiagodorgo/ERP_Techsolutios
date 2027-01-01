// Começar vistoria só aparece para quem pode; a existente continua em consulta.
import 'package:erp_techsolutions_mobile/features/checklists/ui/signature_pad.dart';
import 'package:flutter_test/flutter_test.dart';

import 'yard_inspection_server_fake.dart';

void main() {
  group('criar vistoria', () {
    testWidgets('sem a permissão, veículo sem vistoria não mostra a entrada', (
      tester,
    ) async {
      final server = YardServerFake(run: null);
      await openYardHome(tester, server, yardReadPermissions);
      expect(find.text('ABC1D23'), findsOneWidget);
      expect(find.text('Vistoria de chegada'), findsNothing);
      expect(find.text('Ver vistoria'), findsNothing);
    });

    testWidgets('sem a permissão, a existente abre só para consulta', (
      tester,
    ) async {
      final server = YardServerFake();
      await openYardHome(tester, server, yardReadPermissions);
      expect(find.text('Vistoria de chegada'), findsNothing);
      await tapVisible(tester, find.text('Ver vistoria'));
      expect(find.text('Marina Costa'), findsOneWidget);
      expect(server.created, isFalse);
      for (final action in [
        'Adicionar foto',
        'Assinar de novo',
        'Salvar e continuar depois',
        'Concluir vistoria',
      ]) {
        expect(find.text(action), findsNothing, reason: action);
      }
      expect(server.calls.every((c) => c.method == 'GET'), isTrue);
    });

    testWidgets('sem leitura de vistoria, nem a consulta aparece', (
      tester,
    ) async {
      await openYardHome(tester, YardServerFake(), {
        'impound:read',
        'impound:receive',
      });
      expect(find.text('Ver vistoria'), findsNothing);
      expect(find.text('Vistoria de chegada'), findsNothing);
    });

    testWidgets('com a permissão, o veículo sem vistoria começa uma', (
      tester,
    ) async {
      final server = YardServerFake(run: null);
      await openYardHome(tester, server, yardCreatePermissions);
      await tapVisible(tester, find.text('Vistoria de chegada'));
      expect(server.created, isTrue);
      expect(find.byType(SignaturePad), findsOneWidget);
    });
  });
}

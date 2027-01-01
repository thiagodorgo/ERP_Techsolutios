// A vistoria de chegada reaberta mostra o que já foi enviado.
import 'package:erp_techsolutions_mobile/features/checklists/ui/signature_pad.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'yard_inspection_server_fake.dart';

void main() {
  group('o que já foi enviado', () {
    testWidgets('fotos, assinatura e nome aparecem ao reabrir', (tester) async {
      final server = YardServerFake();
      await openYardHome(tester, server, yardCreatePermissions);
      await tapVisible(tester, find.text('Vistoria de chegada'));
      expect(find.bySemanticsLabel('Abrir a foto 1'), findsOneWidget);
      expect(find.bySemanticsLabel('Abrir a foto 2'), findsOneWidget);
      expect(find.bySemanticsLabel('Abrir a foto 3'), findsNothing);
      expect(find.bySemanticsLabel('Abrir a assinatura'), findsOneWidget);
      expect(find.text('Marina Costa'), findsOneWidget);
      // Nada a capturar de novo: a área de assinar só abre quando a pessoa pede.
      expect(find.byType(SignaturePad), findsNothing);
      expect(
        server.downloads.map((d) => d.path),
        unorderedEquals([
          for (final id in ['foto-1', 'foto-2', 'assinatura-1'])
            '/api/v1/mobile/checklist-runs/run/attachments/$id/download',
        ]),
      );
    });

    testWidgets('concluir mantém as fotos e a assinatura enviadas', (
      tester,
    ) async {
      final server = YardServerFake();
      await openYardHome(tester, server, yardCreatePermissions);
      await tapVisible(tester, find.text('Vistoria de chegada'));
      await tapVisible(tester, find.text('Concluir vistoria'));
      expect(find.text('Vistoria concluída'), findsWidgets);
      expect(sentAnswer(server, 'photo'), ['foto-1', 'foto-2']);
      expect((sentAnswer(server, 'signature') as Map)['name'], 'Marina Costa');
    });

    testWidgets('foto nova soma às enviadas', (tester) async {
      final server = YardServerFake();
      await openYardHome(tester, server, yardCreatePermissions);
      await tapVisible(tester, find.text('Vistoria de chegada'));
      await tapVisible(tester, find.text('Adicionar foto'));
      await tapVisible(tester, find.text('Salvar e continuar depois'));
      expect(sentAnswer(server, 'photo'), ['foto-1', 'foto-2', 'foto-nova']);
    });

    testWidgets('anexo enviado sem a resposta não pede nova captura', (
      tester,
    ) async {
      final server = YardServerFake()
        ..photoAnswer = null
        ..signatureAnswer = null;
      await openYardHome(tester, server, yardCreatePermissions);
      await tapVisible(tester, find.text('Vistoria de chegada'));
      expect(find.text('Marina Costa'), findsOneWidget);
      await tapVisible(tester, find.text('Concluir vistoria'));
      expect(sentAnswer(server, 'photo'), ['foto-1', 'foto-2']);
      expect(sentAnswer(server, 'signature'), {
        'status': 'signed',
        'role': 'inspector',
        'name': 'Marina Costa',
        'attachmentId': 'assinatura-1',
      });
    });

    testWidgets('assinar de novo é escolha, e pela metade não é enviada', (
      tester,
    ) async {
      final server = YardServerFake();
      await openYardHome(tester, server, yardCreatePermissions);
      await tapVisible(tester, find.text('Vistoria de chegada'));
      await tapVisible(tester, find.text('Assinar de novo'));
      expect(find.byType(SignaturePad), findsOneWidget);
      await tester.enterText(find.byType(TextField), 'Outra pessoa');
      await tapVisible(tester, find.text('Salvar e continuar depois'));
      expect(find.text('Falta o nome ou a assinatura.'), findsOneWidget);
      expect(server.patch, isNull);
      await tapVisible(tester, find.text('Manter a enviada'));
      expect(find.byType(SignaturePad), findsNothing);
      await tapVisible(tester, find.text('Salvar e continuar depois'));
      expect((sentAnswer(server, 'signature') as Map)['name'], 'Marina Costa');
    });

    testWidgets('a assinatura nova substitui a enviada depois do envio', (
      tester,
    ) async {
      final server = YardServerFake();
      await openYardHome(tester, server, yardCreatePermissions);
      await tapVisible(tester, find.text('Vistoria de chegada'));
      await tapVisible(tester, find.text('Assinar de novo'));
      await tester.enterText(find.byType(TextField), 'Outra pessoa');
      await tester.drag(find.byType(SignaturePad), const Offset(60, 20));
      await tester.pump();
      await tester.runAsync(() async {
        await tester.tap(find.text('Salvar e continuar depois'));
        await Future<void>.delayed(const Duration(milliseconds: 300));
      });
      await tester.pumpAndSettle();
      expect(
        (sentAnswer(server, 'signature') as Map)['attachmentId'],
        'foto-nova',
      );
      expect(find.byType(SignaturePad), findsNothing);
      expect(find.text('Outra pessoa'), findsOneWidget);
      expect(find.text('Marina Costa'), findsNothing);
    });

    testWidgets('vistoria concluída abre para conferência, com a foto grande', (
      tester,
    ) async {
      final server = YardServerFake(run: 'completed');
      await openYardHome(tester, server, yardCreatePermissions);
      // Concluída, o cartão não tem botão de vistoria: abre pelas ações.
      await tapVisible(tester, find.text('ABC1D23'));
      await tapVisible(tester, find.text('Vistoria de chegada'));
      expect(server.created, isFalse);
      expect(find.text('Vistoria concluída'), findsOneWidget);
      expect(find.text('Marina Costa'), findsOneWidget);
      for (final action in [
        'Adicionar foto',
        'Assinar de novo',
        'Salvar e continuar depois',
        'Concluir vistoria',
      ]) {
        expect(find.text(action), findsNothing, reason: action);
      }
      await tapVisible(tester, find.bySemanticsLabel('Abrir a foto 1'));
      expect(find.byType(Dialog), findsOneWidget);
    });

    testWidgets('foto que não veio pode ser pedida de novo', (tester) async {
      final server = YardServerFake()..refuseDownloads = 1;
      await openYardHome(tester, server, yardCreatePermissions);
      await tapVisible(tester, find.text('Vistoria de chegada'));
      expect(find.text('Não foi possível carregar as fotos.'), findsOneWidget);
      await tapVisible(tester, find.text('Tentar de novo'));
      expect(find.bySemanticsLabel('Abrir a foto 2'), findsOneWidget);
    });
  });
}

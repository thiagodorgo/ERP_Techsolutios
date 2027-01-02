import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/features/authority/state/authority_auth_notifier.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_removal_store.dart';
import 'package:erp_techsolutions_mobile/features/authority/state/authority_removals_controller.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_request_removal_screen.dart';
import 'package:erp_techsolutions_mobile/shared/ui/ps_componentes.dart';
import 'package:erp_techsolutions_mobile/shared/ui/ps_fotos.dart';

import '../../capturas/captura_helper.dart' show fixarTela;
import 'b_app_autoridade_b2_telas_support.dart';

Future<void> _toca(WidgetTester t, Finder alvo) async {
  await t.ensureVisible(alvo);
  await t.pumpAndSettle();
  await t.tap(alvo);
  await t.pumpAndSettle();
}

Future<void> _foto(WidgetTester t) async {
  await _toca(t, find.text('Adicionar foto'));
  await _toca(t, find.text('Galeria'));
}

Future<List<SyncAction>> _fotosNoAparelho(Cofre cofre) async => [
  for (final a in await cofre.loadQueue())
    if (a.type == kAuthorityRemovalPhotoActionType) a,
];

class _CofreComFalhaNaPrimeiraFoto extends InMemoryEvidenceBlobStore {
  int tentativas = 0;

  @override
  Future<String> save(
    Uint8List bytes, {
    required String contentType,
    String? ref,
  }) async {
    if (++tentativas == 1) throw const FileSystemException('Falha no blob');
    return super.save(bytes, contentType: contentType, ref: ref);
  }
}

void main() {
  testWidgets('CA-B2-02 · sem permissão de foto, o pedido pode ser enviado', (
    t,
  ) async {
    fixarTela(t, const Size(390, 1600));
    final servidor = Servidor();
    await t.pumpWidget(
      appAutoridade(
        tela: const AuthorityRequestRemovalScreen(),
        servidor: servidor,
        cofre: Cofre(),
        blobs: InMemoryEvidenceBlobStore(),
        canUploadPhotos: false,
      ),
    );
    await t.pumpAndSettle();

    expect(find.text('Adicionar foto'), findsNothing);
    await t.enterText(find.byKey(const Key('authority-plate')), 'ABC1D23');
    await _toca(t, find.widgetWithText(PsPrimaryButton, 'Pedir remoção'));

    expect(servidor.recibos.single['plate'], 'ABC1D23');
    expect(servidor.fotos, isEmpty);
    expect(find.text('Pedido enviado'), findsOneWidget);
  });

  testWidgets('CA-B2-02 · foto recusada fica no aparelho com aviso', (t) async {
    fixarTela(t, const Size(390, 1600));
    final servidor = Servidor()..recusarEnvioDeFoto = true;
    final cofre = Cofre();
    final blobs = InMemoryEvidenceBlobStore();
    await t.pumpWidget(
      appAutoridade(
        tela: const AuthorityRequestRemovalScreen(),
        servidor: servidor,
        cofre: cofre,
        blobs: blobs,
      ),
    );
    await t.pumpAndSettle();
    expect(find.text('Fotos (opcional)'), findsOneWidget);
    await t.enterText(find.byKey(const Key('authority-plate')), 'ABC1D23');
    await _foto(t);
    await _toca(t, find.widgetWithText(PsPrimaryButton, 'Pedir remoção'));

    expect(servidor.recibos, hasLength(1));
    expect(servidor.fotos, isEmpty);
    final foto = (await _fotosNoAparelho(cofre)).single;
    expect(await blobs.load(foto.payload['blob_ref'] as String), isNotNull);
    expect(find.text('Pedido enviado'), findsOneWidget);
    expect(
      find.text('O envio de foto foi recusado. A foto continua no aparelho.'),
      findsOneWidget,
    );
  });

  testWidgets('T-B2-03 · falha só no blob avisa e preserva o envio do pedido', (
    t,
  ) async {
    fixarTela(t, const Size(390, 1600));
    final servidor = Servidor()..offline = true;
    final cofre = Cofre();
    await t.pumpWidget(
      appAutoridade(
        tela: const AuthorityRequestRemovalScreen(),
        servidor: servidor,
        cofre: cofre,
        blobs: _CofreComFalhaNaPrimeiraFoto(),
        offline: true,
      ),
    );
    await t.pumpAndSettle();
    await t.enterText(find.byKey(const Key('authority-plate')), 'ABC1D23');
    await _foto(t);
    await _foto(t);
    await _toca(t, find.widgetWithText(PsPrimaryButton, 'Pedir remoção'));

    final fila = await cofre.loadQueue();
    final pedidos = fila.where((a) => a.type == kAuthorityRemovalActionType);
    expect(pedidos, hasLength(1), reason: 'o pedido deve ficar na fila');
    final pedido = pedidos.single;
    expect(pedido.payload['plate'], 'ABC1D23');
    expect(
      (await _fotosNoAparelho(cofre)).single.payload['parent_action_id'],
      pedido.clientActionId,
    );
    expect(find.text('1 foto não foi incluída no pedido.'), findsOneWidget);
    expect(
      find.text('1 foto guardada no aparelho, ainda para enviar.'),
      findsOneWidget,
    );

    servidor.offline = false;
    final container = ProviderScope.containerOf(
      t.element(find.byType(AuthorityRequestRemovalScreen)),
    );
    await container.read(authorityRemovalsProvider.notifier).sync();
    await t.pumpAndSettle();
    expect(servidor.recibos.single['client_action_id'], pedido.clientActionId);
    expect(servidor.fotos, hasLength(1));
    expect(find.text('Pedido enviado'), findsOneWidget);
    expect(find.text('1 foto enviada.'), findsOneWidget);
  });

  testWidgets(
    'T-B2-03 sem internet, o pedido guarda a foto no aparelho e envia uma vez',
    (t) async {
      fixarTela(t, const Size(390, 1600));
      final servidor = Servidor()..offline = true;
      final cofre = Cofre();
      final blobs = InMemoryEvidenceBlobStore();
      Widget app(Key chave, {required bool offline}) => appAutoridade(
        chave: chave,
        tela: const AuthorityRequestRemovalScreen(),
        servidor: servidor,
        cofre: cofre,
        blobs: blobs,
        offline: offline,
      );
      await t.pumpWidget(app(const Key('antes'), offline: true));
      await t.pumpAndSettle();

      await _foto(t);
      await _foto(t);
      expect(find.byType(PsPhotoThumb), findsNWidgets(2));
      await _toca(t, find.text('Remover').last);
      expect(find.byType(PsPhotoThumb), findsOneWidget);
      await _toca(t, find.widgetWithText(PsPrimaryButton, 'Pedir remoção'));

      final guardada = (await _fotosNoAparelho(cofre)).single;
      expect(guardada.payload['content_type'], 'image/png');
      expect(guardada.payload['file_name'], 'foto.png');
      final blob = guardada.payload['blob_ref'] as String;
      expect(await blobs.load(blob), pngBytes);
      expect(
        find.text('1 foto guardada no aparelho, ainda para enviar.'),
        findsOneWidget,
      );
      expect(servidor.fotos, isEmpty);

      // O app fecha e abre de novo, agora com internet.
      servidor.offline = false;
      await t.pumpWidget(app(const Key('depois'), offline: false));
      await t.pumpAndSettle();
      final container = ProviderScope.containerOf(
        t.element(find.byType(AuthorityRequestRemovalScreen)),
      );
      await container.read(authorityRemovalsProvider.notifier).sync();
      await t.pumpAndSettle();
      await container.read(authorityRemovalsProvider.notifier).sync();
      await t.pumpAndSettle();

      expect(servidor.fotos, hasLength(1));
      expect(servidor.fotos.single.target, fotoRef);
      expect(servidor.fotos.single.bytes, pngBytes);
      expect(await _fotosNoAparelho(cofre), isEmpty);
      expect(await blobs.load(blob), isNull);
    },
  );

  testWidgets('falha ao guardar mantém a foto e o texto para tentar de novo', (
    t,
  ) async {
    fixarTela(t, const Size(390, 1600));
    final cofre = Cofre();
    await t.pumpWidget(
      appAutoridade(
        tela: const AuthorityRequestRemovalScreen(),
        servidor: Servidor(),
        cofre: cofre,
        blobs: InMemoryEvidenceBlobStore(),
      ),
    );
    await t.pumpAndSettle();
    await t.enterText(find.byKey(const Key('authority-plate')), 'ABC1D23');
    await _foto(t);
    cofre.falhar = true;
    await _toca(t, find.widgetWithText(PsPrimaryButton, 'Pedir remoção'));

    expect(find.byType(PsPhotoThumb), findsOneWidget);
    expect(
      t
          .widget<TextField>(find.byKey(const Key('authority-plate')))
          .controller!
          .text,
      'ABC1D23',
    );
    expect(find.textContaining('Não foi possível ler ou guardar'), findsOne);
  });

  testWidgets(
    'até 4 fotos, só JPG ou PNG, e outra credencial começa sem elas',
    (t) async {
      fixarTela(t, const Size(390, 1800));
      final galeria = Galeria();
      await t.pumpWidget(
        appAutoridade(
          tela: const AuthorityRequestRemovalScreen(),
          servidor: Servidor(),
          cofre: Cofre(),
          blobs: InMemoryEvidenceBlobStore(),
          galeria: galeria,
        ),
      );
      await t.pumpAndSettle();

      galeria.proxima = Uint8List.fromList(List.filled(32, 7));
      await _foto(t);
      expect(find.text('Use uma foto em JPG ou PNG.'), findsOneWidget);
      expect(find.byType(PsPhotoThumb), findsNothing);

      galeria.proxima = pngBytes;
      for (var i = 0; i < 4; i++) {
        await _foto(t);
      }
      expect(find.byType(PsPhotoThumb), findsNWidgets(4));
      expect(find.text('Adicionar foto'), findsNothing);
      expect(find.text('4 de 4 fotos'), findsOneWidget);

      final container = ProviderScope.containerOf(
        t.element(find.byType(AuthorityRequestRemovalScreen)),
      );
      (container.read(authorityAuthStateProvider.notifier) as Sessao).trocar(
        'b',
      );
      await t.pumpAndSettle();
      expect(find.byType(PsPhotoThumb), findsNothing);
    },
  );
}

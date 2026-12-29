import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/features/authority/state/authority_auth_notifier.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_repository.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_removal.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_session.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_requests_list.dart';
import 'package:erp_techsolutions_mobile/shared/ui/ps_fotos.dart';

import '../../capturas/captura_helper.dart' show fixarTela;
import 'b_app_autoridade_b2_telas_support.dart';

Future<void> _toca(WidgetTester t, Finder alvo) async {
  await t.ensureVisible(alvo);
  await t.pumpAndSettle();
  await t.tap(alvo);
  await t.pumpAndSettle();
}

Servidor _comPedido() => Servidor()
  ..itens = [
    AuthorityRequestItem.fromServer(const {
      'client_action_id': 'acao-1',
      'photo_target_ref': fotoRef,
      'plate': 'ABC1D23',
      'requested_at': '2026-12-28T12:00:00.000Z',
      'situation': 'received',
    }),
  ];

Future<void> _abreTela(WidgetTester t, Servidor servidor) async {
  fixarTela(t, const Size(390, 1200));
  await t.pumpWidget(
    appAutoridade(
      tela: const Scaffold(
        body: SingleChildScrollView(child: AuthorityRequestsList()),
      ),
      servidor: servidor,
      cofre: Cofre(),
      blobs: InMemoryEvidenceBlobStore(),
    ),
  );
  await t.pumpAndSettle();
}

void main() {
  testWidgets(
    'T-B2-04 a autora abre a própria foto; trocou de credencial, some',
    (t) async {
      final servidor = _comPedido();
      await _abreTela(t, servidor);
      expect(servidor.leituras, isEmpty);

      await _toca(t, find.text('Ver fotos'));
      expect(find.byType(PsPhotoThumb), findsOneWidget);
      await _toca(t, find.byType(PsPhotoThumb));
      expect(find.bySemanticsLabel('Foto aberta'), findsOneWidget);
      expect(servidor.leituras, [
        'jwe-a lista $fotoRef',
        'jwe-a foto f1',
        'jwe-a foto f1',
      ]);

      final container = ProviderScope.containerOf(
        t.element(find.byType(AuthorityRequestsList)),
      );
      servidor.itens = const [];
      (container.read(authorityAuthStateProvider.notifier) as Sessao).trocar(
        'b',
      );
      await t.pumpAndSettle();
      expect(find.byType(PsPhotoThumb), findsNothing);
      expect(find.bySemanticsLabel('Foto aberta'), findsNothing);
    },
  );

  testWidgets('recusa na abertura descarta as fotos; sem internet mantém', (
    t,
  ) async {
    final servidor = _comPedido();
    await _abreTela(t, servidor);
    await _toca(t, find.text('Ver fotos'));

    servidor.recusaFoto = PsPhotoFailure.offline;
    await _toca(t, find.byType(PsPhotoThumb));
    expect(find.byType(PsPhotoThumb), findsOneWidget);
    expect(find.textContaining('Sem internet. Tente abrir'), findsOneWidget);

    servidor.recusaFoto = PsPhotoFailure.denied;
    await _toca(t, find.byType(PsPhotoThumb));
    expect(find.byType(PsPhotoThumb), findsNothing);
    expect(find.textContaining('Acesso não permitido'), findsOneWidget);
  });

  testWidgets('pedido sem foto diz que não há', (t) async {
    final servidor = _comPedido()..refs = const [];
    await _abreTela(t, servidor);
    await _toca(t, find.text('Ver fotos'));
    expect(find.text('Este pedido não tem fotos no pátio.'), findsOneWidget);
  });

  test('a leitura usa só a sessão da autoridade e traduz a recusa', () async {
    final vistos = <RequestOptions>[];
    var status = 200;
    final portal = Dio()
      ..interceptors.add(
        InterceptorsWrapper(
          onRequest: (options, handler) {
            vistos.add(options);
            final resposta = Response<Object?>(
              requestOptions: options,
              statusCode: status,
              data: {
                'data': [
                  {'photo_ref': 'f1', 'content_type': 'image/png'},
                ],
              },
            );
            if (status == 200) {
              handler.resolve(resposta);
            } else {
              handler.reject(
                DioException(
                  requestOptions: options,
                  type: DioExceptionType.badResponse,
                  response: resposta,
                ),
              );
            }
          },
        ),
      );
    final repo = AuthorityRepository(erpDio: Dio(), portalDio: portal);
    expect(await repo.photoRefs('sessao-a', 'alvo'), ['f1']);
    expect(vistos.single.path, '$kAuthorityRemovalsPath/alvo/photos');
    expect(vistos.single.headers[kAuthoritySessionHeader], 'sessao-a');
    expect(
      vistos.single.headers.keys.map((k) => k.toLowerCase()),
      isNot(contains('authorization')),
    );
    status = 404;
    await expectLater(
      repo.photoRefs('sessao-a', 'alvo'),
      throwsA(
        isA<PsPhotoError>().having(
          (e) => e.failure,
          'motivo',
          PsPhotoFailure.denied,
        ),
      ),
    );
  });
}

import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/authority_web/authority_web_app.dart';
import 'package:erp_techsolutions_mobile/authority_web/authority_web_router.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_picker.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/theme/theme_mode_notifier.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_repository.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_removal.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_session.dart';
import 'package:erp_techsolutions_mobile/features/authority_web/authority_web_photo.dart';

import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/ps_componentes.dart';
import 'package:erp_techsolutions_mobile/shared/ui/ps_fotos.dart';
import 'package:erp_techsolutions_mobile/shared/ui/pending_work.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:image_picker/image_picker.dart';

import '../../capturas/captura_helper.dart';
import 'authority_web_envio_test.dart';

// FP-9 F7 (CA-14, T-16): fotos opcionais no navegador da autoridade.

final _png = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
);
const _target = 'e05a7b26-32ec-481e-96d8-1d0394458656';
const _photosPath = '$kAuthorityRemovalsPath/$_target/photos';

String _photoKey(RequestOptions request) =>
    (request.data as FormData).fields.single.value;

class _Picker implements EvidencePickerService {
  final revoked = <String>[];
  Uint8List file = _png;
  late final web = AuthorityWebPhotoPicker(
    pick: (_) async => XFile.fromData(file, path: 'blob:foto'),
    revokeObjectUrl: revoked.add,
  );

  @override
  Future<EvidencePickerResult?> pickImage(EvidenceCaptureSource source) =>
      web.pickImage(source);
}

/// Uma aba com permissão de foto e um servidor de mentira.
({AuthorityWebTestTab tab, _Picker picker}) _open({
  Object? Function(RequestOptions photo)? onPhoto,
}) {
  final picker = _Picker();
  final tab = AuthorityWebTestTab(photoPicker: picker);
  final base = tab.respond;
  tab.respond = (request) async {
    if (request.method == 'POST' && request.path == _photosPath) {
      final data = onPhoto?.call(request);
      if (data is DioException) throw data;
      return {'status': data ?? 'stored'};
    }
    if (request.method == 'POST' && request.path == kAuthorityRemovalsPath) {
      return {'received': true, 'photo_target_ref': _target};
    }
    final data = await base(request);
    return request.path.endsWith('/bootstrap')
        ? {
            ...data,
            'can_upload_photos': true,
            'capabilities': ['request_removal', 'my_requests', 'profile'],
          }
        : data;
  };
  return (tab: tab, picker: picker);
}

List<RequestOptions> _uploads(AuthorityWebTestTab tab) => tab.calls
    .where((r) => r.method == 'POST' && r.path == _photosPath)
    .toList();

void main() {
  test('o endereço temporário é revogado logo depois da leitura', () async {
    final picker = _Picker();
    final picked = await picker.pickImage(EvidenceCaptureSource.gallery);
    expect(picked!.bytes, _png);
    expect(picker.revoked, ['blob:foto']);
  });

  test('nenhuma foto decodificada fica guardada', () {
    TestWidgetsFlutterBinding.ensureInitialized();
    keepNoDecodedPhotos();
    expect(PaintingBinding.instance.imageCache.maximumSize, 0);
    expect(
      File('lib/main_authority_web.dart').readAsStringSync(),
      contains('keepNoDecodedPhotos();'),
    );
  });

  test('a web não usa armazenamento nem cache do navegador para foto', () {
    final sources = Directory(
      'lib/features/authority_web',
    ).listSync().whereType<File>().map((f) => f.readAsStringSync()).join();
    for (final banned in const [
      'localStorage',
      'sessionStorage',
      'indexedDB',
      'createObjectURL',
      'evidence_blob_store.dart',
      'authority_removal_queue',
    ]) {
      expect(sources, isNot(contains(banned)));
    }
  });

  testWidgets('sair descarta a foto escolhida; a foto que não entra é avisada '
      'e nada reenvia sozinho', (tester) async {
    final (:tab, :picker) = _open(onPhoto: (r) => responseError(r, 500));
    final ui = await _Ui.open(tester, tab);
    await ui.go('/authority/request-removal');
    await ui.addPhoto();
    expect(find.byType(PsPhotoThumb), findsOneWidget);
    expect(picker.revoked, ['blob:foto']);

    await ui.go('/authority');
    await ui.go('/authority/request-removal');
    expect(find.byType(PsPhotoThumb), findsNothing);
    expect(find.text('0 de 4 fotos'), findsOneWidget);

    await ui.addPhoto();
    await ui.send();
    expect(_uploads(tab), hasLength(1));
    expect(find.text('1 foto não foi incluída no pedido.'), findsOneWidget);

    tab.network.emit(NetworkStatus.offline);
    await ui.settle();
    tab.network.emit(NetworkStatus.online);
    await ui.settle();
    expect(_uploads(tab), hasLength(1));
    expect(tab.posts, hasLength(1));
    final id = _photoKey(_uploads(tab).single);
    await ui.go('/authority');
    await ui.go('/authority/request-removal');
    await tab.controller.retry(id);
    expect(find.text('Reenviar foto'), findsNothing);
    expect(_uploads(tab), hasLength(1));
    await ui.close();
  });

  testWidgets('resposta perdida de uma de três fotos permite reenviar só ela', (
    tester,
  ) async {
    var attempts = 0;
    final (tab: tab, picker: _) = _open(
      onPhoto: (request) {
        if (++attempts == 2) return responseError(request, 500);
        return 'stored';
      },
    );
    final ui = await _Ui.open(tester, tab);
    await ui.go('/authority/request-removal');
    for (var i = 0; i < 3; i++) {
      await ui.addPhoto();
    }
    expect(tab.container.read(pendingWorkProvider).hasPending, isTrue);
    await ui.send();
    expect(tab.container.read(pendingWorkProvider).hasPending, isTrue);
    expect(_uploads(tab), hasLength(3));
    expect(tab.posts, hasLength(1));
    expect(find.byType(PsPhotoThumb), findsOneWidget);
    final retry = find.text('Reenviar foto');
    await ui.tap(retry);
    expect(_uploads(tab), hasLength(4));
    final ids = _uploads(tab).map(_photoKey).toList();
    expect(ids.take(3).toSet(), hasLength(3));
    expect(ids.last, ids[1]);
    expect(tab.posts, hasLength(1));
    expect(retry, findsNothing);
    expect(find.text('3 fotos enviadas.'), findsOneWidget);
    expect(tab.container.read(pendingWorkProvider).hasPending, isFalse);
    await ui.close();
  });
  test(
    'trocar de sessão durante o reenvio descarta as fotos antigas',
    () async {
      final retryStarted = Completer<void>();
      final lateResponse = Completer<Map<String, Object?>>();
      final tab = _open().tab;
      await tab.authenticate('antiga', canUploadPhotos: true);
      final base = tab.respond;
      var attempts = 0;
      tab.respond = (request) async {
        if (request.method != 'POST' || request.path != _photosPath) {
          return base(request);
        }
        if (++attempts == 1) throw responseError(request, 500);
        retryStarted.complete();
        return lateResponse.future;
      };

      final photo = AuthorityRemovalPhotoInput(_png, 'foto.png', 'image/png');
      expect(await tab.controller.submit(draft, photos: [photo]), isNotNull);
      final id = _photoKey(_uploads(tab).single);
      final retry = tab.controller.retry(id);
      await Future.any([retry, retryStarted.future]);
      expect(retryStarted.isCompleted, isTrue);
      await tab.authenticate('nova', canUploadPhotos: true);
      lateResponse.complete({'status': 'stored'});
      await retry;
      await tab.controller.retry(id);
      expect(_uploads(tab).map(_photoKey), [id, id]);
      expect(_uploads(tab).map((r) => r.headers[kAuthoritySessionHeader]), [
        'antiga',
        'antiga',
      ]);
      expect(tab.posts, hasLength(1));
    },
  );

  testWidgets('recarregar perde as fotos pendentes e pede nova entrada', (
    tester,
  ) async {
    final (tab: tab, picker: _) = _open(
      onPhoto: (request) => responseError(request, 500),
    );
    final ui = await _Ui.open(tester, tab);
    await ui.go('/authority/request-removal');
    await ui.addPhoto();
    await ui.send();
    expect(find.text('Reenviar foto'), findsOneWidget);
    final oldId = _photoKey(_uploads(tab).single);
    await ui.close();

    final (tab: newTab, picker: _) = _open();
    final opened = await _Ui.open(tester, newTab, enter: false);
    expect(find.byKey(const Key('entrar-botao')), findsOneWidget);
    await opened.enter();
    await opened.go('/authority/request-removal');
    expect(find.text('Reenviar foto'), findsNothing);
    await newTab.controller.retry(oldId);
    expect(_uploads(newTab), isEmpty);
    expect(newTab.posts, isEmpty);
    await opened.close();
  });

  testWidgets('foto de tipo recusado fica fora do pedido', (tester) async {
    final (:tab, :picker) = _open();
    picker.file = Uint8List.fromList([71, 73, 70, 56, 57, 97]);
    final ui = await _Ui.open(tester, tab);
    await ui.go('/authority/request-removal');
    await ui.addPhoto();
    expect(find.text('Use uma foto em JPG ou PNG.'), findsOneWidget);
    expect(find.byType(PsPhotoThumb), findsNothing);
    await ui.send();
    expect(tab.posts, hasLength(1));
    expect(_uploads(tab), isEmpty);
    await ui.close();
  });

  testWidgets('foto acima de 10 MB é recusada com aviso', (tester) async {
    final (:tab, :picker) = _open();
    picker.file = Uint8List(10 * 1024 * 1024 + 1)..setAll(0, _png);
    final ui = await _Ui.open(tester, tab);
    await ui.go('/authority/request-removal');
    await ui.addPhoto();
    expect(find.text('Use foto JPG ou PNG de até 10 MB'), findsOneWidget);
    expect(find.byType(PsPhotoThumb), findsNothing);
    expect(picker.revoked, ['blob:foto']);

    // Uma foto que cabe entra em seguida e o aviso sai.
    picker.file = _png;
    await ui.addPhoto();
    expect(find.byType(PsPhotoThumb), findsOneWidget);
    expect(find.text('Use foto JPG ou PNG de até 10 MB'), findsNothing);
    await ui.close();
  });

  testWidgets('foto armazenada aparece como enviada', (tester) async {
    final tab = _open().tab;
    final ui = await _Ui.open(tester, tab);
    await ui.go('/authority/request-removal');
    await ui.addPhoto();
    await ui.send();
    expect(_uploads(tab), hasLength(1));
    expect(find.text('1 foto enviada.'), findsOneWidget);
    await ui.close();
  });

  testWidgets('entra, pede com duas fotos, abre em Meus pedidos e sai', (
    tester,
  ) async {
    final tab = _open().tab;
    final base = tab.respond;
    tab.respond = (request) async =>
        request.method == 'GET' && request.path == kAuthorityRemovalsPath
        ? {
            'items': [
              {'plate': 'ABC1D23', 'photo_target_ref': _target},
            ],
          }
        : await base(request);
    final ui = await _Ui.open(tester, tab);
    await ui.go('/authority/request-removal');
    await tester.enterText(find.byKey(const Key('authority-plate')), 'ABC1D23');
    await ui.addPhoto();
    await ui.addPhoto();
    await ui.send();
    expect(tab.posts, hasLength(1));
    expect(_uploads(tab), hasLength(2));
    expect(find.text('2 fotos enviadas.'), findsOneWidget);
    expect(find.byTooltip('Pedir remoção'), findsNothing);
    final another = find.widgetWithText(PsPrimaryButton, 'Pedir outra');
    await tester.ensureVisible(another);
    await ui.settle();
    expect(another.hitTestable(), findsOneWidget);
    await ui.go('/authority/my-requests');
    await ui.tap(find.text('ABC1D23'));
    expect(find.text('Motivo: não informado'), findsOneWidget);
    expect(find.text('Meus pedidos'), findsOneWidget);
    expect(find.text('Ver fotos'), findsNothing);
    expect(find.byType(PsPhotoGallery), findsOneWidget);
    expect(
      tab.calls.where((r) => r.method == 'GET' && r.path == _photosPath),
      hasLength(1),
    );
    tester.view.physicalSize = const Size(1440, 900);
    await ui.settle();
    expect(find.text('Motivo: não informado'), findsOneWidget);
    expect(find.byType(PsPhotoGallery), findsOneWidget);
    tester.view.physicalSize = const Size(768, 1024);
    await ui.settle();
    expect(find.text('Motivo: não informado'), findsOneWidget);
    expect(find.byType(PsPhotoGallery), findsOneWidget);
    await ui.go('/authority/profile');
    final logout = find.widgetWithText(PsSecondaryButton, 'Sair');
    await tester.scrollUntilVisible(
      logout,
      150,
      scrollable: find.byType(Scrollable).first,
    );
    await ui.tap(logout);
    expect(find.byKey(const Key('entrar-botao')), findsOneWidget);
    expect(tab.calls.where((r) => r.path.endsWith('/logout')), hasLength(1));
    await ui.close();
  });

  testWidgets('401 ao abrir as fotos encerra a sessão da aba', (tester) async {
    final tab = _open().tab;
    final base = tab.respond;
    tab.respond = (request) async {
      if (request.method == 'GET' && request.path == _photosPath) {
        throw responseError(request, 401);
      }
      if (request.method == 'GET' && request.path == kAuthorityRemovalsPath) {
        return {
          'items': [
            {'plate': 'ABC1D23', 'photo_target_ref': _target},
          ],
        };
      }
      return base(request);
    };
    final ui = await _Ui.open(tester, tab);
    await ui.go('/authority/my-requests');
    await ui.tap(find.text('ABC1D23'));
    expect(find.byKey(const Key('entrar-botao')), findsOneWidget);
    expect(
      find.text('O seu acesso terminou. Entre de novo para continuar.'),
      findsOneWidget,
    );
    expect(tab.calls.where((r) => r.path.endsWith('/logout')), isEmpty);
    await ui.close();
  });

  for (final (name, mode) in const [
    ('claro', AppThemeMode.light),
    ('escuro', AppThemeMode.dark),
    ('contraste', AppThemeMode.highContrast),
  ]) {
    testWidgets('captura $name', skip: capturasDir == null, (tester) async {
      await tester.runAsync(() async {
        await loadRoboto();
        await loadMaterialIcons();
      });
      final tab = _open(onPhoto: (r) => responseError(r, 500)).tab;
      final ui = await _Ui.open(tester, tab, mode: mode);
      await ui.go('/authority/request-removal');
      await tester.enterText(
        find.byKey(const Key('authority-plate')),
        'ABC1D23',
      );
      await ui.addPhoto();
      await tester.ensureVisible(find.text('Adicionar foto'));
      await ui.settle();
      await capturar(tester, 'eaautor-2812-390x812-fotos-$name');
      await ui.send();
      await capturar(tester, 'eaautor-2812-390x812-reenvio-$name');
      final base = tab.respond;
      tab.respond = (request) async =>
          request.method == 'GET' && request.path == kAuthorityRemovalsPath
          ? {
              'items': [
                {'plate': 'ABC1D23', 'photo_target_ref': _target},
              ],
            }
          : await base(request);
      await ui.go('/authority/my-requests');
      await ui.tap(find.widgetWithText(TextButton, 'Atualizar'));
      await ui.settle();
      await ui.tap(find.text('ABC1D23'));
      expect(find.byType(PsPhotoGallery), findsOneWidget);
      await capturar(tester, 'eaautor-2812-390x812-pedido-aberto-$name');
      await ui.close();
    });
  }
}

class _Ui {
  _Ui(this.tester, this.tab);

  final WidgetTester tester;
  final AuthorityWebTestTab tab;

  static Future<_Ui> open(
    WidgetTester tester,
    AuthorityWebTestTab tab, {
    AppThemeMode? mode,
    bool enter = true,
  }) async {
    fixarTela(tester, const Size(390, 812));
    final ui = _Ui(tester, tab);
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: tab.container,
        child: const RepaintBoundary(key: capturaKey, child: AuthorityWebApp()),
      ),
    );
    await ui.settle();
    if (enter) await ui.enter();
    if (mode != null) {
      await tab.container.read(themeModeProvider.notifier).setMode(mode);
      await ui.settle();
    }
    return ui;
  }

  Future<void> enter() async {
    await tester.enterText(find.byKey(const Key('entrar-usuario')), 'agente');
    await tester.enterText(find.byKey(const Key('entrar-senha')), 'segredo');
    await tap(find.byKey(const Key('entrar-botao')));
  }

  Future<void> settle() async {
    for (var i = 0; i < 15; i++) {
      await tester.pump(const Duration(milliseconds: 40));
    }
  }

  Future<void> go(String path) async {
    tab.container.read(authorityWebRouterProvider).go(path);
    await settle();
  }

  Future<void> tap(Finder finder) async {
    await tester.ensureVisible(finder);
    await tester.pump();
    await tester.tap(finder);
    await settle();
  }

  Future<void> addPhoto() async {
    await tap(find.text('Adicionar foto'));
    await tap(find.text('Galeria'));
  }

  Future<void> send() async {
    final button = find.widgetWithText(PsPrimaryButton, 'Pedir remoção');
    await tester.scrollUntilVisible(
      button,
      200,
      scrollable: find.byType(Scrollable).first,
    );
    await tap(button);
  }

  Future<void> close() async {
    await tester.pumpWidget(const SizedBox());
    tab.container.dispose();
    await tester.pump();
  }
}

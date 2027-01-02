import 'yard_l6_capture.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/theme/ps_cores.dart';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_picker.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/yard_entry_photo.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_arrival_photos_screen.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_access.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_backend.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_http.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

final _bytes = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
);
final _photo = EvidencePickerResult(
  fileName: 'chegada.png',
  mimeType: 'image/png',
  sizeBytes: _bytes.length,
  captureSource: EvidenceCaptureSource.gallery,
  bytes: _bytes,
);

class _Picker extends EvidencePickerService {
  @override
  Future<EvidencePickerResult?> pickImage(EvidenceCaptureSource source) async =>
      _photo;
}

class _Photos extends YardOperationBackend {
  bool fail = true;
  bool stored = false;
  int previews = 0;
  final ids = <String>[];
  @override
  bool get canCreateInspection => true;
  @override
  bool get onlineOnly => true;
  @override
  Future<YardArrivalPhotos> arrivalPhotos(
    String processId, {
    required bool online,
  }) async => YardArrivalPhotos(
    requirements: const [
      YardPhotoRequirement(position: 'front', label: 'Frente', required: true),
    ],
    photos: stored
        ? const [
            YardArrivalPhoto(
              position: 'front',
              status: 'Enviada',
              serverId: 'photo-id',
            ),
          ]
        : const [],
  );
  @override
  Future<Uint8List> loadArrivalPhoto(String processId, String photoId) async {
    previews++;
    return _bytes;
  }

  @override
  Future<String> saveArrivalPhoto({
    required String processId,
    required String position,
    required String clientActionId,
    required EvidencePickerResult picked,
  }) async {
    ids.add(clientActionId);
    expect(picked.bytes, _bytes);
    return fail ? 'pending_review' : 'stored';
  }

  @override
  Future<YardOperationPage> list({
    required bool online,
    String search = '',
    int offset = 0,
  }) async => const YardOperationPage([]);
  @override
  Future<Widget> inspection(String processId) => throw UnimplementedError();
  @override
  Future<List<YardCollectionValue>?> compare(String processId) async => null;
  @override
  Future<YardReception> reception(String processId) async =>
      const YardReception();
  @override
  Future<void> receive(String processId) => throw UnimplementedError();
}

void main() {
  setUpAll(loadYardCaptureFonts);
  for (final variant in [
    ('claro', ErpMobileTheme.light()),
    ('escuro', ErpMobileTheme.dark()),
    ('contraste', ErpMobileTheme.highContrast()),
  ]) {
    testWidgets('L6 captura fotos ${variant.$1} 390x812 fonte 1.5', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(390, 812);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            yardOperationAccessProvider.overrideWithValue(
              const YardOperationAccess(enabled: true),
            ),
          ],
          child: MaterialApp(
            theme: variant.$2,
            builder: (context, child) => yardCaptureFrame(context, child!, 1.5),
            home: YardArrivalPhotosScreen(
              processId: 'process',
              backend: _Photos(),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Frente · obrigatória'), findsOneWidget);
      expect(tester.takeException(), isNull);
      await captureYardScreen(tester, 'fotos-${variant.$1}');
    });
  }

  testWidgets('T-43 faixa carrega a imagem já enviada quando fica visível', (
    tester,
  ) async {
    final backend = _Photos()..stored = true;
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          yardOperationAccessProvider.overrideWithValue(
            const YardOperationAccess(enabled: true),
          ),
        ],
        child: MaterialApp(
          home: YardArrivalPhotosScreen(processId: 'process', backend: backend),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(backend.previews, 1);
    expect(find.byType(Image), findsOneWidget);
    expect(find.text('Enviada'), findsOneWidget);
    // A5 — com a foto gravada, o botão não pede de novo a obrigatória.
    expect(find.text('Frente\nEnviada · trocar'), findsOneWidget);
    expect(find.textContaining('obrigatória'), findsNothing);
  });
  test(
    'T-42 foto guardada é baixada pelo cliente autenticado e por endereço interno',
    () async {
      final calls = <RequestOptions>[];
      final dio = Dio();
      dio.interceptors.add(
        InterceptorsWrapper(
          onRequest: (o, h) {
            calls.add(o);
            h.resolve(
              Response(
                requestOptions: o,
                statusCode: 200,
                data: o.path.endsWith('/download')
                    ? _bytes
                    : {
                        'photos': [
                          {
                            'id': 'photo-id',
                            'position': 'front',
                            'stage': 'ENTRY',
                            'status': 'stored',
                            'downloadPath': 'https://unused.invalid/foto',
                          },
                        ],
                      },
              ),
            );
          },
        ),
      );
      final backend = DioYardOperationBackend(
        dio,
        permissions: {'impound:read', 'impound:record_entry_inspection'},
        isOnline: () => true,
      );
      final photos = await backend.storedArrivalPhotos('process');
      expect(photos.single.serverId, 'photo-id');
      expect(
        await backend.loadArrivalPhoto('process', photos.single.serverId!),
        _bytes,
      );
      expect(
        calls.last.path,
        '/api/v1/impound-processes/process/inspection/photos/photo-id/download',
      );
      expect(calls.last.responseType, ResponseType.bytes);
    },
  );
  test('T-44 foto guardada não é buscada sem a permissão de leitura', () async {
    final dio = Dio();
    var calls = 0;
    dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (o, h) {
          calls++;
          h.reject(DioException(requestOptions: o));
        },
      ),
    );
    final backend = DioYardOperationBackend(
      dio,
      permissions: {'impound:record_entry_inspection'},
      isOnline: () => true,
    );
    await expectLater(
      backend.loadArrivalPhoto('process', 'photo-id'),
      throwsStateError,
    );
    expect(calls, 0);
  });
  testWidgets(
    'T-29 foto da recepção só sai da memória com stored e reutiliza a chave',
    (tester) async {
      final backend = _Photos();
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            yardOperationAccessProvider.overrideWithValue(
              const YardOperationAccess(enabled: true),
            ),
            evidencePickerProvider.overrideWithValue(_Picker()),
          ],
          child: MaterialApp(
            home: YardArrivalPhotosScreen(
              processId: 'process',
              backend: backend,
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.textContaining('Frente · obrigatória'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Galeria'));
      await tester.pumpAndSettle();
      expect(find.byType(Image), findsOneWidget);
      expect(find.text('Não enviada'), findsOneWidget);
      expect(
        find.text('Não enviada · continua nesta tela. Tente novamente.'),
        findsOneWidget,
      );
      await Navigator.of(
        tester.element(find.byType(YardArrivalPhotosScreen)),
      ).maybePop();
      await tester.pumpAndSettle();
      expect(find.text('Descartar trabalho não enviado?'), findsOneWidget);
      await tester.tap(find.text('Ficar aqui'));
      await tester.pumpAndSettle();
      expect(find.byType(Image), findsOneWidget);
      backend.fail = false;
      await tester.tap(find.text('Tentar enviar · Frente'));
      await tester.pumpAndSettle();
      expect(backend.ids.length, 2);
      expect(backend.ids.toSet().length, 1);
      expect(find.text('Não enviada'), findsNothing);
    },
  );
  for (final variant in [
    ('claro', ErpMobileTheme.light()),
    ('escuro', ErpMobileTheme.dark()),
    ('contraste', ErpMobileTheme.highContrast()),
  ]) {
    testWidgets(
      'foto que não sobe deixa sair, também sem internet · ${variant.$1}',
      (tester) async {
        final backend = _Photos();
        final container = ProviderContainer(
          overrides: [
            yardOperationAccessProvider.overrideWithValue(
              const YardOperationAccess(enabled: true),
            ),
            evidencePickerProvider.overrideWithValue(_Picker()),
          ],
        );
        addTearDown(container.dispose);
        await tester.pumpWidget(
          UncontrolledProviderScope(
            container: container,
            child: MaterialApp(
              theme: variant.$2,
              home: Builder(
                builder: (context) => TextButton(
                  onPressed: () => Navigator.of(context).push(
                    MaterialPageRoute<void>(
                      builder: (_) => YardArrivalPhotosScreen(
                        processId: 'process',
                        backend: backend,
                      ),
                    ),
                  ),
                  child: const Text('Abrir'),
                ),
              ),
            ),
          ),
        );
        await tester.tap(find.text('Abrir'));
        await tester.pumpAndSettle();
        await tester.tap(find.textContaining('Frente · obrigatória'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Galeria'));
        await tester.pumpAndSettle();
        container.read(networkStatusProvider.notifier).setOffline();
        await tester.pumpAndSettle();
        expect(find.text('Sem internet · nada é salvo aqui'), findsOneWidget);

        await tester.tap(find.byType(BackButton));
        await tester.pumpAndSettle();
        final stay = find.widgetWithText(FilledButton, 'Ficar aqui');
        final discard = find.widgetWithText(TextButton, 'Descartar');
        expect(stay, findsOneWidget);
        expect(
          tester
              .widget<TextButton>(discard)
              .style!
              .foregroundColor!
              .resolve({}),
          tester.element(discard).psCores.erro,
        );
        await tester.tap(stay);
        await tester.pumpAndSettle();
        expect(find.byType(Image), findsOneWidget);

        await tester.tap(find.byType(BackButton));
        await tester.pumpAndSettle();
        await tester.tap(discard);
        await tester.pumpAndSettle();
        expect(find.byType(YardArrivalPhotosScreen), findsNothing);
        expect(find.text('Abrir'), findsOneWidget);
      },
    );
  }
  test(
    'T-30 foto da recepção usa ENTRY, posição e chave; nenhum pátio é escolhido no cliente',
    () async {
      final requests = <RequestOptions>[];
      final dio = Dio();
      dio.interceptors.add(
        InterceptorsWrapper(
          onRequest: (o, h) {
            requests.add(o);
            h.resolve(
              Response(
                requestOptions: o,
                statusCode: 200,
                data: o.method == 'POST'
                    ? {
                        'data': {'status': 'stored'},
                      }
                    : {'photos': []},
              ),
            );
          },
        ),
      );
      final backend = DioYardOperationBackend(
        dio,
        permissions: {'impound:record_entry_inspection'},
        isOnline: () => true,
      );
      expect(
        await backend.saveArrivalPhoto(
          processId: 'process',
          position: 'front',
          clientActionId: 'same-key',
          picked: _photo,
        ),
        'stored',
      );
      final request = requests.last;
      expect(
        request.path,
        '/api/v1/impound-processes/process/inspection/photos',
      );
      final fields = Map.fromEntries((request.data as FormData).fields);
      expect(fields, {
        'stage': 'ENTRY',
        'position': 'front',
        'client_action_id': 'same-key',
      });
    },
  );
}

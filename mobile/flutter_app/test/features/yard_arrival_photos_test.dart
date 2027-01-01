import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_picker.dart';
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
  final ids = <String>[];
  @override
  bool get onlineOnly => true;
  @override
  Future<YardArrivalPhotos> arrivalPhotos(
    String processId, {
    required bool online,
  }) async => const YardArrivalPhotos(
    requirements: [
      YardPhotoRequirement(position: 'front', label: 'Frente', required: true),
    ],
  );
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
      expect(find.text('Envio não confirmado'), findsOneWidget);
      backend.fail = false;
      await tester.tap(find.text('Tentar enviar · Frente'));
      await tester.pumpAndSettle();
      expect(backend.ids.length, 2);
      expect(backend.ids.toSet().length, 1);
      expect(find.text('Envio não confirmado'), findsNothing);
    },
  );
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

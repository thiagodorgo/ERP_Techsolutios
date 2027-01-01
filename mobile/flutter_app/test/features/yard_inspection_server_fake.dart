// Servidor de vistoria de chegada em memória, para os testes da tela.
import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_picker.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_access.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_backend.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_home_screen.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_http.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';

final yardPng = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
);

const yardCreatePermissions = {
  'impound:read',
  'impound:receive',
  'impound:yard_checklist_create',
  'checklist_runs:read',
  'checklist_runs:update',
  'checklist_runs:complete',
};
const yardReadPermissions = {
  'impound:read',
  'impound:receive',
  'checklist_runs:read',
};

class YardPickerFake extends EvidencePickerService {
  @override
  Future<EvidencePickerResult?> pickImage(EvidenceCaptureSource source) async =>
      EvidencePickerResult(
        fileName: 'nova.png',
        mimeType: 'image/png',
        sizeBytes: yardPng.length,
        captureSource: source,
        bytes: yardPng,
      );
}

Map<String, Object?> yardFleetVehicle(
  String plate,
  String status, {
  String model = 'Atego 1719',
  Map<String, Object?>? position,
}) => {
  'id': 'v-$plate',
  'plate': plate,
  'model': model,
  'type': 'tow',
  'base_yard_id': 'y1',
  'status': status,
  'position': position,
};

const yardFleetPoint = {
  'latitude': -23.5,
  'longitude': -46.6,
  'recorded_at': '2027-01-01T12:00:00.000Z',
  'stale': false,
};

Map<String, Object?> yardFleet({
  bool positions = false,
  bool truncated = false,
  List<Map<String, Object?>>? vehicles,
}) => {
  'positions_available': positions,
  'positions_reason': positions ? 'ok' : 'tracking_off',
  'yards': [
    {'id': 'y1', 'name': 'Pátio Norte'},
  ],
  'vehicles':
      vehicles ??
      [
        yardFleetVehicle('ABC1D23', 'in_operation', position: yardFleetPoint),
        yardFleetVehicle('DEF4G56', 'available', model: 'Delivery 11.180'),
        yardFleetVehicle('GHI7J89', 'unavailable'),
      ],
  'generated_at': '2027-01-01T12:05:00.000Z',
  'truncated': truncated,
};

class YardServerFake {
  YardServerFake({this.run = 'in_progress'}) {
    dio.interceptors.add(InterceptorsWrapper(onRequest: _handle));
  }

  final dio = Dio();

  /// A situação da vistoria que já existe; nulo, ainda não há vistoria.
  final String? run;
  Object? photoAnswer = ['foto-1', 'foto-2'];
  Object? signatureAnswer = {
    'status': 'signed',
    'role': 'inspector',
    'name': 'Marina Costa',
    'attachmentId': 'assinatura-1',
  };
  int refuseDownloads = 0;
  Uint8List Function(String path) image = (_) => yardPng;

  /// A frota do pátio; [fleetFailure] recusa com esse código (0: sem rede).
  Map<String, Object?> fleet = yardFleet();
  int? fleetFailure;
  Completer<void>? fleetGate;
  int get fleetReads =>
      paths.where((p) => p == 'GET /api/v1/mobile/yard-fleet').length;
  final calls = <RequestOptions>[];
  Map<String, dynamic>? patch;

  Iterable<String> get paths => calls.map((c) => '${c.method} ${c.path}');
  Iterable<RequestOptions> get downloads =>
      calls.where((c) => c.path.endsWith('/download'));
  bool get created => calls.any((c) => c.path.endsWith('/checklist-actions'));

  static Map<String, Object?> _attachment(
    String id,
    String component, [
    Map<String, Object?> metadata = const {},
  ]) => {
    'id': id,
    'runId': 'run',
    'componentId': component,
    'metadata': metadata,
    'createdAt': '2027-01-01T10:00:00.000Z',
  };

  Future<void> _handle(
    RequestOptions o,
    RequestInterceptorHandler handler,
  ) async {
    calls.add(o);
    if (o.path.endsWith('/yard-fleet')) {
      final (answer, failure) = (fleet, fleetFailure);
      await fleetGate?.future;
      if (failure == null) {
        handler.resolve(
          Response(requestOptions: o, statusCode: 200, data: {'data': answer}),
        );
      } else {
        handler.reject(
          DioException(
            requestOptions: o,
            type: failure == 0
                ? DioExceptionType.connectionError
                : DioExceptionType.badResponse,
            response: failure == 0
                ? null
                : Response(requestOptions: o, statusCode: failure),
          ),
        );
      }
      return;
    }
    Object data = <String, dynamic>{};
    if (o.path.endsWith('/download')) {
      if (refuseDownloads > 0) {
        refuseDownloads--;
        handler.reject(
          DioException(
            requestOptions: o,
            type: DioExceptionType.badResponse,
            response: Response(requestOptions: o, statusCode: 500),
          ),
        );
        return;
      }
      handler.resolve(
        Response(requestOptions: o, statusCode: 200, data: image(o.path)),
      );
      return;
    }
    if (o.path.endsWith('/yard-processes')) {
      data = {
        'items': [
          {
            'process_id': 'process',
            'status': 'RECEPTION',
            'vehicle_plate': 'ABC1D23',
            'yard_name': 'Pátio Norte',
            'entry_inspection_run_id': run == null ? null : 'run',
            'entry_inspection_status': run,
          },
        ],
        'pagination': {'total': 1, 'limit': 20, 'offset': 0},
      };
    } else if (o.path.endsWith('/available')) {
      data = {
        'process_id': 'process',
        'state': {
          'status': run ?? 'not_started',
          'run_id': run == null ? null : 'run',
        },
        'template': {
          'id': 'template',
          'version': 1,
          'name': 'Chegada',
          'status': 'published',
          'items': [
            {
              'id': 'photo',
              'type': 'photo_upload',
              'label': 'Foto da chegada',
              'required': true,
              'order': 1,
            },
            {
              'id': 'signature',
              'type': 'signature',
              'label': 'Assinatura do vistoriador',
              'required': true,
              'order': 2,
              'metadata': {'signatureRole': 'inspector'},
            },
          ],
        },
      };
    } else if (o.path.endsWith('/sync/checklist-actions')) {
      data = {
        'accepted': [
          {'server_run_id': 'run'},
        ],
      };
    } else if (o.path.endsWith('/comparison')) {
      data = {
        'run': {'status': run ?? 'in_progress'},
        'answers': [
          if (run != null && photoAnswer != null)
            {
              'componentId': 'photo',
              'value': photoAnswer,
              'updatedAt': '2027-01-01T10:00:00.000Z',
            },
          if (run != null && signatureAnswer != null)
            {
              'componentId': 'signature',
              'value': signatureAnswer,
              'updatedAt': '2027-01-01T10:00:00.000Z',
            },
        ],
        'attachments': [
          if (run != null) ...[
            _attachment('foto-1', 'photo'),
            _attachment('foto-2', 'photo'),
            // A ciência do cliente usa o primeiro campo do modelo: não é foto.
            _attachment('ciencia-1', 'photo', {
              'purpose': 'acknowledgement_signature',
              'signerName': 'Cliente',
            }),
            _attachment('assinatura-1', 'signature', {
              'signatureStatus': 'signed',
              'signatureRole': 'inspector',
              'signerName': 'Marina Costa',
            }),
          ],
        ],
      };
    } else if (o.path.endsWith('/attachments')) {
      data = {'id': 'foto-nova', 'status': 'stored'};
    } else if (o.method == 'PATCH') {
      patch = Map<String, dynamic>.from(o.data as Map);
      data = {'answers': patch!['answers']};
    }
    handler.resolve(
      Response(requestOptions: o, statusCode: 200, data: {'data': data}),
    );
  }
}

Future<ProviderContainer> openYardHome(
  WidgetTester tester,
  YardServerFake server,
  Set<String> permissions, {
  List<Override> overrides = const [],
  Widget Function(Widget home)? app,
}) async {
  if (app == null) {
    await tester.binding.setSurfaceSize(const Size(800, 1600));
    addTearDown(() => tester.binding.setSurfaceSize(null));
  }
  final container = ProviderContainer(
    overrides: [
      ...overrides,
      yardOperationAccessProvider.overrideWithValue(
        const YardOperationAccess(enabled: true),
      ),
      evidencePickerProvider.overrideWithValue(YardPickerFake()),
      yardOperationBackendProvider.overrideWithValue(
        DioYardOperationBackend(
          server.dio,
          permissions: permissions,
          isOnline: () => true,
        ),
      ),
    ],
  );
  addTearDown(container.dispose);
  await tester.pumpWidget(
    UncontrolledProviderScope(
      container: container,
      child:
          app?.call(const YardOperationHomeScreen()) ??
          const MaterialApp(home: YardOperationHomeScreen()),
    ),
  );
  await tester.pumpAndSettle();
  return container;
}

Future<void> tapVisible(WidgetTester tester, Finder finder) async {
  await tester.ensureVisible(finder);
  await tester.pumpAndSettle();
  await tester.tap(finder);
  await tester.pumpAndSettle();
}

Object? sentAnswer(YardServerFake server, String component) =>
    (server.patch!['answers'] as List).singleWhere(
      (a) => a['componentId'] == component,
    )['value'];

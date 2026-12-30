// B-RAP-REPARO-REAPRESENTACAO (F3) — a camada de HTTP das fotos de reparo:
// GET /impound-presentations e o multipart existente de envio. Contrato real
// passa pelo dio de verdade (interceptor falso na porta HTTP).
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/features/repair_photos/data/repair_photos_api.dart';
import 'package:erp_techsolutions_mobile/features/repair_photos/domain/repair_photo_models.dart';
import 'package:flutter_test/flutter_test.dart';

class _Servidor extends Interceptor {
  _Servidor({required this.apresentacoes, required this.envio});

  final Object apresentacoes;
  final Object envio;
  final pedidos = <RequestOptions>[];

  @override
  Future<void> onRequest(
    RequestOptions options,
    RequestInterceptorHandler handler,
  ) async {
    pedidos.add(options);
    final resposta = options.path == RepairPhotosApiEndpoints.presentations
        ? apresentacoes
        : envio;
    switch (resposta) {
      case (final int codigo, final Object? corpo):
        final response = Response<Object?>(
          requestOptions: options,
          statusCode: codigo,
          data: corpo,
        );
        if (codigo < 300) {
          handler.resolve(response);
        } else {
          handler.reject(
            DioException(
              requestOptions: options,
              response: response,
              type: DioExceptionType.badResponse,
            ),
          );
        }
      case final ExceptionType tipo:
        handler.reject(
          DioException(requestOptions: options, type: _tipo(tipo)),
        );
    }
  }
}

enum ExceptionType { timeOut, rede }

DioExceptionType _tipo(ExceptionType tipo) => switch (tipo) {
  ExceptionType.timeOut => DioExceptionType.receiveTimeout,
  ExceptionType.rede => DioExceptionType.connectionError,
};

Map<String, Object?> _recusa(String motivo) => {
  'error': {'reason': motivo},
};

DioRepairPhotosApi _api(_Servidor servidor) => DioRepairPhotosApi(
  Dio(BaseOptions(baseUrl: 'http://servidor'))..interceptors.add(servidor),
);

RepairPhotoUploadRequest _pedido({String position = 'PHOTO_05'}) =>
    RepairPhotoUploadRequest(
      processId: 'proc-1',
      presentationId: 'ap-1',
      clientActionId: 'chave-1',
      position: position,
      fileName: 'reparo.jpg',
      mimeType: 'image/jpeg',
      bytes: Uint8List.fromList([1, 2, 3]),
    );

void main() {
  group('as 18 posições (G1)', () {
    test('lista literal independente, PHOTO_01 a PHOTO_18', () {
      expect(kRepairPhotoPositions, hasLength(18));
      expect(kRepairPhotoPositions.first, 'PHOTO_01');
      expect(kRepairPhotoPositions.last, 'PHOTO_18');
      for (var i = 1; i <= 18; i++) {
        final codigo = 'PHOTO_${i.toString().padLeft(2, '0')}';
        expect(kRepairPhotoPositions, contains(codigo));
      }
    });

    test('rótulo "Reparo N" para as 18 posições', () {
      expect(repairPositionLabel('PHOTO_01'), 'Reparo 1');
      expect(repairPositionLabel('PHOTO_18'), 'Reparo 18');
    });
  });

  group('fetchPresentations (GET /impound-presentations)', () {
    test('parseia itens válidos, veículo, estado e abertura', () async {
      final servidor = _Servidor(
        apresentacoes: (
          200,
          {
            'items': [
              {
                'id': 'ap-1',
                'processId': 'proc-1',
                'releaseId': 'rel-1',
                'dueAt': '2026-12-30T00:00:00.000Z',
                'version': 2,
                'presentedAt': null,
                'voidedAt': null,
                'state': 'OVERDUE',
                'overdue': true,
                'vehicle': {
                  'plate': 'ABC1D23',
                  'brand': 'Fiat',
                  'model': 'Uno',
                  'color': 'Azul',
                },
                'notification': {'id': 'n1', 'status': 'ISSUED'},
              },
              {
                'id': 'ap-2',
                'processId': 'proc-2',
                'state': 'PRESENTED',
                'overdue': false,
              },
              'não é item',
              42,
              null,
            ],
          },
        ),
        envio: (200, <String, Object?>{}),
      );
      final lista = await _api(servidor).fetchPresentations();
      expect(lista, hasLength(2));
      final primeira = lista.first;
      expect(primeira.id, 'ap-1');
      expect(primeira.processId, 'proc-1');
      expect(primeira.state, 'OVERDUE');
      expect(primeira.overdue, isTrue);
      expect(primeira.vehicle?.plate, 'ABC1D23');
      expect(primeira.vehicle?.brand, 'Fiat');
      expect(primeira.notificationStatus, 'ISSUED');
      expect(primeira.isOpenForRepair, isTrue);
      expect(lista.last.state, 'PRESENTED');
      expect(lista.last.isOpenForRepair, isFalse);
    });

    test(
      '403 vira sem acesso (ApiForbidden); sem rede vira ApiNetwork',
      () async {
        final proibido = _Servidor(
          apresentacoes: (403, _recusa('forbidden')),
          envio: (200, <String, Object?>{}),
        );
        await expectLater(
          _api(proibido).fetchPresentations(),
          throwsA(isA<ApiForbiddenError>()),
        );

        final semRede = _Servidor(
          apresentacoes: ExceptionType.rede,
          envio: (200, <String, Object?>{}),
        );
        await expectLater(
          _api(semRede).fetchPresentations(),
          throwsA(isA<ApiNetworkError>()),
        );
      },
    );
  });

  group('upload (multipart existente)', () {
    test('envia os cinco campos e lê a situação', () async {
      final servidor = _Servidor(
        apresentacoes: (200, <String, Object?>{}),
        envio: (
          201,
          {
            'data': {
              'id': 'foto-1',
              'status': 'stored',
              'position': 'PHOTO_05',
            },
          },
        ),
      );
      final resposta = await _api(servidor).upload(_pedido());
      expect(resposta.id, 'foto-1');
      expect(resposta.status, 'stored');

      final pedido = servidor.pedidos.single;
      expect(
        pedido.path,
        endsWith('/impound-processes/proc-1/inspection/photos'),
      );
      final fields = Map.fromEntries((pedido.data as FormData).fields);
      expect(fields['stage'], kRepairPhotoStage);
      expect(fields['position'], 'PHOTO_05');
      expect(fields['presentation_id'], 'ap-1');
      expect(fields['client_action_id'], 'chave-1');
      final arquivo = (pedido.data as FormData).files.single;
      expect(arquivo.key, 'file');
      expect(arquivo.value.filename, 'reparo.jpg');
      expect(arquivo.value.contentType.toString(), 'image/jpeg');
    });

    test('posição ecoada desconhecida falha fechada (G1)', () async {
      final servidor = _Servidor(
        apresentacoes: (200, <String, Object?>{}),
        envio: (
          201,
          {
            'data': {
              'id': 'foto-1',
              'status': 'stored',
              'position': 'PHOTO_99',
            },
          },
        ),
      );
      await expectLater(
        _api(servidor).upload(_pedido()),
        throwsA(isA<FormatException>()),
      );
    });

    test('sem situação falha fechada', () async {
      final servidor = _Servidor(
        apresentacoes: (200, <String, Object?>{}),
        envio: (
          201,
          {
            'data': {'id': 'foto-1'},
          },
        ),
      );
      await expectLater(
        _api(servidor).upload(_pedido()),
        throwsA(isA<FormatException>()),
      );
    });
  });
}

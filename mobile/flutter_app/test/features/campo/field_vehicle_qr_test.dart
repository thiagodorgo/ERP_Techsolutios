import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/features/campo/data/field_vehicle_qr_repository.dart';
import 'package:erp_techsolutions_mobile/features/campo/domain/field_vehicle_qr.dart';
import 'package:flutter_test/flutter_test.dart';

const _resolved = {
  'data': {
    'attendedVehicle': {
      'plateMasked': 'ABC1D**',
      'model': 'Sedã',
      'color': null,
      'plate': 'ABC1D23',
    },
    'workOrderId': 'omitir',
  },
};

ResponseBody _json(int status, Object body) => ResponseBody.fromString(
  jsonEncode(body),
  status,
  headers: {
    Headers.contentTypeHeader: [Headers.jsonContentType],
  },
);

class _FakeTransport implements HttpClientAdapter {
  _FakeTransport(this.respond);

  final FutureOr<ResponseBody> Function(RequestOptions) respond;
  final requests = <RequestOptions>[];
  final cancellations = <Future<void>?>[];

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    requests.add(options);
    cancellations.add(cancelFuture);
    return respond(options);
  }

  @override
  void close({bool force = false}) {}
}

void main() {
  late Dio client;

  setUp(() {
    client = Dio(BaseOptions(baseUrl: 'https://erp.example'));
    addTearDown(() => client.close(force: true));
  });

  FieldVehicleQrRepository repository(_FakeTransport transport) {
    client.httpClientAdapter = transport;
    return FieldVehicleQrRepository(client);
  }

  test('envia só o texto decodificado e lê a projeção minimizada', () async {
    const decoded = 'https://etiqueta.example/qr?code=a%2Bb';
    final transport = _FakeTransport((_) => _json(200, _resolved));

    final result = await repository(transport).resolve(decoded);
    final request = transport.requests.single;
    expect(request.method, 'POST');
    expect(
      request.uri.toString(),
      'https://erp.example/api/v1/work-orders/field-vehicle/resolve-qr',
    );
    expect(request.followRedirects, isFalse);
    expect(request.data, {'code': decoded});
    final vehicle = (result as FieldVehicleFound).vehicle!;
    expect(vehicle.plateMasked, 'ABC1D**');
    expect(vehicle.model, 'Sedã');
    expect(vehicle.color, isNull);
  });

  test('interpreta projeção nula como sucesso sem dados', () async {
    final result = await repository(
      _FakeTransport(
        (_) => _json(200, {
          'data': {'attendedVehicle': null},
        }),
      ),
    ).resolve('qr');

    expect(result, isA<FieldVehicleFound>());
    expect((result as FieldVehicleFound).vehicle, isNull);
  });

  test('resposta 200 fora do contrato é recuperável', () async {
    final result = await repository(
      _FakeTransport((_) => _json(200, {'data': {}})),
    ).resolve('qr');

    expect(
      result,
      isA<FieldVehicleRetryable>().having(
        (failure) => failure.reason,
        'motivo',
        FieldVehicleRetryReason.unavailable,
      ),
    );
  });

  test('404 produz recusa uniforme sem carregar o corpo de erro', () async {
    final transport = _FakeTransport(
      (_) => _json(404, {
        'error': {
          'code': 'FIELD_VEHICLE_NOT_FOUND',
          'message': 'Este veículo não está em nenhuma OS sua.',
        },
      }),
    );

    expect(
      await repository(transport).resolve('qr'),
      isA<FieldVehicleNotFound>(),
    );
  });

  test('falha de rede é recuperável e permite nova tentativa', () async {
    var offline = true;
    final transport = _FakeTransport((request) {
      if (offline) {
        throw DioException.connectionError(requestOptions: request, reason: '');
      }
      return _json(200, _resolved);
    });
    final controller = FieldVehicleQrController(
      repository(transport),
      sessionIsCurrent: () => true,
    );
    addTearDown(controller.dispose);

    await controller.onDecodedCode('qr');
    expect(
      controller.result,
      isA<FieldVehicleRetryable>().having(
        (failure) => failure.reason,
        'motivo',
        FieldVehicleRetryReason.offline,
      ),
    );

    offline = false;
    await controller.onDecodedCode('qr');
    expect(controller.result, isA<FieldVehicleFound>());
    expect(transport.requests, hasLength(2));
  });

  test('401 encerra a consulta em estado de sessão indisponível', () async {
    final result = await repository(
      _FakeTransport((_) => _json(401, {})),
    ).resolve('qr');

    expect(result, isA<FieldVehicleSessionUnavailable>());
  });

  test('novo scan limpa a projeção e suprime callbacks simultâneos', () async {
    final entered = Completer<void>();
    final response = Completer<ResponseBody>();
    final transport = _FakeTransport((request) {
      if ((request.data as Map)['code'] == 'primeiro') {
        return _json(200, _resolved);
      }
      entered.complete();
      return response.future;
    });
    final controller = FieldVehicleQrController(
      repository(transport),
      sessionIsCurrent: () => true,
    );
    addTearDown(controller.dispose);

    await controller.onDecodedCode('primeiro');
    expect(controller.result, isA<FieldVehicleFound>());
    final pending = controller.onDecodedCode('segundo');
    expect(controller.isLoading, isTrue);
    expect(controller.result, isNull);
    await entered.future;
    await controller.onDecodedCode('segundo');
    expect(transport.requests, hasLength(2));

    response.complete(_json(200, _resolved));
    await pending;
    expect(controller.isLoading, isFalse);
    expect(controller.result, isA<FieldVehicleFound>());
  });

  test('cancelamento descarta resposta tardia sem limpar novo scan', () async {
    final entered = Completer<void>();
    final response = Completer<ResponseBody>();
    final transport = _FakeTransport((request) {
      if ((request.data as Map)['code'] == 'novo') {
        return _json(200, _resolved);
      }
      entered.complete();
      return response.future;
    });
    final controller = FieldVehicleQrController(
      repository(transport),
      sessionIsCurrent: () => true,
    );
    addTearDown(controller.dispose);

    final pending = controller.onDecodedCode('antigo');
    await entered.future;
    controller.clear();
    final cancellation = transport.cancellations.single;
    expect(cancellation, isNotNull);
    await cancellation;
    expect(controller.isLoading, isFalse);
    expect(controller.result, isNull);

    await controller.onDecodedCode('novo');
    final newResult = controller.result;
    expect(newResult, isA<FieldVehicleFound>());

    response.complete(_json(404, {}));
    await pending;
    expect(controller.result, same(newResult));
  });

  test(
    'troca de sessão retira a projeção e descarta resposta em voo',
    () async {
      var currentEpoch = 1;
      final entered = Completer<void>();
      final response = Completer<ResponseBody>();
      final transport = _FakeTransport((request) {
        if ((request.data as Map)['code'] == 'primeiro') {
          return _json(200, _resolved);
        }
        entered.complete();
        return response.future;
      });
      final controller = FieldVehicleQrController(
        repository(transport),
        sessionIsCurrent: () => currentEpoch == 1,
      );
      addTearDown(controller.dispose);

      await controller.onDecodedCode('primeiro');
      expect(controller.result, isA<FieldVehicleFound>());
      final pending = controller.onDecodedCode('segundo');
      await entered.future;

      currentEpoch = 2;
      expect(controller.isLoading, isFalse);
      expect(controller.result, isNull);
      response.complete(_json(200, _resolved));
      await pending;
      expect(controller.result, isNull);

      await controller.onDecodedCode('sessão antiga');
      expect(transport.requests, hasLength(2));
    },
  );

  test('logout limpa uma projeção já exibida', () async {
    var signedIn = true;
    final transport = _FakeTransport((_) => _json(200, _resolved));
    final controller = FieldVehicleQrController(
      repository(transport),
      sessionIsCurrent: () => signedIn,
    );
    addTearDown(controller.dispose);

    await controller.onDecodedCode('qr');
    expect(controller.result, isA<FieldVehicleFound>());

    signedIn = false;
    expect(controller.result, isNull);
    await controller.onDecodedCode('sessão encerrada');
    expect(transport.requests, hasLength(1));
  });
}

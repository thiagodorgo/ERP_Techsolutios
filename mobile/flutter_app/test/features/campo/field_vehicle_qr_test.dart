import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/features/campo/data/field_vehicle_qr_repository.dart';
import 'package:erp_techsolutions_mobile/features/campo/domain/field_vehicle_qr.dart';
import 'package:flutter_test/flutter_test.dart';

const _prefixoQr = 'v1.MTIzNDU2NzgtMTIzNC00MTIzLTgxMjMtMTIzNDU2Nzg5MDEy.';
const _qrA = '${_prefixoQr}AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const _qrB = '${_prefixoQr}BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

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

// A prova entre as três aplicações usa as dependências Node do backend e
// frontend. Use --dart-define=CA_QR_13_INTEGRATION=true e
// --dart-define=ERP_WEB_ORIGIN=https://app.example.
Future<Map<String, dynamic>> _qrBridge() async {
  final result = await Process.run(
    'node',
    ['--import', 'tsx', 'test/features/campo/field_vehicle_qr_bridge.mjs'],
    environment: {'TSX_TSCONFIG_PATH': '../../frontend/tsconfig.json'},
    stdoutEncoding: utf8,
    stderrEncoding: utf8,
  );
  expect(result.exitCode, 0, reason: result.stderr.toString());
  return jsonDecode(result.stdout as String) as Map<String, dynamic>;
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

  if (const bool.fromEnvironment('CA_QR_13_INTEGRATION')) {
    test('CA-QR-13: folha impressa real abre a OS atribuída', () async {
      client.options.baseUrl = 'https://api.example';
      final printed = await _qrBridge();
      final label = Uri.parse(printed['label'] as String);
      expect(label.origin, 'https://app.example');
      final statuses = <int>[];
      final code = label.pathSegments.last;
      final invalid = printed['invalid'] as String;
      var operator = 'assigned';
      final transport = _FakeTransport((request) {
        final scanned = (request.data as Map)['code'] as String;
        expect(scanned, anyOf(code, invalid));
        final outcome =
            printed[scanned == invalid ? 'tampered' : operator]
                as Map<String, Object?>;
        final status = outcome['status'] as int;
        statuses.add(status);
        if (status == 404) {
          expect(outcome['body'], {
            'error': {
              'code': 'FIELD_VEHICLE_NOT_FOUND',
              'message': 'Este veículo não está em nenhuma OS sua.',
            },
          });
        }
        return _json(status, outcome['body'] as Object);
      });

      final reader = repository(transport);
      final result = await reader.resolve(label.toString());

      expect(statuses, [200]);
      expect(result, isA<FieldVehicleFound>());
      final vehicle = (result as FieldVehicleFound).vehicle!;
      expect(vehicle.plateMasked, 'ABC1D**');
      expect(vehicle.model, 'Sedã');
      expect(vehicle.color, 'Azul');

      for (final host in ['api.example', 'fora.example']) {
        final otherLabel = label.replace(host: host).toString();
        expect(await reader.resolve(otherLabel), isA<FieldVehicleNotFound>());
      }
      expect(transport.requests.single.uri.origin, 'https://api.example');
      operator = 'other';
      expect(
        await reader.resolve(label.toString()),
        isA<FieldVehicleNotFound>(),
      );
      operator = 'assigned';
      expect(await reader.resolve(invalid), isA<FieldVehicleNotFound>());
      expect(statuses, [200, 404, 404]);
      expect(transport.requests.map((r) => r.data), [
        {'code': code},
        {'code': code},
        {'code': invalid},
      ]);
    });
  }

  test('CA-QR-13: etiqueta web resolve o veículo da OS atribuída', () async {
    final fixture =
        jsonDecode(
              File(
                'test/fixtures/field_vehicle_qr_label.json',
              ).readAsStringSync(),
            )
            as Map<String, dynamic>;
    final code = fixture['code'] as String;
    final transport = _FakeTransport(
      (request) => (request.data as Map)['code'] == code
          ? _json(200, fixture['response'] as Object)
          : _json(404, {}),
    );

    for (final decoded in [fixture['label'] as String, code]) {
      final result = await repository(transport).resolve(decoded);

      expect(result, isA<FieldVehicleFound>());
      final vehicle = (result as FieldVehicleFound).vehicle!;
      expect(vehicle.plateMasked, 'ABC1D**');
      expect(vehicle.model, 'Sedã');
      expect(vehicle.color, 'Azul');
    }
    expect(transport.requests.map((request) => request.data), [
      {'code': code},
      {'code': code},
    ]);
  });

  test('recusa origem ou formato alheio sem fazer pedido', () async {
    final transport = _FakeTransport((_) => _json(200, _resolved));
    final client = repository(transport);
    for (final decoded in [
      '',
      'qr',
      'https://fora.example/patios/processos/qr/$_qrA',
      'https://erp.example:8443/patios/processos/qr/$_qrA',
      'http://erp.example/patios/processos/qr/$_qrA',
      'https://erp.example@fora.example/patios/processos/qr/$_qrA',
      'https://user@erp.example/patios/processos/qr/$_qrA',
      '//erp.example/patios/processos/qr/$_qrA',
      '/patios/processos/qr/$_qrA',
      'https://erp.example/outro/patios/processos/qr/$_qrA',
      'https://erp.example/outro/../patios/processos/qr/$_qrA',
      'https://erp.example/patios/processos/qr/$_qrA/',
      'https://erp.example/patios/processos/qr/$_qrA?',
      'https://erp.example/patios/processos/qr/$_qrA#',
      'https://erp.example/patios/processos/qr/inválido',
    ]) {
      expect(
        await client.resolve(decoded),
        isA<FieldVehicleNotFound>(),
        reason: decoded,
      );
    }
    expect(transport.requests, isEmpty);
  });

  test('aceita a origem web configurada e envia somente à API', () async {
    final transport = _FakeTransport((_) => _json(200, _resolved));
    client.options.baseUrl = 'https://api.example';
    client.httpClientAdapter = transport;
    final repository = FieldVehicleQrRepository(
      client,
      webOrigin: 'https://console.example',
    );

    expect(
      await repository.resolve(
        'https://console.example/patios/processos/qr/$_qrA',
      ),
      isA<FieldVehicleFound>(),
    );
    expect(
      await repository.resolve('https://api.example/patios/processos/qr/$_qrA'),
      isA<FieldVehicleNotFound>(),
    );
    expect(transport.requests.single.uri.origin, 'https://api.example');
    expect(transport.requests.single.data, {'code': _qrA});
  });

  test('envia só o texto decodificado e lê a projeção minimizada', () async {
    const decoded = _qrA;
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
    ).resolve(_qrA);

    expect(result, isA<FieldVehicleFound>());
    expect((result as FieldVehicleFound).vehicle, isNull);
  });

  test('resposta 200 fora do contrato é recuperável', () async {
    final result = await repository(
      _FakeTransport((_) => _json(200, {'data': {}})),
    ).resolve(_qrA);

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
      await repository(transport).resolve(_qrA),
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

    await controller.onDecodedCode(_qrA);
    expect(
      controller.result,
      isA<FieldVehicleRetryable>().having(
        (failure) => failure.reason,
        'motivo',
        FieldVehicleRetryReason.offline,
      ),
    );

    offline = false;
    await controller.onDecodedCode(_qrA);
    expect(controller.result, isA<FieldVehicleFound>());
    expect(transport.requests, hasLength(2));
  });

  test('401 encerra a consulta em estado de sessão indisponível', () async {
    final result = await repository(
      _FakeTransport((_) => _json(401, {})),
    ).resolve(_qrA);

    expect(result, isA<FieldVehicleSessionUnavailable>());
  });

  test('novo scan limpa a projeção e suprime callbacks simultâneos', () async {
    final entered = Completer<void>();
    final response = Completer<ResponseBody>();
    final transport = _FakeTransport((request) {
      if ((request.data as Map)['code'] == _qrA) {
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

    await controller.onDecodedCode(_qrA);
    expect(controller.result, isA<FieldVehicleFound>());
    final pending = controller.onDecodedCode(_qrB);
    expect(controller.isLoading, isTrue);
    expect(controller.result, isNull);
    await entered.future;
    await controller.onDecodedCode(_qrB);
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
      if ((request.data as Map)['code'] == _qrB) {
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

    final pending = controller.onDecodedCode(_qrA);
    await entered.future;
    controller.clear();
    final cancellation = transport.cancellations.single;
    expect(cancellation, isNotNull);
    await cancellation;
    expect(controller.isLoading, isFalse);
    expect(controller.result, isNull);

    await controller.onDecodedCode(_qrB);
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
        if ((request.data as Map)['code'] == _qrA) {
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

      await controller.onDecodedCode(_qrA);
      expect(controller.result, isA<FieldVehicleFound>());
      final pending = controller.onDecodedCode(_qrB);
      await entered.future;

      currentEpoch = 2;
      expect(controller.isLoading, isFalse);
      expect(controller.result, isNull);
      response.complete(_json(200, _resolved));
      await pending;
      expect(controller.result, isNull);

      await controller.onDecodedCode(_qrA);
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

    await controller.onDecodedCode(_qrA);
    expect(controller.result, isA<FieldVehicleFound>());

    signedIn = false;
    expect(controller.result, isNull);
    await controller.onDecodedCode(_qrA);
    expect(transport.requests, hasLength(1));
  });
}

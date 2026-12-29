import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/qr_label_repository.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  late Dio client;
  late YardQrLabelRepository repository;

  setUp(() {
    client = Dio(BaseOptions(baseUrl: 'https://erp.example'));
    repository = YardQrLabelRepository(client);
    addTearDown(() => client.close(force: true));
  });

  void respond(Object? body, {int status = 200}) {
    client.interceptors.add(
      InterceptorsWrapper(
        onRequest: (request, handler) {
          final response = Response<Object?>(
            requestOptions: request,
            statusCode: status,
            data: body,
          );
          if (request.validateStatus(status)) {
            handler.resolve(response);
          } else {
            handler.reject(
              DioException.badResponse(
                statusCode: status,
                requestOptions: request,
                response: response,
              ),
            );
          }
        },
      ),
    );
  }

  test(
    'T-10 cliente: emite pela porta GET do processo e mantém o código e rótulo',
    () async {
      final requests = <RequestOptions>[];
      client.interceptors.add(
        InterceptorsWrapper(
          onRequest: (request, handler) {
            requests.add(request);
            handler.next(request);
          },
        ),
      );
      respond({
        'data': {'code': 'd'},
      });

      final first = await repository.issue('processo/1');
      final second = await repository.issue('processo/1');

      expect(requests, hasLength(2));
      for (final request in requests) {
        expect(request.method, 'GET');
        expect(request.path, '/api/v1/impound-processes/processo%2F1/qr-label');
        expect(request.data, isNull);
        expect(request.queryParameters, isEmpty);
        expect(request.followRedirects, isFalse);
      }
      expect(first.code, 'd');
      expect(first.displayPlate(' abc1d23 '), 'ABC1D23');
      expect(first.displayPlate(null), 'S/PL 00');
      expect(second.displayPlate('   '), first.displayPlate(null));
    },
  );

  test('T-10 cliente: usa o codigo completo no sufixo', () async {
    respond({
      'data': {'code': 'opaque.code-signature'},
    });
    final label = await repository.issue('processo');
    expect(label.displayPlate(null), 'S/PL 41');
  });

  for (final code in <Object?>[null, '', '  ', 3]) {
    test(
      'T-10 cliente: recusa código inválido: ${code.runtimeType} "$code"',
      () async {
        respond({
          'data': {'code': code},
        });
        await expectLater(repository.issue('processo'), throwsFormatException);
      },
    );
  }

  test(
    'T-10 cliente: propaga recusa da sessão sem produzir etiqueta',
    () async {
      respond({
        'data': {'code': 'não usar'},
      }, status: 403);
      await expectLater(
        repository.issue('processo'),
        throwsA(isA<ApiForbiddenError>()),
      );
    },
  );

  test('T-10 cliente: 404 não fornece etiqueta nem publica o corpo', () async {
    respond({
      'data': {'code': 'não usar'},
    }, status: 404);
    await expectLater(
      repository.issue('processo'),
      throwsA(
        isA<ApiServerError>().having(
          (error) => error.statusCode,
          'status',
          404,
        ),
      ),
    );
  });

  test('T-10 cliente: falha offline sem produzir etiqueta', () async {
    client.interceptors.add(
      InterceptorsWrapper(
        onRequest: (request, handler) => handler.reject(
          DioException.connectionError(
            requestOptions: request,
            reason: 'offline',
          ),
        ),
      ),
    );
    await expectLater(
      repository.issue('processo'),
      throwsA(isA<ApiNetworkError>()),
    );
  });
}

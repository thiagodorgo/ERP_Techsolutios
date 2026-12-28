import 'package:flutter_test/flutter_test.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_bridge.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/features/authority_web/authority_web_online_submission.dart';

void main() {
  test('sem rede reconhecida não chama o remetente', () async {
    for (final status in [
      NetworkStatus.offline,
      NetworkStatus.unknown,
      NetworkStatus.checking,
    ]) {
      final source = ManualConnectivitySource(status);
      var calls = 0;
      final operation = AuthorityWebOnlineSubmission<String, String>(source, (
        request,
      ) async {
        calls++;
        return request;
      });
      final result = await operation.submit('remoção');
      expect(calls, 0);
      expect(result, isA<SubmissionUnavailable<String>>());
      source.dispose();
    }
  });

  test('recuperação não reenvia; envio explícito chama uma vez', () async {
    final source = ManualConnectivitySource(NetworkStatus.offline);
    final sent = <String>[];
    final operation = AuthorityWebOnlineSubmission<String, String>(source, (
      request,
    ) async {
      sent.add(request);
      return 'ok';
    });
    expect(
      await operation.submit('primeiro'),
      isA<SubmissionUnavailable<String>>(),
    );
    source.emit(NetworkStatus.online);
    await Future<void>.delayed(Duration.zero);
    expect(sent, isEmpty);
    final result = await operation.submit('segundo');
    expect(result, isA<SubmissionSent<String>>());
    expect((result as SubmissionSent<String>).value, 'ok');
    expect(sent, ['segundo']);
    source.dispose();
  });

  test('falha real do remetente chega ao consumidor', () async {
    final source = ManualConnectivitySource(NetworkStatus.online);
    var calls = 0;
    final failure = StateError('rede caiu');
    final operation = AuthorityWebOnlineSubmission<String, String>(source, (
      request,
    ) async {
      calls++;
      throw failure;
    });
    await expectLater(operation.submit('remoção'), throwsA(same(failure)));
    expect(calls, 1);
    source.dispose();
  });
}

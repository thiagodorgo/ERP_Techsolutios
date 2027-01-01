import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:erp_techsolutions_mobile/features/navigation/data/nav_screen_awake.dart';

// Decodifica a mensagem pública do Pigeon sem importar dependência transitiva.
class _WakeCodec extends StandardMessageCodec {
  const _WakeCodec();
  @override
  Object? readValueOfType(int type, ReadBuffer buffer) =>
      type == 129 ? readValue(buffer) : super.readValueOfType(type, buffer);
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('adaptador liga e desliga a flag nativa, sem permissão nova', () async {
    const channel = BasicMessageChannel<Object?>(
      'dev.flutter.pigeon.wakelock_plus_platform_interface.WakelockPlusApi.toggle',
      _WakeCodec(),
    );
    final requests = <Object?>[];
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockDecodedMessageHandler(channel, (message) async {
      requests.add(message);
      return <Object?>[null];
    }, timeout: const Timeout(Duration(seconds: 30)));
    addTearDown(() => messenger.setMockDecodedMessageHandler(channel, null));
    const screen = WakelockNavScreenAwake();
    await screen.enable();
    await screen.disable();
    expect(requests, [
      [
        [true],
      ],
      [
        [false],
      ],
    ]);
  }, timeout: const Timeout(Duration(seconds: 30)));
}

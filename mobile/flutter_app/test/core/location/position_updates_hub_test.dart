import 'dart:async';

import 'package:erp_techsolutions_mobile/core/location/position_updates_hub.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart' as geo;

geo.AndroidSettings _every(int seconds) =>
    geo.AndroidSettings(intervalDuration: Duration(seconds: seconds));

geo.Position _at(double latitude) => geo.Position(
  latitude: latitude,
  longitude: 0,
  timestamp: DateTime.utc(2027),
  accuracy: 1,
  altitude: 0,
  altitudeAccuracy: 0,
  heading: 0,
  headingAccuracy: 0,
  speed: 0,
  speedAccuracy: 0,
);

void main() {
  late List<int> opened;
  late List<StreamController<geo.Position>> sources;
  late bool foreground;
  late PositionUpdatesHub hub;

  setUp(() {
    opened = [];
    sources = [];
    foreground = true;
    hub = PositionUpdatesHub(
      inForeground: () => foreground,
      open: (settings) {
        opened.add(
          (settings as geo.AndroidSettings).intervalDuration!.inSeconds,
        );
        final source = StreamController<geo.Position>();
        sources.add(source);
        return source.stream;
      },
    );
  });

  test('K01-GPS-1 navegação acelera o fluxo e a captura continua', () async {
    final capture = <double>[];
    final navigation = <double>[];
    final a = hub.watch(_every(60)).listen((p) => capture.add(p.latitude));
    final b = hub.watch(_every(1)).listen((p) => navigation.add(p.latitude));
    expect(opened, [60, 1]);
    expect(sources.first.hasListener, isFalse);
    sources.last.add(_at(1));
    await pumpEventQueue();
    expect(capture, [1]);
    expect(navigation, [1]);

    await b.cancel();
    expect(opened, [60, 1, 60]);
    sources.last.add(_at(2));
    await pumpEventQueue();
    expect(capture, [1, 2]);
    expect(navigation, [1]);
    await a.cancel();
    expect(sources.every((s) => !s.hasListener), isTrue);
  });

  test('K01-GPS-2 minimizado não reabre o serviço para desacelerar', () async {
    final a = hub.watch(_every(60)).listen((_) {});
    final b = hub.watch(_every(1)).listen((_) {});
    foreground = false;
    await b.cancel();
    expect(opened, [60, 1]);
    expect(sources.last.hasListener, isTrue);
    await a.cancel();
    expect(sources.last.hasListener, isFalse);
  });

  test('K01-GPS-3 falha e fim chegam a todos; novo pedido reabre', () async {
    final errors = <Object>[];
    var done = 0;
    for (final seconds in const [60, 1]) {
      hub
          .watch(_every(seconds))
          .listen((_) {}, onError: errors.add, onDone: () => done++);
    }
    sources.last.addError('sinal');
    await sources.last.close();
    await pumpEventQueue();
    expect(errors, ['sinal', 'sinal']);
    expect(done, 2);
    final again = hub.watch(_every(60)).listen((_) {});
    expect(opened, [60, 1, 60]);
    await again.cancel();
  });
}

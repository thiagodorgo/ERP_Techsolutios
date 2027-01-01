import 'package:wakelock_plus/wakelock_plus.dart';

abstract class NavScreenAwake {
  Future<void> enable();
  Future<void> disable();
}

class WakelockNavScreenAwake implements NavScreenAwake {
  const WakelockNavScreenAwake();

  @override
  Future<void> enable() => WakelockPlus.enable();

  @override
  Future<void> disable() => WakelockPlus.disable();
}

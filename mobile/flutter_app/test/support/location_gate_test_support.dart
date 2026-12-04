import 'package:erp_techsolutions_mobile/core/location/location_gate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;

List<Override> get locationGateOpenOverrides => <Override>[
  locationGateProvider.overrideWith(_OpenLocationGateNotifier.new),
];

class _OpenLocationGateNotifier extends LocationGateNotifier {
  @override
  LocationGateState build() =>
      const LocationGateState(status: LocationGateStatus.aberto, applies: true);

  @override
  Future<void> recheck() async {}
}

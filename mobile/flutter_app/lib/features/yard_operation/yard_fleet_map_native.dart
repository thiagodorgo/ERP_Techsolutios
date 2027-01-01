import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/widgets.dart';
import 'package:maplibre_gl/maplibre_gl.dart';

import '../authority/ui/authority_map_style.dart';
import 'yard_fleet.dart';
import 'yard_fleet_map.dart';

const YardFleetMapBuilder yardFleetMapBuilder = _build;

Widget _build(YardFleetMapSpec spec) => buildYardFleetMap(spec);

Widget buildYardFleetMap(
  YardFleetMapSpec spec, {
  Widget Function(MapLibreMap)? platformView,
}) => _NativeFleetMap(
  key: ValueKey(spec.theme),
  spec: spec,
  platformView: platformView,
);

/// Quanto esperar pelo desenho antes de dizer que o mapa não carregou.
const Duration _loadLimit = Duration(seconds: 10);

class _NativeFleetMap extends StatefulWidget {
  const _NativeFleetMap({required this.spec, this.platformView, super.key});

  final YardFleetMapSpec spec;
  final Widget Function(MapLibreMap)? platformView;

  @override
  State<_NativeFleetMap> createState() => _NativeFleetMapState();
}

class _NativeFleetMapState extends State<_NativeFleetMap>
    with AutomaticKeepAliveClientMixin {
  MapLibreMapController? _map;
  bool _styleLoaded = false;
  bool _failed = false;
  Timer? _timeout;
  Future<void> _drawing = Future.value();

  // Rolar a lista não recarrega o mapa.
  @override
  bool get wantKeepAlive => true;

  @override
  void initState() {
    super.initState();
    _timeout = Timer(_loadLimit, _fail);
  }

  void _fail() {
    if (!mounted || _failed) return;
    _failed = true;
    _timeout?.cancel();
    widget.spec.onFailed();
  }

  @override
  void dispose() {
    _timeout?.cancel();
    _map?.onCircleTapped.remove(_tapped);
    super.dispose();
  }

  @override
  void didUpdateWidget(_NativeFleetMap old) {
    super.didUpdateWidget(old);
    final before = old.spec.vehicles;
    final now = widget.spec.vehicles;
    if (!_styleLoaded || _failed || listEquals(before, now)) return;
    _queueDraw();
    // Atualizar as posições não tira a pessoa de onde ela está olhando.
    if (!setEquals(
      {for (final v in before) v.id},
      {for (final v in now) v.id},
    )) {
      unawaited(_fit());
    }
  }

  static LatLng _point(YardFleetVehicle vehicle) =>
      LatLng(vehicle.position!.latitude, vehicle.position!.longitude);

  Future<void> _fit() async {
    final points = widget.spec.vehicles.map(_point).toList();
    if (points.isEmpty) return;
    final south = points.map((p) => p.latitude).reduce(math.min);
    final north = points.map((p) => p.latitude).reduce(math.max);
    final west = points.map((p) => p.longitude).reduce(math.min);
    final east = points.map((p) => p.longitude).reduce(math.max);
    try {
      await _map?.moveCamera(
        north - south < 0.005 && east - west < 0.005
            ? CameraUpdate.newLatLngZoom(points.first, 14)
            : CameraUpdate.newLatLngBounds(
                LatLngBounds(
                  southwest: LatLng(south, west),
                  northeast: LatLng(north, east),
                ),
                left: 40,
                top: 40,
                right: 40,
                bottom: 40,
              ),
      );
    } catch (_) {
      _fail();
    }
  }

  void _queueDraw() {
    _drawing = _drawing.then((_) => _draw());
  }

  static String _hex(Color color) =>
      '#${(color.toARGB32() & 0xFFFFFF).toRadixString(16).padLeft(6, '0')}';

  Future<void> _draw() async {
    final map = _map;
    if (map == null || !mounted || _failed) return;
    final spec = widget.spec;
    final style = authorityMapTokens(spec.theme);
    try {
      await map.clearCircles();
      await map.clearSymbols();
      if (!mounted || spec.vehicles.isEmpty) return;
      await map.addCircles(
        [
          for (final vehicle in spec.vehicles)
            CircleOptions(
              geometry: _point(vehicle),
              circleRadius: 9,
              circleColor: _hex(spec.colorOf(vehicle)),
              circleStrokeColor: '#ffffff',
              circleStrokeWidth: 3,
            ),
        ],
        [
          for (final vehicle in spec.vehicles) {'id': vehicle.id},
        ],
      );
      if (!mounted) return;
      await map.addSymbols([
        for (final vehicle in spec.vehicles)
          SymbolOptions(
            geometry: _point(vehicle),
            textField: vehicle.plate,
            fontNames: const ['Noto Sans Bold'],
            textSize: 12,
            textOffset: const Offset(0, 1.6),
            textColor: style.label,
            textHaloColor: style.labelHalo,
            textHaloWidth: 1.5,
          ),
      ]);
    } catch (_) {
      _fail();
    }
  }

  void _tapped(Circle circle) {
    final id = circle.data?['id'];
    for (final vehicle in widget.spec.vehicles) {
      if (vehicle.id == id) return widget.spec.onSelect(vehicle);
    }
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final map = MapLibreMap(
      styleString: authorityMapStyle(widget.spec.theme),
      initialCameraPosition: CameraPosition(
        target: _point(widget.spec.vehicles.first),
        zoom: 12,
      ),
      compassEnabled: false,
      rotateGesturesEnabled: false,
      tiltGesturesEnabled: false,
      // Dentro da lista, arrastar sobre o mapa move o mapa.
      gestureRecognizers: {
        Factory<OneSequenceGestureRecognizer>(EagerGestureRecognizer.new),
      },
      // A atribuição aparece sempre, em texto, embaixo do mapa.
      attributionButtonPosition: null,
      onMapCreated: (map) {
        _map = map;
        map.onCircleTapped.add(_tapped);
      },
      onStyleLoadedCallback: () {
        _styleLoaded = true;
        unawaited(_fit());
        _queueDraw();
      },
      // O estilo sozinho ainda não confirma que o mapa foi desenhado.
      onMapIdle: () {
        if (_styleLoaded) _timeout?.cancel();
      },
    );
    return widget.platformView?.call(map) ?? map;
  }
}

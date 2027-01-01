import 'dart:async';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:maplibre_gl/maplibre_gl.dart';

import '../../../shared/theme/ps_cores.dart';
import 'nav_map.dart';

/// O mapa é sempre claro: trajeto e seta usam os tokens do tema claro.
final _corDoTrajeto = PsCores.claro.informacao;
final _corDoTrajetoHex =
    '#${(_corDoTrajeto.toARGB32() & 0xffffff).toRadixString(16).padLeft(6, '0')}';

Widget buildNavMap(
  NavMapSpec spec, {
  Widget Function(MapLibreMap)? platformView,
  Future<void> Function(int)? cacheLimit,
}) => _NavMap(spec: spec, platformView: platformView, cacheLimit: cacheLimit);

/// Rumo geográfico: a seta gira junto do mapa, inclusive ao recentralizar.
/// Camada só de ícone: não depende da fonte tipográfica do fornecedor.
SymbolLayerProperties navPositionLayerProperties() => SymbolLayerProperties(
  iconImage: 'navigation-arrow',
  iconSize: .8,
  iconRotate: const ['get', 'heading'],
  iconRotationAlignment: 'map',
  iconAllowOverlap: true,
  iconIgnorePlacement: true,
);

/// O mapa só nasce depois que o SDK confirmou cache de disco desligado.
/// Nenhuma região offline, arquivo de estilo ou tile é gravado pelo app.
class _NavMap extends StatefulWidget {
  const _NavMap({required this.spec, this.platformView, this.cacheLimit});
  final NavMapSpec spec;
  final Widget Function(MapLibreMap)? platformView;
  final Future<void> Function(int)? cacheLimit;
  @override
  State<_NavMap> createState() => _NavMapState();
}

class _NavMapState extends State<_NavMap> {
  MapLibreMapController? _map;
  late final Future<void> _privacy;
  Line? _line;
  bool _positionReady = false;
  Object? _paintedRoute;
  bool _ready = false;
  bool _follow = true;
  Future<void> _drawing = Future.value();
  Timer? _timeout;

  LatLng get _point =>
      LatLng(widget.spec.position.latitude, widget.spec.position.longitude);

  Map<String, Object> get _positionGeoJson => {
    'type': 'FeatureCollection',
    'features': [
      {
        'type': 'Feature',
        'properties': {'heading': widget.spec.heading},
        'geometry': {
          'type': 'Point',
          'coordinates': [
            widget.spec.position.longitude,
            widget.spec.position.latitude,
          ],
        },
      },
    ],
  };

  @override
  void initState() {
    super.initState();
    _privacy = _disableDiskCache();
    _timeout = Timer(const Duration(seconds: 15), _failed);
  }

  Future<void> _disableDiskCache() async {
    await (widget.cacheLimit ?? setMaximumAmbientCacheSize)(0);
  }

  void _failed() {
    if (mounted) widget.spec.onFailed();
  }

  @override
  void didUpdateWidget(covariant _NavMap oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.spec.recenter != oldWidget.spec.recenter) _follow = true;
    if (widget.spec.style != oldWidget.spec.style) {
      _ready = false;
      _line = null;
      _positionReady = false;
      _paintedRoute = null;
    }
    _queueDraw();
  }

  void _queueDraw() {
    _drawing = _drawing
        .then((_) async {
          if (!mounted || !_ready || _map == null) return;
          final map = _map!;
          if (_line == null || !identical(_paintedRoute, widget.spec.route)) {
            final points = widget.spec.route.geometry
                .map((p) => LatLng(p.latitude, p.longitude))
                .toList();
            final options = LineOptions(
              geometry: points,
              lineColor: _corDoTrajetoHex,
              lineWidth: 6,
            );
            if (_line == null) {
              _line = await map.addLine(options);
            } else {
              await map.updateLine(_line!, options);
            }
          }
          _paintedRoute = widget.spec.route;
          if (!mounted) return;
          if (!_positionReady) {
            final recorder = ui.PictureRecorder();
            final canvas = Canvas(recorder);
            final arrow = Path()
              ..moveTo(32, 4)
              ..lineTo(57, 59)
              ..lineTo(32, 47)
              ..lineTo(7, 59)
              ..close();
            canvas.drawPath(
              arrow,
              Paint()
                ..color = PsCores.claro.superficie
                ..style = PaintingStyle.stroke
                ..strokeWidth = 6,
            );
            canvas.drawPath(arrow, Paint()..color = _corDoTrajeto);
            final picture = recorder.endRecording();
            final image = await picture.toImage(64, 64);
            final bytes = await image.toByteData(
              format: ui.ImageByteFormat.png,
            );
            if (bytes != null) {
              await map.addImage(
                'navigation-arrow',
                bytes.buffer.asUint8List(),
              );
            }
            image.dispose();
            picture.dispose();
            await map.addGeoJsonSource('navigation-position', _positionGeoJson);
            await map.addSymbolLayer(
              'navigation-position',
              'navigation-position',
              navPositionLayerProperties(),
            );
            _positionReady = true;
          } else {
            await map.setGeoJsonSource('navigation-position', _positionGeoJson);
          }
          if (_follow) {
            await map.moveCamera(
              CameraUpdate.newCameraPosition(
                CameraPosition(
                  target: _point,
                  zoom: 17,
                  bearing: widget.spec.heading,
                ),
              ),
            );
          }
        })
        .catchError((Object _) => _failed());
  }

  @override
  void dispose() {
    _timeout?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => FutureBuilder<void>(
    future: _privacy,
    builder: (context, snapshot) {
      if (snapshot.hasError) {
        WidgetsBinding.instance.addPostFrameCallback((_) => _failed());
        return const Center(
          child: Text('Mapa indisponível. Use Abrir no GPS.'),
        );
      }
      if (snapshot.connectionState != ConnectionState.done) {
        return const Center(child: CircularProgressIndicator());
      }
      final map = MapLibreMap(
        key: ValueKey(widget.spec.style.hashCode),
        styleString: widget.spec.style,
        initialCameraPosition: CameraPosition(
          target: _point,
          zoom: 17,
          bearing: widget.spec.heading,
        ),
        compassEnabled: false,
        attributionButtonPosition: AttributionButtonPosition.bottomLeft,
        onMapCreated: (map) => _map = map,
        onStyleLoadedCallback: () {
          _ready = true;
          _queueDraw();
        },
        onMapIdle: () => _timeout?.cancel(),
        onCameraMoveStarted: (reason) {
          if (reason == CameraMoveReason.gesture) _follow = false;
        },
      );
      return widget.platformView?.call(map) ?? map;
    },
  );
}

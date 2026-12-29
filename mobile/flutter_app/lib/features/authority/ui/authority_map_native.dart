import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/widgets.dart';
import 'package:maplibre_gl/maplibre_gl.dart';

import '../domain/authority_position.dart';
import 'authority_map.dart';
import 'authority_map_style.dart';

Widget buildAuthorityMap(
  AuthorityMapSpec spec, {
  Widget Function(MapLibreMap)? platformView,
}) => _NativeAuthorityMap(
  key: ValueKey(spec.theme),
  spec: spec,
  platformView: platformView,
);

/// Quanto esperar pelo desenho antes de dizer que o mapa não carregou.
const Duration _loadLimit = Duration(seconds: 10);
const double _zoom = 16;

class _NativeAuthorityMap extends StatefulWidget {
  const _NativeAuthorityMap({required this.spec, this.platformView, super.key});

  final AuthorityMapSpec spec;
  final Widget Function(MapLibreMap)? platformView;

  @override
  State<_NativeAuthorityMap> createState() => _NativeAuthorityMapState();
}

class _NativeAuthorityMapState extends State<_NativeAuthorityMap> {
  MapLibreMapController? _map;
  bool _styleLoaded = false;
  bool _failed = false;
  Timer? _timeout;
  late final CameraPosition _initialCamera;
  CameraPosition? _loadedCamera;
  Future<void> _drawing = Future.value();

  @override
  void initState() {
    super.initState();
    _initialCamera = CameraPosition(target: _target, zoom: _zoom);
    _watchRender();
  }

  void _watchRender() {
    _timeout ??= Timer(_loadLimit, _fail);
  }

  void _fail() {
    if (!mounted || _failed) return;
    _failed = true;
    _timeout?.cancel();
    widget.spec.onFailed();
  }

  void _mapIdle() {
    if (!_styleLoaded || _failed) return;
    _timeout?.cancel();
    _timeout = null;

    final camera = _map?.cameraPosition;
    if (camera == null || (widget.spec.offline && _loadedCamera != null)) {
      return;
    }
    _loadedCamera = camera;
    widget.spec.onAreaLoaded(
      AuthorityFix(
        latitude: camera.target.latitude,
        longitude: camera.target.longitude,
        accuracy: 0,
      ),
    );
  }

  @override
  void dispose() {
    _timeout?.cancel();
    super.dispose();
  }

  @override
  void didUpdateWidget(_NativeAuthorityMap old) {
    super.didUpdateWidget(old);
    final before = old.spec;
    final now = widget.spec;
    final moved =
        before.center.latitude != now.center.latitude ||
        before.center.longitude != now.center.longitude;
    if (!_styleLoaded || _failed) return;
    if (!before.offline && now.offline) {
      final frozen = _loadedCamera ?? _initialCamera;
      if (_loadedCamera != null) {
        _timeout?.cancel();
        _timeout = null;
      }
      // A animação pode estar pendente mesmo na posição congelada.
      // O reposicionamento imediato substitui essa animação.
      unawaited(
        _moveCamera(CameraUpdate.newCameraPosition(frozen), animate: false),
      );
    } else if (!now.offline &&
        (moved || before.offline || before.recenter != now.recenter)) {
      unawaited(_moveCamera(CameraUpdate.newLatLng(_target)));
    }
    if (before.showPosition != now.showPosition ||
        !identical(before.position, now.position)) {
      _queueDraw();
    }
  }

  LatLng get _target =>
      LatLng(widget.spec.center.latitude, widget.spec.center.longitude);

  Future<void> _moveCamera(CameraUpdate update, {bool animate = true}) async {
    final map = _map;
    if (map == null) return;
    try {
      if (animate) {
        await map.animateCamera(update);
      } else {
        await map.moveCamera(update);
      }
    } catch (_) {
      if (!widget.spec.offline) _fail();
    }
  }

  void _queueDraw() {
    _drawing = _drawing.then((_) => _draw());
  }

  Future<void> _draw() async {
    final map = _map;
    if (map == null || !mounted || _failed) return;
    final spec = widget.spec;
    final position = spec.position;
    final style = authorityMapTokens(spec.theme);
    try {
      await map.clearFills();
      await map.clearCircles();
      if (!mounted || !spec.showPosition) return;
      final ring = _accuracyRing(position);
      if (ring != null) {
        await map.addFill(
          FillOptions(
            geometry: [ring],
            fillColor: style.position,
            fillOpacity: 0.18,
          ),
        );
      }
      if (!mounted) return;
      await map.addCircle(
        CircleOptions(
          geometry: LatLng(position.latitude, position.longitude),
          circleRadius: 8.5,
          circleColor: style.position,
          circleStrokeColor: '#ffffff',
          circleStrokeWidth: 3.5,
        ),
      );
    } catch (_) {
      _fail();
    }
  }

  static List<LatLng>? _accuracyRing(AuthorityFix fix) {
    if (fix.accuracy <= 0 || fix.latitude.abs() > 85) return null;
    const perDegree = 111320.0;
    final north = fix.accuracy / perDegree;
    final east = north / math.cos(fix.latitude * math.pi / 180);
    return [
      for (var i = 0; i <= 48; i++)
        LatLng(
          fix.latitude + north * math.sin(i * math.pi / 24),
          fix.longitude + east * math.cos(i * math.pi / 24),
        ),
    ];
  }

  @override
  Widget build(BuildContext context) {
    final offline = widget.spec.offline;
    final map = MapLibreMap(
      styleString: authorityMapStyle(widget.spec.theme),
      initialCameraPosition: _initialCamera,
      trackCameraPosition: true,
      compassEnabled: false,
      rotateGesturesEnabled: false,
      tiltGesturesEnabled: false,
      scrollGesturesEnabled: !offline,
      zoomGesturesEnabled: !offline,
      doubleClickZoomEnabled: !offline,
      // A atribuição aparece sempre, em texto, por cima do mapa.
      attributionButtonPosition: null,
      onMapCreated: (map) => _map = map,
      onStyleLoadedCallback: () {
        _styleLoaded = true;
        if (!widget.spec.offline && _map?.cameraPosition?.target != _target) {
          unawaited(_moveCamera(CameraUpdate.newLatLng(_target)));
        }
        _queueDraw();
      },
      onCameraMoveStarted: (_) {
        if (!widget.spec.offline) _watchRender();
      },
      // O estilo sozinho ainda não confirma que os tiles foram renderizados.
      onMapIdle: _mapIdle,
    );
    return widget.platformView?.call(map) ?? map;
  }
}

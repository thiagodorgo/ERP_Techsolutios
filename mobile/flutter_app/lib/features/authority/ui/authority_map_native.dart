import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/widgets.dart';
import 'package:maplibre_gl/maplibre_gl.dart';

import '../domain/authority_position.dart';
import 'authority_map.dart';
import 'authority_map_style.dart';

Widget buildAuthorityMap(AuthorityMapSpec spec) =>
    _NativeAuthorityMap(key: ValueKey(spec.theme), spec: spec);

/// Quanto esperar pelo desenho antes de dizer que o mapa não carregou.
const Duration _loadLimit = Duration(seconds: 10);
const double _zoom = 16;

class _NativeAuthorityMap extends StatefulWidget {
  const _NativeAuthorityMap({required this.spec, super.key});

  final AuthorityMapSpec spec;

  @override
  State<_NativeAuthorityMap> createState() => _NativeAuthorityMapState();
}

class _NativeAuthorityMapState extends State<_NativeAuthorityMap> {
  MapLibreMapController? _map;
  bool _loaded = false;
  Timer? _timeout;

  @override
  void initState() {
    super.initState();
    _timeout = Timer(_loadLimit, () {
      if (mounted && !_loaded) widget.spec.onFailed();
    });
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
    if (!_loaded) return;
    if (moved || before.recenter != now.recenter) {
      unawaited(_map?.animateCamera(CameraUpdate.newLatLng(_target)));
    }
    if (moved ||
        before.showPosition != now.showPosition ||
        before.center.accuracy != now.center.accuracy) {
      unawaited(_draw());
    }
  }

  LatLng get _target =>
      LatLng(widget.spec.center.latitude, widget.spec.center.longitude);

  Future<void> _draw() async {
    final map = _map;
    if (map == null || !mounted) return;
    final style = authorityMapTokens(widget.spec.theme);
    try {
      await map.clearFills();
      await map.clearCircles();
      if (!widget.spec.showPosition) return;
      final ring = _accuracyRing(widget.spec.center);
      if (ring != null) {
        await map.addFill(
          FillOptions(
            geometry: [ring],
            fillColor: style.position,
            fillOpacity: 0.18,
          ),
        );
      }
      await map.addCircle(
        CircleOptions(
          geometry: _target,
          circleRadius: 8.5,
          circleColor: style.position,
          circleStrokeColor: '#ffffff',
          circleStrokeWidth: 3.5,
        ),
      );
    } catch (_) {
      // Sem o desenho do ponto, o mapa continua centrado na posição.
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
  Widget build(BuildContext context) => MapLibreMap(
    styleString: authorityMapStyle(widget.spec.theme),
    initialCameraPosition: CameraPosition(target: _target, zoom: _zoom),
    compassEnabled: false,
    rotateGesturesEnabled: false,
    tiltGesturesEnabled: false,
    // A atribuição aparece sempre, em texto, por cima do mapa.
    attributionButtonPosition: null,
    onMapCreated: (map) => _map = map,
    onStyleLoadedCallback: () {
      _loaded = true;
      _timeout?.cancel();
      unawaited(_draw());
    },
  );
}

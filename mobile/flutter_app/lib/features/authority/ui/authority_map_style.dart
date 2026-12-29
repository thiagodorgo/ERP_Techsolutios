import 'dart:convert';

/// O desenho do mapa da autoridade: o MESMO da web
/// (`frontend/src/modules/operations/map/map/mapStyle.ts`), sobre a mesma fonte
/// aberta e sem chave (OpenFreeMap). Os temas escuro e alto contraste trocam só
/// as cores, pelas da maquete aprovada.
enum AuthorityMapTheme { light, dark, highContrast }

const String kAuthorityMapAttribution =
    '© OpenStreetMap · OpenMapTiles · OpenFreeMap';

class AuthorityMapTokens {
  const AuthorityMapTokens({
    required this.background,
    required this.water,
    required this.waterwayLine,
    required this.landcover,
    required this.landuse,
    required this.park,
    required this.building,
    required this.roadMinor,
    required this.roadMajor,
    required this.roadMotorway,
    required this.boundary,
    required this.label,
    required this.labelHalo,
    required this.roadLabel,
    required this.position,
  });

  final String background;
  final String water;
  final String waterwayLine;
  final String landcover;
  final String landuse;
  final String park;
  final String building;
  final String roadMinor;
  final String roadMajor;
  final String roadMotorway;
  final String boundary;
  final String label;
  final String labelHalo;
  final String roadLabel;

  /// O ponto do celular e a margem de erro.
  final String position;
}

AuthorityMapTokens authorityMapTokens(AuthorityMapTheme theme) =>
    switch (theme) {
      AuthorityMapTheme.light => const AuthorityMapTokens(
        background: '#f6f2ea',
        water: '#b7d9ec',
        waterwayLine: '#a9cfe4',
        landcover: '#ebeee3',
        landuse: '#efece2',
        park: '#d5e8c9',
        building: '#e2dccd',
        roadMinor: '#ffffff',
        roadMajor: '#fbe7a3',
        roadMotorway: '#f8d98a',
        boundary: '#b9a8c9',
        label: '#3f4a5c',
        labelHalo: '#ffffff',
        roadLabel: '#6b7280',
        position: '#0b62c4',
      ),
      AuthorityMapTheme.dark => const AuthorityMapTokens(
        background: '#1e1c18',
        water: '#1a2f3c',
        waterwayLine: '#24404f',
        landcover: '#222a1f',
        landuse: '#26231e',
        park: '#22301f',
        building: '#2d2a24',
        roadMinor: '#3b372f',
        roadMajor: '#5c4c1c',
        roadMotorway: '#6e5a1f',
        boundary: '#5a4d6e',
        label: '#e9e3d6',
        labelHalo: '#171512',
        roadLabel: '#a39a89',
        position: '#5fa8ff',
      ),
      AuthorityMapTheme.highContrast => const AuthorityMapTokens(
        background: '#000000',
        water: '#0a2a44',
        waterwayLine: '#7cc4ff',
        landcover: '#0c1a0c',
        landuse: '#111111',
        park: '#0c2a0c',
        building: '#222222',
        roadMinor: '#777777',
        roadMajor: '#fdc300',
        roadMotorway: '#fdc300',
        boundary: '#ffffff',
        label: '#ffffff',
        labelHalo: '#000000',
        roadLabel: '#ffffff',
        position: '#7cc4ff',
      ),
    };

/// A especificação de estilo, em JSON (é o que a biblioteca de mapa lê).
String authorityMapStyle(AuthorityMapTheme theme) {
  final t = authorityMapTokens(theme);
  const source = 'openmaptiles';
  const name = [
    'coalesce',
    ['get', 'name:pt'],
    ['get', 'name:latin'],
    ['get', 'name'],
  ];
  Map<String, Object> layer(
    String id,
    String type,
    String sourceLayer,
    Map<String, Object> paint, {
    int? minzoom,
    Object? filter,
    Map<String, Object>? layout,
  }) => {
    'id': id,
    'type': type,
    'source': source,
    'source-layer': sourceLayer,
    'minzoom': ?minzoom,
    'filter': ?filter,
    'layout': ?layout,
    'paint': paint,
  };
  Map<String, Object> road(
    String id,
    String color,
    List<Object> filter,
    List<num> width, {
    int? minzoom,
  }) => layer(
    id,
    'line',
    'transportation',
    {
      'line-color': color,
      'line-width': [
        'interpolate',
        ['linear'],
        ['zoom'],
        ...width,
      ],
    },
    minzoom: minzoom,
    filter: filter,
    layout: {'line-cap': 'round', 'line-join': 'round'},
  );
  Map<String, Object> text(String color, num halo) => {
    'text-color': color,
    'text-halo-color': t.labelHalo,
    'text-halo-width': halo,
  };

  return jsonEncode({
    'version': 8,
    'name': 'ERP Operacional',
    'glyphs': 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    'sources': {
      source: {'type': 'vector', 'url': 'https://tiles.openfreemap.org/planet'},
    },
    'layers': [
      {
        'id': 'background',
        'type': 'background',
        'paint': {'background-color': t.background},
      },
      layer('landcover', 'fill', 'landcover', {
        'fill-color': t.landcover,
        'fill-opacity': 0.6,
      }),
      layer('park', 'fill', 'park', {
        'fill-color': t.park,
        'fill-opacity': 0.55,
      }),
      layer('landuse', 'fill', 'landuse', {
        'fill-color': t.landuse,
        'fill-opacity': 0.5,
      }, minzoom: 8),
      layer('water', 'fill', 'water', {'fill-color': t.water}),
      layer('waterway', 'line', 'waterway', {
        'line-color': t.waterwayLine,
        'line-width': 1,
      }, minzoom: 8),
      layer('building', 'fill', 'building', {
        'fill-color': t.building,
        'fill-opacity': [
          'interpolate',
          ['linear'],
          ['zoom'],
          13,
          0,
          15,
          0.65,
        ],
      }, minzoom: 13),
      road(
        'road-minor',
        t.roadMinor,
        ['!in', 'class', 'motorway', 'trunk', 'primary'],
        [11, 0.5, 16, 3.4],
        minzoom: 11,
      ),
      road(
        'road-major',
        t.roadMajor,
        ['in', 'class', 'primary', 'trunk'],
        [6, 0.7, 16, 5],
      ),
      road(
        'road-motorway',
        t.roadMotorway,
        ['==', 'class', 'motorway'],
        [5, 0.9, 16, 6.5],
      ),
      layer(
        'boundary-admin',
        'line',
        'boundary',
        {
          'line-color': t.boundary,
          'line-width': [
            'interpolate',
            ['linear'],
            ['zoom'],
            4,
            0.6,
            12,
            1.6,
          ],
          'line-dasharray': [2, 2],
        },
        filter: ['<=', 'admin_level', 4],
      ),
      layer(
        'road-label',
        'symbol',
        'transportation_name',
        text(t.roadLabel, 1),
        minzoom: 13,
        layout: {
          'symbol-placement': 'line',
          'text-field': name,
          'text-font': ['Noto Sans Regular'],
          'text-size': 11,
        },
      ),
      layer(
        'place-label',
        'symbol',
        'place',
        text(t.label, 1.4),
        filter: [
          'in',
          'class',
          'city',
          'town',
          'village',
          'suburb',
          'neighbourhood',
        ],
        layout: {
          'text-field': name,
          'text-font': ['Noto Sans Bold'],
          'text-size': [
            'interpolate',
            ['linear'],
            ['zoom'],
            6,
            11,
            12,
            15,
          ],
          'text-max-width': 8,
        },
      ),
    ],
  });
}

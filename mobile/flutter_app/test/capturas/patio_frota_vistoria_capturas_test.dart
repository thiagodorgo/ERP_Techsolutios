// Capturas da frota do pátio e da vistoria reaberta nos 3 temas, com letra
// normal e ampliada. Não é golden: grava PNG fora do repositório, na pasta de
// `ERP_CAPTURAS_DIR`; sem a variável, o teste é pulado.
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_fleet_map.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../features/yard_inspection_server_fake.dart';
import 'captura_helper.dart';

/// Os botões do tema não nomeiam a fonte: no teste, sem isto, sairiam blocos
/// no lugar das letras.
ThemeData _tema(AppThemeMode modo) {
  final tema = temaDe(modo);
  const fonte = ButtonStyle(
    textStyle: WidgetStatePropertyAll(
      TextStyle(
        fontFamily: 'Roboto',
        fontWeight: FontWeight.w700,
        fontSize: 15,
      ),
    ),
  );
  return tema.copyWith(
    textButtonTheme: TextButtonThemeData(
      style: fonte.merge(tema.textButtonTheme.style),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: fonte.merge(tema.filledButtonTheme.style),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: fonte.merge(tema.outlinedButtonTheme.style),
    ),
  );
}

Future<Uint8List> _png(Size size, void Function(Canvas) draw) async {
  final recorder = ui.PictureRecorder();
  draw(Canvas(recorder));
  final image = await recorder.endRecording().toImage(
    size.width.toInt(),
    size.height.toInt(),
  );
  final data = await image.toByteData(format: ui.ImageByteFormat.png);
  return data!.buffer.asUint8List();
}

void main() {
  final skip = capturasDir == null
      ? 'sem ERP_CAPTURAS_DIR: captura só sob pedido, fora do repositório'
      : null;
  late Uint8List photo;
  late Uint8List signature;

  setUpAll(() async {
    if (skip != null) return;
    await loadRoboto();
    await loadMaterialIcons();
    photo = await _png(const Size(240, 180), (canvas) {
      canvas.drawPaint(Paint()..color = Colors.blueGrey);
      canvas.drawRect(
        const Rect.fromLTWH(40, 70, 160, 60),
        Paint()..color = Colors.white,
      );
      for (final x in [75.0, 165.0]) {
        canvas.drawCircle(Offset(x, 130), 18, Paint()..color = Colors.black);
      }
    });
    signature = await _png(const Size(600, 240), (canvas) {
      canvas.drawPaint(Paint()..color = Colors.white);
      canvas.drawPath(
        Path()
          ..moveTo(60, 160)
          ..cubicTo(160, 20, 200, 240, 300, 110)
          ..cubicTo(360, 40, 420, 200, 540, 90),
        Paint()
          ..color = Colors.black
          ..style = PaintingStyle.stroke
          ..strokeWidth = 7,
      );
    });
  });

  for (final tema in AppThemeMode.values) {
    for (final letra in [1.0, 1.3]) {
      Future<void> tela(
        WidgetTester t,
        String nome,
        YardServerFake server,
        Future<void> Function() abrir, {
        bool criar = true,
        bool mapa = false,
      }) async {
        fixarTela(t, const Size(390, 844));
        server.image = (path) =>
            path.contains('assinatura') ? signature : photo;
        await openYardHome(
          t,
          server,
          criar ? yardCreatePermissions : yardReadPermissions,
          overrides: [
            // Só o lugar do mapa: o desenho nativo não roda em teste.
            yardFleetMapBuilderProvider.overrideWithValue(
              mapa ? (_) => const Placeholder() : null,
            ),
          ],
          app: (home) => RepaintBoundary(
            key: capturaKey,
            child: MaterialApp(
              debugShowCheckedModeBanner: false,
              theme: _tema(tema),
              themeAnimationDuration: Duration.zero,
              builder: (context, child) => MediaQuery(
                data: MediaQuery.of(
                  context,
                ).copyWith(textScaler: TextScaler.linear(letra)),
                child: child!,
              ),
              home: home,
            ),
          ),
        );
        await abrir();
        for (var i = 0; i < 4; i++) {
          await t.runAsync(
            () => Future<void>.delayed(const Duration(milliseconds: 60)),
          );
          await t.pumpAndSettle();
        }
        await capturar(t, '$nome-${tema.name}-${letra == 1 ? '10' : '13'}');
      }

      final caso = '${tema.name} letra $letra';
      testWidgets('entrada $caso', skip: skip != null, (t) async {
        await tela(t, '1-entrada', YardServerFake(), () async {});
      });
      testWidgets('frota $caso', skip: skip != null, (t) async {
        await tela(t, '2-frota', YardServerFake(), () async {
          await tapVisible(t, find.text('Frota do pátio'));
          await tapVisible(t, find.byKey(const ValueKey('fleet-v-ABC1D23')));
        });
      });
      testWidgets('frota com mapa $caso', skip: skip != null, (t) async {
        await tela(
          t,
          '3-frota-mapa',
          YardServerFake()..fleet = yardFleet(positions: true),
          () async {
            await tapVisible(t, find.text('Frota do pátio'));
            await tapVisible(t, find.byKey(const ValueKey('fleet-v-ABC1D23')));
          },
          mapa: true,
        );
      });
      testWidgets('vistoria reaberta $caso', skip: skip != null, (t) async {
        await tela(t, '4-vistoria', YardServerFake(), () async {
          await tapVisible(t, find.text('Vistoria de chegada'));
        });
      });
      testWidgets('vistoria concluída $caso', skip: skip != null, (t) async {
        await tela(
          t,
          '5-concluida',
          YardServerFake(run: 'completed'),
          () async {
            await tapVisible(t, find.text('Ver vistoria'));
          },
          criar: false,
        );
      });
    }
  }
}

import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

Future<void> loadYardCaptureFonts() async {
  final root =
      Platform.environment['FLUTTER_ROOT'] ??
      File(
        Platform.resolvedExecutable,
      ).parent.parent.parent.parent.parent.parent.path;
  // A letra do aparelho vem do repositório: o SDK do GitHub pode não ter o
  // arquivo, e a letra de teste mede 1 em por caractere.
  for (final family in ['Roboto', 'Ahem']) {
    final loader = FontLoader(family);
    for (final weight in ['regular', 'medium', 'bold']) {
      loader.addFont(
        File(
          'test/assets/fonts/roboto/roboto-$weight.ttf',
        ).readAsBytes().then(ByteData.sublistView),
      );
    }
    await loader.load();
  }
  final symbols = File(
    '$root/bin/cache/artifacts/material_fonts/materialicons-regular.otf',
  );
  if (!await symbols.exists()) return;
  final icons = FontLoader('MaterialIcons')
    ..addFont(symbols.readAsBytes().then(ByteData.sublistView));
  await icons.load();
}

/// Captura opcional dos testes de layout, sem atualizar imagens no repositório.
Future<void> captureYardScreen(WidgetTester tester, String name) async {
  final directory = Platform.environment['YARD_CAPTURE_DIR'];
  if (directory == null) return;
  final phase = Platform.environment['YARD_CAPTURE_PHASE'] ?? 'capture';
  final boundary = tester.firstRenderObject<RenderRepaintBoundary>(
    find.byType(RepaintBoundary),
  );
  await tester.runAsync(() async {
    final image = await boundary.toImage();
    final data = await image.toByteData(format: ui.ImageByteFormat.png);
    image.dispose();
    await File(
      '$directory/$phase-$name.png',
    ).writeAsBytes(data!.buffer.asUint8List());
  });
}

Widget yardCaptureFrame(BuildContext context, Widget child, double textScale) {
  final theme = Theme.of(context);
  // O teste usa Ahem quando o estilo do botão omite a família. No aparelho,
  // esse mesmo estilo usa a fonte Roboto do Android.
  ButtonStyle font(ButtonStyle? style) =>
      (style ?? const ButtonStyle()).copyWith(
        textStyle: WidgetStateProperty.resolveWith(
          (states) =>
              (style?.textStyle?.resolve(states) ?? theme.textTheme.labelLarge!)
                  .copyWith(fontFamily: 'Roboto'),
        ),
      );
  return RepaintBoundary(
    child: Theme(
      data: theme.copyWith(
        filledButtonTheme: FilledButtonThemeData(
          style: font(theme.filledButtonTheme.style),
        ),
        outlinedButtonTheme: OutlinedButtonThemeData(
          style: font(theme.outlinedButtonTheme.style),
        ),
        textButtonTheme: TextButtonThemeData(
          style: font(theme.textButtonTheme.style),
        ),
        elevatedButtonTheme: ElevatedButtonThemeData(
          style: font(theme.elevatedButtonTheme.style),
        ),
      ),
      child: MediaQuery(
        data: MediaQuery.of(
          context,
        ).copyWith(textScaler: TextScaler.linear(textScale)),
        child: child,
      ),
    ),
  );
}

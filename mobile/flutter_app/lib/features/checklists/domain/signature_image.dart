import 'dart:typed_data';
import 'dart:ui';

import 'signature_strokes.dart';

/// Converte os traços transitórios da captura em PNG. Só o PNG segue para o
/// blob store privado; os traços não entram no payload sincronizado.
class SignatureImage {
  const SignatureImage._();

  static Future<Uint8List> renderPng(
    String encoded, {
    int width = 360,
    int height = 160,
  }) async {
    final strokes = SignatureStrokes.decode(encoded);
    if (strokes.isEmpty) return Uint8List(0);
    final recorder = PictureRecorder();
    final canvas = Canvas(recorder);
    canvas.drawRect(
      Rect.fromLTWH(0, 0, width.toDouble(), height.toDouble()),
      Paint()..color = const Color(0xFFFFFFFF),
    );
    final ink = Paint()
      ..color = const Color(0xFF111827)
      ..strokeWidth = 2.5
      ..strokeCap = StrokeCap.round
      ..style = PaintingStyle.stroke;
    for (final stroke in strokes) {
      if (stroke.length == 1) {
        canvas.drawPoints(PointMode.points, stroke, ink);
        continue;
      }
      for (var index = 0; index < stroke.length - 1; index++) {
        canvas.drawLine(stroke[index], stroke[index + 1], ink);
      }
    }
    final image = await recorder.endRecording().toImage(width, height);
    try {
      final data = await image.toByteData(format: ImageByteFormat.png);
      return data?.buffer.asUint8List() ?? Uint8List(0);
    } finally {
      image.dispose();
    }
  }
}

import 'dart:math' as math;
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
    final imageRect = Rect.fromLTWH(0, 0, width.toDouble(), height.toDouble());
    canvas.drawRect(imageRect, Paint()..color = const Color(0xFFFFFFFF));

    const strokeWidth = 2.5;
    final first = strokes.first.first;
    final bounds = strokes
        .expand((stroke) => stroke)
        .fold(
          Rect.fromPoints(first, first),
          (bounds, point) =>
              bounds.expandToInclude(Rect.fromPoints(point, point)),
        );
    final margin = math.min(strokeWidth / 2, math.min(width, height) / 4);
    final drawable = imageRect.deflate(margin);
    // O quadro de captura acompanha o tamanho do aparelho. Preserve a
    // escala e a posição originais quando a tinta já cabe na imagem.
    if (bounds.left < drawable.left ||
        bounds.top < drawable.top ||
        bounds.right > drawable.right ||
        bounds.bottom > drawable.bottom) {
      final scale = math.min(
        1.0,
        math.min(
          drawable.width / bounds.width,
          drawable.height / bounds.height,
        ),
      );
      canvas
        ..translate(drawable.center.dx, drawable.center.dy)
        ..scale(scale)
        ..translate(-bounds.center.dx, -bounds.center.dy);
    }

    final ink = Paint()
      ..color = const Color(0xFF111827)
      ..strokeWidth = strokeWidth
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

// Envios ainda na fila do aparelho. O navegador não tem fila: a porta web
// fica com o zero e não alcança o banco local.
export 'yard_pending_count_stub.dart'
    if (dart.library.io) 'yard_pending_count_native.dart';

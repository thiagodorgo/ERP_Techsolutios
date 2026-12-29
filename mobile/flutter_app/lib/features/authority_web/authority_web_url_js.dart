import 'dart:js_interop';

@JS('URL.revokeObjectURL')
external void _revoke(String url);

void revokeBrowserUrl(String url) => _revoke(url);

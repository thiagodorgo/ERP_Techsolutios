import 'dart:js_interop';

@JS('window')
external _Window get _window;

extension type _Window(JSObject _) implements JSObject {
  external void addEventListener(String type, JSFunction listener);
  external void removeEventListener(String type, JSFunction listener);
}

extension type _UnloadEvent(JSObject _) implements JSObject {
  external void preventDefault();
  external set returnValue(String value);
}

void Function() watchBeforeUnload(bool Function() hasPending) {
  final listener = ((_UnloadEvent event) {
    if (!hasPending()) return;
    event.preventDefault();
    event.returnValue = '';
  }).toJS;
  _window.addEventListener('beforeunload', listener);
  return () => _window.removeEventListener('beforeunload', listener);
}

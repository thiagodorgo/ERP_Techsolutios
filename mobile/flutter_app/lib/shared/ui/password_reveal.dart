import 'package:flutter/material.dart';

/// Campo de senha com o olho: a senha nasce escondida e o botão mostra ou
/// esconde o que foi digitado.
class PasswordReveal extends StatefulWidget {
  const PasswordReveal({required this.builder, this.enabled = true, super.key});

  final bool enabled;
  final Widget Function(bool obscured, Widget eye) builder;

  @override
  State<PasswordReveal> createState() => _PasswordRevealState();
}

class _PasswordRevealState extends State<PasswordReveal> {
  bool _visible = false;

  @override
  Widget build(BuildContext context) => widget.builder(
    !_visible,
    IconButton(
      key: const Key('senha-olho'),
      tooltip: _visible ? 'Ocultar senha' : 'Mostrar senha',
      isSelected: _visible,
      constraints: const BoxConstraints(minWidth: 48, minHeight: 48),
      icon: const Icon(Icons.visibility_outlined),
      selectedIcon: const Icon(Icons.visibility_off_outlined),
      onPressed: widget.enabled
          ? () => setState(() => _visible = !_visible)
          : null,
    ),
  );
}

import 'package:flutter/material.dart';

/// Крупный шрифт (03.12.2026).
///
/// [AppTextScale.max] — потолок увеличения текста во всём приложении
/// (main.dart): самый крупный обычный размер iOS. [AppTextScale.of] — во
/// сколько раз текст сейчас крупнее обычного (1.0 — обычный шрифт).
class AppTextScale {
  AppTextScale._();

  static const double max = 1.35;

  static double of(BuildContext context) =>
      MediaQuery.textScalerOf(context).scale(100) / 100;

  /// Шрифт увеличен (с запасом на округление).
  static bool isLarge(BuildContext context) => of(context) > 1.05;
}

/// Экран без прокрутки (Column со Spacer), который с крупным шрифтом или на
/// маленьком телефоне начинает прокручиваться, вместо того чтобы обрезать низ.
///
/// Пока содержимое помещается, раскладка та же, что у обычного Column на всю
/// высоту: Spacer распределяют место, прокрутка не включается (прокручивать
/// нечего, жест не перехватывается).
///
/// Внутри [child] нельзя класть прокручиваемые списки и LayoutBuilder:
/// IntrinsicHeight их не поддерживает.
class FitOrScroll extends StatelessWidget {
  const FitOrScroll({super.key, required this.child, this.padding});

  final Widget child;
  final EdgeInsetsGeometry? padding;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final pad = padding?.resolve(Directionality.of(context)) ?? EdgeInsets.zero;
        return SingleChildScrollView(
          physics: const ClampingScrollPhysics(),
          padding: pad,
          child: ConstrainedBox(
            constraints: BoxConstraints(
              minHeight: (constraints.maxHeight - pad.vertical).clamp(0.0, double.infinity).toDouble(),
            ),
            child: IntrinsicHeight(child: child),
          ),
        );
      },
    );
  }
}

/// Содержимое всплывающего окна снизу: если не помещается в высоту, которую
/// даёт окно, прокручивается. Пока помещается — выглядит как обычный Column
/// с mainAxisSize.min.
class SheetScroll extends StatelessWidget {
  const SheetScroll({super.key, required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    return SingleChildScrollView(
      physics: const ClampingScrollPhysics(),
      child: child,
    );
  }
}

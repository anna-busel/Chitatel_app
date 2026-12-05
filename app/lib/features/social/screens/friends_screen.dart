import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/constants/app_spacing.dart';
import '../../../core/network/network_error.dart';
import '../../../core/router/routes.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/fit_or_scroll.dart';
import '../providers/friends_provider.dart';
import '../services/social_service.dart';

/// «Друзья» (UPDATES-PLAN F6, 30.11.2026; новый вид 05.12.2026).
///
/// Заявки — карточками с кнопками «Принять» / «Отклонить», ниже список
/// друзей, внизу — переход к участницам клуба. Данные общие с вкладкой
/// «Профиль» и открытыми профилями ([friendsProvider]) и обновляются сами,
/// когда приходит заявка или её принимают (события сервера `friends:changed`).
class FriendsScreen extends ConsumerStatefulWidget {
  const FriendsScreen({super.key});

  @override
  ConsumerState<FriendsScreen> createState() => _FriendsScreenState();
}

class _FriendsScreenState extends ConsumerState<FriendsScreen> {
  final Set<String> _busy = {};

  @override
  void initState() {
    super.initState();
    // Открыли экран — свежие данные, даже если сокет молчал.
    Future.microtask(() => ref.read(friendsProvider.notifier).load());
  }

  Future<void> _answer(FriendRequestItem r, bool accept) async {
    if (_busy.contains(r.id)) return;
    setState(() => _busy.add(r.id));
    try {
      final n = ref.read(friendsProvider.notifier);
      if (accept) {
        await n.accept(r.id);
      } else {
        await n.decline(r.id);
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(
          content: Text(userMessageFor(e, fallback: 'Заявка уже неактуальна')),
          backgroundColor: AppColors.error,
        ));
      }
    } finally {
      if (mounted) setState(() => _busy.remove(r.id));
    }
  }

  void _open(SocialPerson p) => context.push(Routes.userProfile(p.id));

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        backgroundColor: AppColors.background,
        elevation: 0,
        leading: IconButton(
          icon: const Icon(Icons.arrow_back, color: AppColors.textPrimary),
          onPressed: () => Navigator.of(context).maybePop(),
        ),
        title: Text('Друзья', style: AppTypography.screenTitle),
      ),
      body: SafeArea(child: _body()),
    );
  }

  Widget _body() {
    final s = ref.watch(friendsProvider);
    if (!s.loaded) {
      return const Center(
        child: CircularProgressIndicator(
          color: AppColors.terracotta,
          strokeWidth: 2.5,
        ),
      );
    }
    if (s.failed && s.friends.isEmpty && s.requests.isEmpty) {
      return Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text('Не удалось загрузить список', style: AppTypography.bodyMedium),
            const SizedBox(height: 8),
            TextButton(
              onPressed: () => ref.read(friendsProvider.notifier).load(),
              child: Text(
                'Повторить',
                style: AppTypography.bodyMedium.copyWith(
                  color: AppColors.terracotta,
                ),
              ),
            ),
          ],
        ),
      );
    }
    return RefreshIndicator(
      color: AppColors.terracotta,
      onRefresh: () => ref.read(friendsProvider.notifier).load(),
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(
          AppSpacing.screenPadding,
          4,
          AppSpacing.screenPadding,
          32,
        ),
        children: [
          if (s.requests.isNotEmpty) ...[
            SocialSectionLabel('Заявки · ${s.requests.length}'),
            for (final r in s.requests)
              _RequestCard(
                request: r,
                busy: _busy.contains(r.id),
                onOpen: () => _open(r.from),
                onAccept: () => _answer(r, true),
                onDecline: () => _answer(r, false),
              ),
            const SizedBox(height: 14),
          ],
          if (s.friends.isNotEmpty) ...[
            SocialSectionLabel('Друзья · ${s.friends.length}'),
            SocialCard(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: Column(
                children: [
                  for (var i = 0; i < s.friends.length; i++)
                    _FriendRow(
                      person: s.friends[i],
                      divider: i < s.friends.length - 1,
                      onTap: () => _open(s.friends[i]),
                    ),
                ],
              ),
            ),
            const SizedBox(height: 14),
          ],
          if (s.friends.isEmpty && s.requests.isEmpty) ...[
            const SizedBox(height: 24),
            const Icon(
              Icons.people_outline,
              size: 44,
              color: AppColors.textTertiary,
            ),
            const SizedBox(height: 10),
            Text(
              'Пока нет друзей',
              style: AppTypography.bodyMedium,
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: 4),
            Text(
              'Откройте профиль участницы — нажмите на её аватар в чате '
              'клуба — и добавьте её в друзья',
              style: AppTypography.caption,
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: 20),
          ],
          _FindMembersCard(onTap: () => context.go(Routes.club)),
        ],
      ),
    );
  }
}

/// Мелкий серый заголовок раздела: «ЗАЯВКИ · 1», «ЦИТАТЫ».
class SocialSectionLabel extends StatelessWidget {
  const SocialSectionLabel(this.text, {super.key});

  final String text;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(2, 10, 2, 8),
      child: Text(
        text.toUpperCase(),
        style: AppTypography.smallMedium.copyWith(
          color: AppColors.textMetadata,
          letterSpacing: 0.6,
        ),
      ),
    );
  }
}

/// Белая карточка с рамкой, как в меню профиля.
class SocialCard extends StatelessWidget {
  const SocialCard({
    super.key,
    required this.child,
    this.padding = const EdgeInsets.all(16),
  });

  final Widget child;
  final EdgeInsetsGeometry padding;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: padding,
      decoration: BoxDecoration(
        color: AppColors.cardBackground,
        borderRadius: BorderRadius.circular(AppSpacing.radiusCard),
        border: Border.all(color: AppColors.border),
      ),
      child: child,
    );
  }
}

/// Круглый аватар: фото или первая буква имени в цветах приложения.
class SocialAvatar extends StatelessWidget {
  const SocialAvatar({
    super.key,
    required this.name,
    this.avatarUrl,
    this.size = 44,
    this.border,
  });

  final String name;
  final String? avatarUrl;
  final double size;

  /// Обводка (для аватаров внахлёст).
  final Color? border;

  @override
  Widget build(BuildContext context) {
    final url = avatarUrl;
    final has = url != null && url.isNotEmpty;
    final initial = Container(
      color: const Color(0xFFF3E3E4),
      alignment: Alignment.center,
      child: Text(
        name.isNotEmpty ? name.characters.first.toUpperCase() : '?',
        style: AppTypography.serifLogo.copyWith(
          fontSize: size * 0.42,
          fontWeight: FontWeight.w700,
          color: AppColors.terracotta,
        ),
        // Буква в кружке не растёт с крупным шрифтом — иначе не влезает.
        textScaler: TextScaler.noScaling,
      ),
    );
    final circle = ClipOval(
      child: SizedBox(
        width: size,
        height: size,
        child: has
            ? CachedNetworkImage(
                imageUrl: url!,
                fit: BoxFit.cover,
                errorWidget: (_, __, ___) => initial,
              )
            : initial,
      ),
    );
    if (border == null) return circle;
    return Container(
      padding: const EdgeInsets.all(2),
      decoration: BoxDecoration(color: border, shape: BoxShape.circle),
      child: circle,
    );
  }
}

class _RequestCard extends StatelessWidget {
  const _RequestCard({
    required this.request,
    required this.busy,
    required this.onOpen,
    required this.onAccept,
    required this.onDecline,
  });

  final FriendRequestItem request;
  final bool busy;
  final VoidCallback onOpen;
  final VoidCallback onAccept;
  final VoidCallback onDecline;

  @override
  Widget build(BuildContext context) {
    final p = request.from;
    final accept = SocialButton(
      label: 'Принять',
      filled: true,
      onTap: busy ? null : onAccept,
    );
    final decline = SocialButton(
      label: 'Отклонить',
      filled: false,
      onTap: busy ? null : onDecline,
    );
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: SocialCard(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            InkWell(
              onTap: onOpen,
              borderRadius: BorderRadius.circular(12),
              child: Row(
                children: [
                  SocialAvatar(name: p.name, avatarUrl: p.avatarUrl, size: 52),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          p.name,
                          style: AppTypography.bodyLargeMedium.copyWith(
                            fontWeight: FontWeight.w700,
                          ),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                        const SizedBox(height: 2),
                        Text(
                          'Хочет добавить вас в друзья',
                          style: AppTypography.caption.copyWith(
                            color: AppColors.textSecondary,
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 14),
            // С крупным шрифтом кнопки встают друг под другом.
            if (AppTextScale.isLarge(context)) ...[
              accept,
              const SizedBox(height: 10),
              decline,
            ] else
              Row(
                children: [
                  Expanded(child: accept),
                  const SizedBox(width: 10),
                  Expanded(child: decline),
                ],
              ),
          ],
        ),
      ),
    );
  }
}

/// Кнопка в духе приложения: залитая бордовая или белая с рамкой.
class SocialButton extends StatelessWidget {
  const SocialButton({
    super.key,
    required this.label,
    required this.filled,
    required this.onTap,
    this.icon,
  });

  final String label;
  final bool filled;
  final VoidCallback? onTap;
  final Widget? icon;

  @override
  Widget build(BuildContext context) {
    final style = AppTypography.bodyMedium.copyWith(
      fontSize: 15,
      fontWeight: filled ? FontWeight.w700 : FontWeight.w600,
      color: filled ? Colors.white : AppColors.textPrimary,
    );
    final shape = RoundedRectangleBorder(
      borderRadius: BorderRadius.circular(AppSpacing.radiusButton),
    );
    final child = Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        if (icon != null) ...[icon!, const SizedBox(width: 6)],
        Flexible(
          child: Text(label, style: style, textAlign: TextAlign.center),
        ),
      ],
    );
    if (filled) {
      return FilledButton(
        onPressed: onTap,
        style: FilledButton.styleFrom(
          backgroundColor: AppColors.terracotta,
          minimumSize: const Size(0, 44),
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
          shape: shape,
        ),
        child: child,
      );
    }
    return OutlinedButton(
      onPressed: onTap,
      style: OutlinedButton.styleFrom(
        backgroundColor: AppColors.cardBackground,
        side: const BorderSide(color: AppColors.border),
        minimumSize: const Size(0, 44),
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
        shape: shape,
      ),
      child: child,
    );
  }
}

class _FriendRow extends StatelessWidget {
  const _FriendRow({
    required this.person,
    required this.divider,
    required this.onTap,
  });

  final SocialPerson person;
  final bool divider;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: 12),
        decoration: BoxDecoration(
          border: divider
              ? const Border(bottom: BorderSide(color: AppColors.surfaceMedium))
              : null,
        ),
        child: Row(
          children: [
            SocialAvatar(name: person.name, avatarUrl: person.avatarUrl),
            const SizedBox(width: 12),
            Expanded(
              child: Text(
                person.name,
                style: AppTypography.bodyLargeMedium,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
              ),
            ),
            const Icon(
              Icons.chevron_right,
              size: 20,
              color: AppColors.textSecondary,
            ),
          ],
        ),
      ),
    );
  }
}

class _FindMembersCard extends StatelessWidget {
  const _FindMembersCard({required this.onTap});

  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: AppColors.surfaceLight,
      borderRadius: BorderRadius.circular(AppSpacing.radiusCard),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(AppSpacing.radiusCard),
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Row(
            children: [
              const Icon(
                Icons.person_add_alt_1_outlined,
                size: 24,
                color: AppColors.terracotta,
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('Найти участниц клуба',
                        style: AppTypography.bodyLargeMedium),
                    const SizedBox(height: 2),
                    Text(
                      'Список участниц — в шапке клуба, профиль — по нажатию '
                      'на аватар в чате',
                      style: AppTypography.caption.copyWith(
                        color: AppColors.textSecondary,
                      ),
                    ),
                  ],
                ),
              ),
              const Icon(
                Icons.chevron_right,
                size: 20,
                color: AppColors.textSecondary,
              ),
            ],
          ),
        ),
      ),
    );
  }
}

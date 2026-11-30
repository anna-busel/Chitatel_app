import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/constants/app_spacing.dart';
import '../../../core/network/network_error.dart';
import '../../../core/router/routes.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/report_sheet.dart';
import '../../club/services/club_api_service.dart';
import '../services/social_service.dart';

/// Профиль участницы (UPDATES-PLAN F5/F6, 30.11.2026).
///
/// Аватар, имя, «о себе», число друзей, кнопка дружбы и публичные цитаты.
/// Меню «⋮»: пожаловаться и заблокировать (Apple 1.2 / Google UGC). Анну
/// (автора клуба) заблокировать нельзя — пункт скрыт, жалоба остаётся.
/// Открывается из чата, списка участниц клуба, отзывов, уведомлений о
/// дружбе и из своего профиля («Как меня видят»).
class UserProfileScreen extends ConsumerStatefulWidget {
  const UserProfileScreen({super.key, required this.userId});

  final String userId;

  @override
  ConsumerState<UserProfileScreen> createState() => _UserProfileScreenState();
}

class _UserProfileScreenState extends ConsumerState<UserProfileScreen> {
  PublicProfile? _profile;
  bool _loading = true;
  bool _notFound = false;
  bool _failed = false;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _failed = false;
    });
    try {
      final p = await ref.read(socialServiceProvider).fetchProfile(widget.userId);
      if (!mounted) return;
      setState(() {
        _profile = p;
        _loading = false;
        _notFound = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _notFound = ClubApiService.errorCodeFromException(e) == 'NOT_FOUND';
        _failed = !_notFound;
      });
    }
  }

  void _snack(String text, {bool error = false}) {
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(
      content: Text(text),
      backgroundColor: error ? AppColors.error : AppColors.textPrimary,
    ));
  }

  Future<bool> _confirm(String title, String action) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: AppColors.background,
        title: Text(title, style: AppTypography.sectionHeader),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: Text(
              'Отмена',
              style: AppTypography.bodyMedium.copyWith(
                color: AppColors.textSecondary,
              ),
            ),
          ),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: AppColors.terracotta),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: Text(action),
          ),
        ],
      ),
    );
    return ok == true;
  }

  Future<void> _run(Future<void> Function() action, String fail) async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      await action();
      await _load();
    } catch (e) {
      if (mounted) {
        final code = ClubApiService.errorCodeFromException(e);
        final text = switch (code) {
          'TOO_MANY_REQUESTS' => 'Слишком много заявок за сегодня. Попробуйте завтра',
          'BLOCKED' => 'Заявку отправить нельзя',
          _ => userMessageFor(e, fallback: fail),
        };
        _snack(text, error: true);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _onFriendButton(PublicProfile p) async {
    final social = ref.read(socialServiceProvider);
    switch (p.friendshipStatus) {
      case 'none':
        await _run(() async {
          final status = await social.sendRequest(p.id);
          if (mounted) {
            _snack(status == 'accepted' ? 'Вы теперь друзья' : 'Заявка отправлена');
          }
        }, 'Не удалось отправить заявку');
        break;
      case 'outgoing':
        if (await _confirm('Отозвать заявку?', 'Отозвать')) {
          await _run(() => social.remove(p.id), 'Не удалось отозвать заявку');
        }
        break;
      case 'friends':
        if (await _confirm('Удалить ${p.name} из друзей?', 'Удалить')) {
          await _run(() => social.remove(p.id), 'Не удалось удалить из друзей');
        }
        break;
    }
  }

  Future<void> _report(PublicProfile p) async {
    await showReportSheet(
      context,
      ref,
      targetType: 'profile',
      targetId: p.id,
      authorId: p.id,
      authorName: p.name,
      canBlock: !p.isAdmin,
      onBlocked: () {
        if (mounted) Navigator.of(context).maybePop();
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = _profile;
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        backgroundColor: AppColors.background,
        elevation: 0,
        leading: IconButton(
          icon: const Icon(Icons.arrow_back, color: AppColors.textPrimary),
          onPressed: () => Navigator.of(context).maybePop(),
        ),
        title: Text(
          p?.isMe == true ? 'Мой профиль' : 'Профиль',
          style: AppTypography.screenTitle,
        ),
        actions: [
          if (p != null && !p.isMe)
            IconButton(
              tooltip: 'Пожаловаться',
              icon: const Icon(Icons.more_vert, color: AppColors.textPrimary),
              onPressed: () => _report(p),
            ),
        ],
      ),
      body: SafeArea(child: _body()),
    );
  }

  Widget _body() {
    if (_loading && _profile == null) {
      return const Center(
        child: CircularProgressIndicator(
          color: AppColors.terracotta,
          strokeWidth: 2.5,
        ),
      );
    }
    if (_notFound) {
      return _Message(
        icon: Icons.person_off_outlined,
        text: 'Профиль недоступен',
      );
    }
    if (_failed || _profile == null) {
      return _Message(
        icon: Icons.wifi_off_outlined,
        text: 'Не удалось загрузить профиль',
        actionLabel: 'Повторить',
        onAction: _load,
      );
    }
    final p = _profile!;
    return RefreshIndicator(
      color: AppColors.terracotta,
      onRefresh: _load,
      child: ListView(
        padding: const EdgeInsets.fromLTRB(
          AppSpacing.screenPadding,
          8,
          AppSpacing.screenPadding,
          32,
        ),
        children: [
          ProfileHeaderBlock(
            name: p.name,
            avatarUrl: p.avatarUrl,
            bio: p.bio,
            isAdmin: p.isAdmin,
            friendsCount: p.friendsCount,
            quotesCount: p.quotes.length,
            onFriendsTap: p.isMe ? () => context.push(Routes.friends) : null,
          ),
          const SizedBox(height: 16),
          _actionButton(p),
          const SizedBox(height: 24),
          Text('Цитаты', style: AppTypography.sectionHeader),
          const SizedBox(height: 10),
          if (p.quotes.isEmpty)
            Text(
              p.isMe
                  ? 'Здесь появятся цитаты, у которых вы включите «Показывать в профиле» в дневнике'
                  : 'Пока нет цитат',
              style: AppTypography.caption,
            )
          else
            ...p.quotes.map((q) => _QuoteTile(quote: q)),
        ],
      ),
    );
  }

  Widget _actionButton(PublicProfile p) {
    if (p.isMe) {
      return OutlinedButton(
        onPressed: () => context.push(Routes.editProfile),
        style: _outlined,
        child: const Text('Редактировать профиль'),
      );
    }
    if (p.friendshipStatus == 'incoming' && p.requestId != null) {
      final social = ref.read(socialServiceProvider);
      return Row(
        children: [
          Expanded(
            child: FilledButton(
              onPressed: _busy
                  ? null
                  : () => _run(() => social.accept(p.requestId!), 'Не удалось принять заявку'),
              style: FilledButton.styleFrom(
                backgroundColor: AppColors.terracotta,
                minimumSize: const Size.fromHeight(44),
              ),
              child: const Text('Принять заявку'),
            ),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: OutlinedButton(
              onPressed: _busy
                  ? null
                  : () => _run(() => social.decline(p.requestId!), 'Не удалось отклонить заявку'),
              style: _outlined,
              child: const Text('Отклонить'),
            ),
          ),
        ],
      );
    }
    final label = switch (p.friendshipStatus) {
      'outgoing' => 'Заявка отправлена',
      'friends' => 'Вы друзья',
      _ => 'Добавить в друзья',
    };
    if (p.friendshipStatus == 'none') {
      return FilledButton(
        onPressed: _busy ? null : () => _onFriendButton(p),
        style: FilledButton.styleFrom(
          backgroundColor: AppColors.terracotta,
          minimumSize: const Size.fromHeight(44),
        ),
        child: Text(label),
      );
    }
    return OutlinedButton(
      onPressed: _busy ? null : () => _onFriendButton(p),
      style: _outlined,
      child: Text(label),
    );
  }

  ButtonStyle get _outlined => OutlinedButton.styleFrom(
        foregroundColor: AppColors.textPrimary,
        side: const BorderSide(color: AppColors.border),
        minimumSize: const Size.fromHeight(44),
      );
}

/// Шапка профиля: аватар, имя, «Автор клуба», «о себе», счётчики.
/// Общая для чужого профиля и вкладки «Профиль».
class ProfileHeaderBlock extends StatelessWidget {
  const ProfileHeaderBlock({
    super.key,
    required this.name,
    this.avatarUrl,
    required this.bio,
    this.isAdmin = false,
    required this.friendsCount,
    this.quotesCount,
    this.onFriendsTap,
  });

  final String name;
  final String? avatarUrl;
  final String bio;
  final bool isAdmin;
  final int friendsCount;
  final int? quotesCount;
  final VoidCallback? onFriendsTap;

  @override
  Widget build(BuildContext context) {
    final hasAvatar = avatarUrl != null && avatarUrl!.isNotEmpty;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            ClipOval(
              child: SizedBox(
                width: 80,
                height: 80,
                child: hasAvatar
                    ? CachedNetworkImage(
                        imageUrl: avatarUrl!,
                        fit: BoxFit.cover,
                        errorWidget: (_, __, ___) => _Initial(name: name),
                      )
                    : _Initial(name: name),
              ),
            ),
            const SizedBox(width: 20),
            Expanded(
              child: Row(
                mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                children: [
                  _Counter(
                    value: friendsCount,
                    label: 'Друзья',
                    onTap: onFriendsTap,
                  ),
                  if (quotesCount != null)
                    _Counter(value: quotesCount!, label: 'Цитаты'),
                ],
              ),
            ),
          ],
        ),
        const SizedBox(height: 12),
        Row(
          children: [
            Flexible(
              child: Text(
                name,
                style: AppTypography.serifSectionTitle,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
              ),
            ),
            if (isAdmin) ...[
              const SizedBox(width: 8),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                decoration: BoxDecoration(
                  color: AppColors.terracotta.withOpacity(0.1),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Text(
                  'Автор клуба',
                  style: AppTypography.caption.copyWith(
                    color: AppColors.terracotta,
                  ),
                ),
              ),
            ],
          ],
        ),
        if (bio.isNotEmpty) ...[
          const SizedBox(height: 6),
          Text(bio, style: AppTypography.body),
        ],
      ],
    );
  }
}

class _Counter extends StatelessWidget {
  const _Counter({required this.value, required this.label, this.onTap});

  final int value;
  final String label;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final content = Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Text('$value', style: AppTypography.sectionHeader),
        const SizedBox(height: 2),
        Text(label, style: AppTypography.caption),
      ],
    );
    if (onTap == null) return content;
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(8),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
        child: content,
      ),
    );
  }
}

class _Initial extends StatelessWidget {
  const _Initial({required this.name});

  final String name;

  @override
  Widget build(BuildContext context) {
    return Container(
      color: AppColors.surfaceMedium,
      alignment: Alignment.center,
      child: Text(
        name.isNotEmpty ? name.characters.first.toUpperCase() : '?',
        style: AppTypography.serifSectionTitle,
      ),
    );
  }
}

class _QuoteTile extends StatelessWidget {
  const _QuoteTile({required this.quote});

  final PublicQuote quote;

  @override
  Widget build(BuildContext context) {
    final source = [
      if (quote.author != null && quote.author!.isNotEmpty) quote.author!,
      if (quote.bookTitle != null && quote.bookTitle!.isNotEmpty)
        '«${quote.bookTitle!}»',
    ].join(', ');
    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AppColors.cardBackground,
        borderRadius: BorderRadius.circular(AppSpacing.radiusCard),
        border: Border.all(color: AppColors.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(quote.text, style: AppTypography.body),
          if (source.isNotEmpty) ...[
            const SizedBox(height: 6),
            Text(source, style: AppTypography.caption),
          ],
        ],
      ),
    );
  }
}

class _Message extends StatelessWidget {
  const _Message({
    required this.icon,
    required this.text,
    this.actionLabel,
    this.onAction,
  });

  final IconData icon;
  final String text;
  final String? actionLabel;
  final VoidCallback? onAction;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(32),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 48, color: AppColors.textTertiary),
            const SizedBox(height: 12),
            Text(text, style: AppTypography.bodyMedium, textAlign: TextAlign.center),
            if (actionLabel != null && onAction != null) ...[
              const SizedBox(height: 8),
              TextButton(
                onPressed: onAction,
                child: Text(
                  actionLabel!,
                  style: AppTypography.bodyMedium.copyWith(
                    color: AppColors.terracotta,
                  ),
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

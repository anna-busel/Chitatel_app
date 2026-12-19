import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/constants/app_spacing.dart';
import '../../../core/network/network_error.dart';
import '../../../core/router/routes.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/book_cover_image.dart';
import '../../../shared/widgets/fit_or_scroll.dart';
import '../../../shared/widgets/report_sheet.dart';
import '../../club/services/club_api_service.dart';
import '../../feed/widgets/profile_photos.dart';
import '../../shelf/providers/shelf_provider.dart';
import '../../shelf/widgets/shelf_section.dart';
import '../providers/friends_provider.dart';
import '../services/social_service.dart';
import 'friends_screen.dart';

/// Профиль участницы (UPDATES-PLAN F5/F6, 30.11.2026; новый вид 05.12.2026;
/// подписки, как в Instagram, вместо друзей — 19.12.2026).
///
/// Аватар, счётчики «подписчики · подписки · прочитала», имя, строка
/// «Город · В клубе с …», серия, «о себе», до трёх подписчиков, кнопка
/// «Подписаться» / «Подписаться в ответ» / «Вы подписаны» и публичные цитаты
/// с обложками книг каталога. Меню «⋮»: отписаться, убрать из подписчиков,
/// пожаловаться, заблокировать (Apple 1.2 / Google UGC). Анну (автора клуба)
/// заблокировать нельзя — пункт скрыт, жалоба остаётся. Подписки меняются —
/// профиль перечитывается сам (socialRevisionProvider).
/// Открывается из чата, списка участниц клуба, ленты, отзывов, уведомлений
/// о подписке, списков подписчиков и из своего профиля («Как меня видят»).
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
  final _quotesKey = GlobalKey();

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    if (!mounted) return;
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
      // Своя полка: экран добавления и шторка меняют общее состояние.
      if (p.isMe) ref.read(shelfProvider.notifier).load();
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        // Уже показанный профиль не прячем из-за сбоя тихого обновления.
        _notFound = ClubApiService.errorCodeFromException(e) == 'NOT_FOUND';
        _failed = !_notFound && _profile == null;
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

  /// Действие с подпиской. Числа на вкладке «Профиль», списки и этот
  /// профиль перечитываются через followsProvider.changed().
  Future<void> _run(Future<void> Function() action, String fail) async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      await action();
    } catch (e) {
      if (mounted) {
        final code = ClubApiService.errorCodeFromException(e);
        final text = switch (code) {
          'TOO_MANY_REQUESTS' => 'Слишком много подписок за сегодня. Попробуйте завтра',
          _ => userMessageFor(e, fallback: fail),
        };
        _snack(text, error: true);
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
        await _load();
      }
    }
  }

  FollowsNotifier get _follows => ref.read(followsProvider.notifier);

  Future<void> _follow(PublicProfile p) =>
      _run(() => _follows.follow(p.id), 'Не удалось подписаться');

  Future<void> _unfollow(PublicProfile p) async {
    if (await _confirm('Отписаться от ${p.name}?', 'Отписаться')) {
      await _run(() => _follows.unfollow(p.id), 'Не удалось отписаться');
    }
  }

  Future<void> _removeFollower(PublicProfile p) async {
    if (await _confirm('Убрать ${p.name} из подписчиков?', 'Убрать')) {
      await _run(() => _follows.removeFollower(p.id), 'Не удалось убрать');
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
      onBlocked: _afterBlock,
    );
  }

  Future<void> _block(PublicProfile p) async {
    await confirmAndBlockAuthor(
      context,
      ref,
      userId: p.id,
      name: p.name,
      onBlocked: _afterBlock,
    );
  }

  void _afterBlock() {
    // Блокировка снимает подписки в обе стороны — обновляем числа и уходим.
    ref.read(followsProvider.notifier).changed();
    if (mounted) Navigator.of(context).maybePop();
  }

  /// Меню «⋮»: подписка, жалоба, блокировка.
  Future<void> _openMenu(PublicProfile p) async {
    final choice = await showModalBottomSheet<String>(
      context: context,
      backgroundColor: AppColors.background,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
      ),
      builder: (ctx) => SafeArea(
        child: SheetScroll(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(8, 12, 8, 8),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                if (p.iFollow)
                  _MenuTile(
                    icon: Icons.person_remove_outlined,
                    label: 'Отписаться',
                    onTap: () => Navigator.of(ctx).pop('unfollow'),
                  ),
                if (p.followsMe)
                  _MenuTile(
                    icon: Icons.person_off_outlined,
                    label: 'Убрать из подписчиков',
                    onTap: () => Navigator.of(ctx).pop('remove'),
                  ),
                _MenuTile(
                  icon: Icons.flag_outlined,
                  label: 'Пожаловаться',
                  onTap: () => Navigator.of(ctx).pop('report'),
                ),
                if (!p.isAdmin)
                  _MenuTile(
                    icon: Icons.block,
                    label: 'Заблокировать',
                    color: AppColors.error,
                    onTap: () => Navigator.of(ctx).pop('block'),
                  ),
              ],
            ),
          ),
        ),
      ),
    );
    if (!mounted || choice == null) return;
    switch (choice) {
      case 'unfollow':
        await _unfollow(p);
      case 'remove':
        await _removeFollower(p);
      case 'report':
        await _report(p);
      case 'block':
        await _block(p);
    }
  }

  @override
  Widget build(BuildContext context) {
    // Подписки поменялись где угодно (здесь, в списке, событие сервера) —
    // перечитываем профиль: кнопку, числа, ряд аватаров.
    ref.listen<int>(socialRevisionProvider, (_, __) {
      if (mounted && !_busy) _load();
    });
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
              tooltip: 'Ещё',
              icon: const Icon(Icons.more_vert, color: AppColors.textPrimary),
              onPressed: () => _openMenu(p),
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
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(
          AppSpacing.screenPadding,
          8,
          AppSpacing.screenPadding,
          32,
        ),
        children: [
          ProfileHeaderBlock(
            profile: p,
            onFollowersTap: () => context.push(Routes.userFollows(p.id)),
            onFollowingTap: () =>
                context.push(Routes.userFollows(p.id, following: true)),
          ),
          const SizedBox(height: 16),
          _actionButton(p),
          const SizedBox(height: 18),
          // Полка (G4, 13.12.2026): своя — с добавлением и шторкой,
          // чужая — просмотр и жалоба на фото.
          const SocialSectionLabel('Полка'),
          if (p.isMe)
            ShelfSection(
              items: ref.watch(shelfProvider).loaded
                  ? ref.watch(shelfProvider).items
                  : p.shelf,
              editable: true,
            )
          else
            ShelfSection(
              items: p.shelf,
              editable: false,
              ownerId: p.id,
              ownerName: p.name,
            ),
          const SizedBox(height: 18),
          // Фото из ленты (H, 18.12.2026): история уходит с Главной через
          // сутки, а в профиле остаётся.
          const SocialSectionLabel('Фото'),
          ProfilePhotosSection(userId: p.id, isMe: p.isMe),
          const SizedBox(height: 18),
          SocialSectionLabel('Цитаты', key: _quotesKey),
          if (p.quotes.isEmpty)
            Text(
              p.isMe
                  ? 'Здесь появятся цитаты, у которых вы включите «Показывать в профиле» в дневнике'
                  : 'Пока нет открытых цитат',
              style: AppTypography.caption.copyWith(
                color: AppColors.textSecondary,
              ),
            )
          else
            ...p.quotes.map((q) => _QuoteTile(quote: q)),
        ],
      ),
    );
  }

  Widget _actionButton(PublicProfile p) {
    if (p.isMe) {
      return SocialButton(
        label: 'Редактировать профиль',
        filled: false,
        // 06.12.2026: вернулись из редактирования — перечитать профиль
        // (город, «о себе», фото сразу видны).
        onTap: () async {
          await context.push(Routes.editProfile);
          if (mounted) _load();
        },
      );
    }
    // Как в Instagram: «Подписаться» (или «Подписаться в ответ», если она
    // подписана на меня); «Вы подписаны» — нажатие спрашивает, отписаться ли.
    return FollowButton(
      iFollow: p.iFollow,
      followsMe: p.followsMe,
      onTap: _busy ? null : () => p.iFollow ? _unfollow(p) : _follow(p),
    );
  }
}

class _MenuTile extends StatelessWidget {
  const _MenuTile({
    required this.icon,
    required this.label,
    required this.onTap,
    this.color = AppColors.textPrimary,
  });

  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return ListTile(
      leading: Icon(icon, color: color),
      title: Text(label, style: AppTypography.bodyLarge.copyWith(color: color)),
      onTap: onTap,
    );
  }
}

/// Шапка профиля: аватар, счётчики «подписчики · подписки · прочитала»,
/// имя, «Автор клуба», строка «Город · В клубе с …», серия, «о себе», до
/// трёх подписчиков (19.12.2026, было: друзья).
class ProfileHeaderBlock extends StatelessWidget {
  const ProfileHeaderBlock({
    super.key,
    required this.profile,
    this.onFollowersTap,
    this.onFollowingTap,
  });

  final PublicProfile profile;
  final VoidCallback? onFollowersTap;
  final VoidCallback? onFollowingTap;

  @override
  Widget build(BuildContext context) {
    final p = profile;
    final meta = p.metaLine;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            SocialAvatar(name: p.name, avatarUrl: p.avatarUrl, size: 88),
            const SizedBox(width: 16),
            Expanded(
              child: Row(
                children: [
                  // 19.12.2026: как в Instagram — подписчики и подписки;
                  // серия — строкой под именем (четыре числа не влезают).
                  Expanded(
                    child: _Counter(
                      value: p.followersCount,
                      label: _plural(p.followersCount, 'подписчик', 'подписчика', 'подписчиков'),
                      onTap: onFollowersTap,
                    ),
                  ),
                  Expanded(
                    child: _Counter(
                      value: p.followingCount,
                      label: _plural(p.followingCount, 'подписка', 'подписки', 'подписок'),
                      onTap: onFollowingTap,
                    ),
                  ),
                  Expanded(
                    child: _Counter(
                      value: p.readCount,
                      label: 'прочитала',
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
        const SizedBox(height: 14),
        Wrap(
          crossAxisAlignment: WrapCrossAlignment.center,
          spacing: 8,
          runSpacing: 4,
          children: [
            Text(
              p.name,
              style: AppTypography.serifSectionTitle.copyWith(fontSize: 26),
            ),
            if (p.isAdmin)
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
        ),
        if (meta.isNotEmpty) ...[
          const SizedBox(height: 4),
          Text(
            meta,
            style: AppTypography.caption.copyWith(color: AppColors.textMetadata),
          ),
        ],
        // Серия (I6, 13.12.2026): с 19.12.2026 — строкой, не счётчиком.
        if (p.streakCurrent > 0 || p.isMe) ...[
          const SizedBox(height: 6),
          _StreakLine(
            days: p.streakCurrent,
            label: _plural(p.streakCurrent, 'день серии', 'дня серии', 'дней серии'),
            onTap: p.isMe ? () => context.push(Routes.streak) : null,
          ),
        ],
        if (p.bio.isNotEmpty) ...[
          const SizedBox(height: 10),
          Text(p.bio, style: AppTypography.bodyLarge.copyWith(height: 1.45)),
        ],
        if (p.followersPreview.isNotEmpty) ...[
          const SizedBox(height: 12),
          _FollowersPreview(
            people: p.followersPreview,
            total: p.followersCount,
            onTap: onFollowersTap,
          ),
        ],
      ],
    );
  }

  static String _plural(int n, String one, String few, String many) {
    final m10 = n % 10;
    final m100 = n % 100;
    if (m10 == 1 && m100 != 11) return one;
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
    return many;
  }
}

/// Серия дней чтения строкой: огонёк и «12 дней серии». Своя — ведёт на
/// экран серии.
class _StreakLine extends StatelessWidget {
  const _StreakLine({required this.days, required this.label, this.onTap});

  final int days;
  final String label;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final row = Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        const Icon(
          Icons.local_fire_department,
          size: 18,
          color: AppColors.terracotta,
        ),
        const SizedBox(width: 4),
        Flexible(
          child: Text(
            '$days $label',
            style: AppTypography.caption.copyWith(
              color: AppColors.textPrimary,
              fontWeight: FontWeight.w600,
            ),
          ),
        ),
      ],
    );
    if (onTap == null) return row;
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(8),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 2),
        child: row,
      ),
    );
  }
}

/// «Подписчики: Анна, Ольга и ещё 3» с аватарами внахлёст (как в Instagram).
class _FollowersPreview extends StatelessWidget {
  const _FollowersPreview({
    required this.people,
    required this.total,
    this.onTap,
  });

  final List<SocialPerson> people;
  final int total;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final names = people.take(2).map((p) => p.name).where((n) => n.isNotEmpty).toList();
    final rest = total - names.length;
    final avatars = people.take(3).toList();
    final row = Row(
      children: [
        SizedBox(
          width: 28.0 + (avatars.length - 1) * 18,
          height: 28,
          child: Stack(
            children: [
              for (var i = 0; i < avatars.length; i++)
                Positioned(
                  left: i * 18.0,
                  child: SocialAvatar(
                    name: avatars[i].name,
                    avatarUrl: avatars[i].avatarUrl,
                    size: 24,
                    border: AppColors.background,
                  ),
                ),
            ],
          ),
        ),
        const SizedBox(width: 8),
        Expanded(
          child: Text.rich(
            TextSpan(
              style: AppTypography.caption.copyWith(color: AppColors.textSecondary),
              children: [
                const TextSpan(text: 'Подписчики: '),
                TextSpan(
                  text: names.join(', '),
                  style: const TextStyle(
                    color: AppColors.textPrimary,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                if (rest > 0) TextSpan(text: ' и ещё $rest'),
              ],
            ),
          ),
        ),
      ],
    );
    if (onTap == null) return row;
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(8),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 4),
        child: row,
      ),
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
        Text('$value', style: AppTypography.screenTitle),
        const SizedBox(height: 2),
        Text(
          label,
          style: AppTypography.caption.copyWith(color: AppColors.textSecondary),
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
        ),
      ],
    );
    if (onTap == null) return content;
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(8),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 4),
        child: content,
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
    final cover = quote.cover;
    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AppColors.cardBackground,
        borderRadius: BorderRadius.circular(AppSpacing.radiusCard),
        border: Border.all(color: AppColors.border),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (cover != null) ...[
            BookCoverImage(
              imageUrl: cover.imageUrl,
              gradientColors: cover.gradientColors,
              label: cover.label,
              width: 44,
              height: 64,
              borderRadius: 6,
            ),
            const SizedBox(width: 12),
          ],
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  '“',
                  style: AppTypography.serifQuote.copyWith(
                    fontSize: 28,
                    height: 0.9,
                    color: AppColors.terracotta,
                  ),
                  textScaler: TextScaler.noScaling,
                ),
                Text(
                  quote.text,
                  style: AppTypography.serifQuote.copyWith(
                    fontSize: 15,
                    fontWeight: FontWeight.w500,
                    height: 1.45,
                  ),
                ),
                if (source.isNotEmpty) ...[
                  const SizedBox(height: 8),
                  Text(
                    source,
                    style: AppTypography.small.copyWith(
                      color: AppColors.textMetadata,
                    ),
                  ),
                ],
              ],
            ),
          ),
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

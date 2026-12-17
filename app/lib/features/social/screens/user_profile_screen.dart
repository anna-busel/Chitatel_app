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

/// Профиль участницы (UPDATES-PLAN F5/F6, 30.11.2026; новый вид 05.12.2026).
///
/// Аватар, счётчики, имя, строка «Город · В клубе с …», «о себе», до трёх
/// друзей, кнопка дружбы и публичные цитаты с обложками книг каталога.
/// Меню «⋮»: удалить из друзей / отозвать заявку, пожаловаться, заблокировать
/// (Apple 1.2 / Google UGC). Анну (автора клуба) заблокировать нельзя —
/// пункт скрыт, жалоба остаётся. Дружба меняется — профиль перечитывается
/// сам (socialRevisionProvider).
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

  /// Действие с дружбой. Список друзей, вкладка «Профиль» и этот профиль
  /// перечитываются через friendsProvider.changed().
  Future<void> _run(Future<void> Function() action, String fail) async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      await action();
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
      if (mounted) {
        setState(() => _busy = false);
        await _load();
      }
    }
  }

  FriendsNotifier get _friends => ref.read(friendsProvider.notifier);

  Future<void> _send(PublicProfile p) => _run(() async {
        final status = await _friends.send(p.id);
        if (mounted) {
          _snack(status == 'accepted' ? 'Вы теперь друзья' : 'Заявка отправлена');
        }
      }, 'Не удалось отправить заявку');

  Future<void> _withdraw(PublicProfile p) async {
    if (await _confirm('Отозвать заявку?', 'Отозвать')) {
      await _run(() => _friends.remove(p.id), 'Не удалось отозвать заявку');
    }
  }

  Future<void> _unfriend(PublicProfile p) async {
    if (await _confirm('Удалить ${p.name} из друзей?', 'Удалить')) {
      await _run(() => _friends.remove(p.id), 'Не удалось удалить из друзей');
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
    // Блокировка рвёт дружбу на сервере — обновляем списки и уходим.
    ref.read(friendsProvider.notifier).changed();
    if (mounted) Navigator.of(context).maybePop();
  }

  /// Меню «⋮»: дружба, жалоба, блокировка.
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
                if (p.friendshipStatus == 'friends')
                  _MenuTile(
                    icon: Icons.person_remove_outlined,
                    label: 'Удалить из друзей',
                    onTap: () => Navigator.of(ctx).pop('unfriend'),
                  ),
                if (p.friendshipStatus == 'outgoing')
                  _MenuTile(
                    icon: Icons.undo,
                    label: 'Отозвать заявку',
                    onTap: () => Navigator.of(ctx).pop('withdraw'),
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
      case 'unfriend':
        await _unfriend(p);
      case 'withdraw':
        await _withdraw(p);
      case 'report':
        await _report(p);
      case 'block':
        await _block(p);
    }
  }

  void _scrollToQuotes() {
    final ctx = _quotesKey.currentContext;
    if (ctx != null) {
      Scrollable.ensureVisible(
        ctx,
        duration: const Duration(milliseconds: 300),
        curve: Curves.easeOut,
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    // Дружба поменялась где угодно (здесь, в списке, событие сервера) —
    // перечитываем профиль: статус, число друзей, ряд аватаров.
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
            onFriendsTap: p.isMe ? () => context.push(Routes.friends) : null,
            onQuotesTap: p.quotes.isEmpty ? null : _scrollToQuotes,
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
    if (p.friendshipStatus == 'incoming' && p.requestId != null) {
      final accept = SocialButton(
        label: 'Принять заявку',
        filled: true,
        onTap: _busy
            ? null
            : () => _run(() => _friends.accept(p.requestId!), 'Не удалось принять заявку'),
      );
      final decline = SocialButton(
        label: 'Отклонить',
        filled: false,
        onTap: _busy
            ? null
            : () => _run(() => _friends.decline(p.requestId!), 'Не удалось отклонить заявку'),
      );
      if (AppTextScale.isLarge(context)) {
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [accept, const SizedBox(height: 10), decline],
        );
      }
      return Row(
        children: [
          Expanded(child: accept),
          const SizedBox(width: 10),
          Expanded(child: decline),
        ],
      );
    }
    switch (p.friendshipStatus) {
      case 'friends':
        // Только статус; удалить — в меню «⋮», чтобы не нажать случайно.
        return Align(
          alignment: Alignment.centerLeft,
          child: SocialButton(
            label: 'Вы друзья',
            filled: false,
            icon: const Icon(Icons.check, size: 18, color: AppColors.success),
            onTap: _busy ? null : () => _openMenu(p),
          ),
        );
      case 'outgoing':
        return Align(
          alignment: Alignment.centerLeft,
          child: SocialButton(
            label: 'Заявка отправлена',
            filled: false,
            icon: const Icon(Icons.schedule, size: 18, color: AppColors.textSecondary),
            onTap: _busy ? null : () => _withdraw(p),
          ),
        );
      default:
        return SocialButton(
          label: 'Добавить в друзья',
          filled: true,
          icon: const Icon(Icons.person_add_alt_1, size: 18, color: Colors.white),
          onTap: _busy ? null : () => _send(p),
        );
    }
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

/// Шапка профиля: аватар, счётчики, имя, «Автор клуба», строка «Город ·
/// В клубе с …», «о себе», до трёх друзей.
class ProfileHeaderBlock extends StatelessWidget {
  const ProfileHeaderBlock({
    super.key,
    required this.profile,
    this.onFriendsTap,
    this.onQuotesTap,
  });

  final PublicProfile profile;
  final VoidCallback? onFriendsTap;
  final VoidCallback? onQuotesTap;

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
                  Expanded(
                    child: _Counter(
                      value: p.friendsCount,
                      label: _plural(p.friendsCount, 'друг', 'друга', 'друзей'),
                      onTap: onFriendsTap,
                    ),
                  ),
                  Expanded(
                    child: _Counter(
                      value: p.readCount,
                      label: 'прочитала',
                    ),
                  ),
                  // F6: счётчики «Друзья · Прочитала · серия» (I6, 13.12.2026);
                  // цитаты — своим разделом ниже.
                  Expanded(
                    child: _Counter(
                      value: p.streakCurrent,
                      label: _plural(p.streakCurrent, 'день серии', 'дня серии', 'дней серии'),
                      onTap: p.isMe ? () => context.push(Routes.streak) : null,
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
        if (p.bio.isNotEmpty) ...[
          const SizedBox(height: 10),
          Text(p.bio, style: AppTypography.bodyLarge.copyWith(height: 1.45)),
        ],
        if (p.friendsPreview.isNotEmpty) ...[
          const SizedBox(height: 12),
          _FriendsPreview(
            people: p.friendsPreview,
            total: p.friendsCount,
            onTap: onFriendsTap,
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

/// «Друзья: Анна, Ольга и ещё 3» с аватарами внахлёст (как в Instagram).
class _FriendsPreview extends StatelessWidget {
  const _FriendsPreview({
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
                const TextSpan(text: 'Друзья: '),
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

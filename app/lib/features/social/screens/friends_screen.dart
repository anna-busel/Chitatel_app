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
import '../../club/services/club_api_service.dart';
import '../../profile/providers/profile_provider.dart';
import '../providers/friends_provider.dart';
import '../services/social_service.dart';

/// «Подписчики» и «Подписки» участницы — две вкладки, как в Instagram
/// (19.12.2026, вместо экрана «Друзья» с заявками).
///
/// Открывается из профиля: нажатие на число подписчиков или подписок, на
/// строку «Подписчики: …» и на карточку на вкладке «Профиль». У каждой
/// участницы в списке — кнопка «Подписаться» («Подписаться в ответ», если она
/// подписана на меня) или «Вы подписаны» (нажатие — отписаться). В своих
/// подписчиках можно убрать участницу (крестик). Списки перечитываются сами,
/// когда подписки меняются (socialRevisionProvider).
class FollowListScreen extends ConsumerStatefulWidget {
  const FollowListScreen({
    super.key,
    required this.userId,
    this.initialFollowing = false,
  });

  final String userId;

  /// Открыть сразу вкладку «Подписки».
  final bool initialFollowing;

  @override
  ConsumerState<FollowListScreen> createState() => _FollowListScreenState();
}

class _FollowListScreenState extends ConsumerState<FollowListScreen> {
  @override
  Widget build(BuildContext context) {
    return DefaultTabController(
      length: 2,
      initialIndex: widget.initialFollowing ? 1 : 0,
      child: Scaffold(
        backgroundColor: AppColors.background,
        appBar: AppBar(
          backgroundColor: AppColors.background,
          elevation: 0,
          leading: IconButton(
            icon: const Icon(Icons.arrow_back, color: AppColors.textPrimary),
            onPressed: () => Navigator.of(context).maybePop(),
          ),
          title: Text('Подписки', style: AppTypography.screenTitle),
          bottom: TabBar(
            labelColor: AppColors.textPrimary,
            unselectedLabelColor: AppColors.textSecondary,
            labelStyle: AppTypography.bodyLargeMedium.copyWith(
              fontWeight: FontWeight.w700,
            ),
            unselectedLabelStyle: AppTypography.bodyLargeMedium,
            indicatorColor: AppColors.terracotta,
            tabs: const [Tab(text: 'Подписчики'), Tab(text: 'Подписки')],
          ),
        ),
        body: SafeArea(
          child: TabBarView(
            children: [
              _FollowList(userId: widget.userId, following: false),
              _FollowList(userId: widget.userId, following: true),
            ],
          ),
        ),
      ),
    );
  }
}

/// Один список (подписчики или подписки) с подгрузкой по 50.
class _FollowList extends ConsumerStatefulWidget {
  const _FollowList({required this.userId, required this.following});

  final String userId;
  final bool following;

  @override
  ConsumerState<_FollowList> createState() => _FollowListState();
}

class _FollowListState extends ConsumerState<_FollowList>
    with AutomaticKeepAliveClientMixin {
  final _scroll = ScrollController();
  final Set<String> _busy = {};
  List<SocialPerson> _people = const [];
  String? _cursor;
  bool _loading = true;
  bool _loadingMore = false;
  bool _failed = false;
  bool _notFound = false;
  bool _isMine = false;

  @override
  bool get wantKeepAlive => true;

  @override
  void initState() {
    super.initState();
    _scroll.addListener(() {
      if (_scroll.position.extentAfter < 400) _more();
    });
    _load();
  }

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  SocialService get _social => ref.read(socialServiceProvider);

  Future<void> _load() async {
    try {
      final page = await _social.fetchFollowList(
        widget.userId,
        following: widget.following,
      );
      if (!mounted) return;
      setState(() {
        _people = page.people;
        _cursor = page.nextCursor;
        _loading = false;
        _failed = false;
        _notFound = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _notFound = ClubApiService.errorCodeFromException(e) == 'NOT_FOUND';
        _failed = !_notFound && _people.isEmpty;
      });
    }
  }

  Future<void> _more() async {
    final cursor = _cursor;
    if (cursor == null || _loadingMore || _loading) return;
    setState(() => _loadingMore = true);
    try {
      final page = await _social.fetchFollowList(
        widget.userId,
        following: widget.following,
        cursor: cursor,
      );
      if (!mounted) return;
      final have = _people.map((p) => p.id).toSet();
      setState(() {
        _people = [..._people, ...page.people.where((p) => !have.contains(p.id))];
        _cursor = page.nextCursor;
      });
    } catch (_) {
      // Следующая прокрутка попробует снова.
    } finally {
      if (mounted) setState(() => _loadingMore = false);
    }
  }

  void _replace(String id, SocialPerson Function(SocialPerson) change) {
    setState(() {
      _people = [for (final p in _people) p.id == id ? change(p) : p];
    });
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

  Future<void> _act(
    SocialPerson p,
    Future<FollowState> Function() action,
    String fail,
  ) async {
    if (_busy.contains(p.id)) return;
    setState(() => _busy.add(p.id));
    try {
      final st = await action();
      if (mounted) {
        _replace(p.id, (x) => x.copyWith(iFollow: st.iFollow, followsMe: st.followsMe));
      }
    } catch (e) {
      if (mounted) {
        final code = ClubApiService.errorCodeFromException(e);
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(
          content: Text(code == 'TOO_MANY_REQUESTS'
              ? 'Слишком много подписок за сегодня. Попробуйте завтра'
              : userMessageFor(e, fallback: fail)),
          backgroundColor: AppColors.error,
        ));
      }
    } finally {
      if (mounted) setState(() => _busy.remove(p.id));
    }
  }

  Future<void> _toggle(SocialPerson p) async {
    final n = ref.read(followsProvider.notifier);
    if (p.iFollow) {
      if (await _confirm('Отписаться от ${p.name}?', 'Отписаться')) {
        await _act(p, () => n.unfollow(p.id), 'Не удалось отписаться');
      }
    } else {
      await _act(p, () => n.follow(p.id), 'Не удалось подписаться');
    }
  }

  Future<void> _removeFollower(SocialPerson p) async {
    if (!await _confirm('Убрать ${p.name} из подписчиков?', 'Убрать')) return;
    final n = ref.read(followsProvider.notifier);
    await _act(p, () => n.removeFollower(p.id), 'Не удалось убрать');
    if (mounted) setState(() => _people = _people.where((x) => x.id != p.id).toList());
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    // Подписки поменялись (здесь, в профиле, событие сервера) — перечитать.
    ref.listen<int>(socialRevisionProvider, (_, __) {
      if (mounted && _busy.isEmpty) _load();
    });
    _isMine = ref.watch(myUserIdProvider) == widget.userId;
    if (_loading) {
      return const Center(
        child: CircularProgressIndicator(
          color: AppColors.terracotta,
          strokeWidth: 2.5,
        ),
      );
    }
    if (_notFound) {
      return Center(
        child: Text('Список недоступен', style: AppTypography.bodyMedium),
      );
    }
    if (_failed) {
      return Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text('Не удалось загрузить список', style: AppTypography.bodyMedium),
            const SizedBox(height: 8),
            TextButton(
              onPressed: () {
                setState(() => _loading = true);
                _load();
              },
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
      onRefresh: _load,
      child: ListView(
        controller: _scroll,
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(
          AppSpacing.screenPadding,
          8,
          AppSpacing.screenPadding,
          32,
        ),
        children: [
          if (_people.isEmpty) ..._empty(context),
          for (final p in _people)
            _PersonRow(
              person: p,
              busy: _busy.contains(p.id),
              onOpen: () => context.push(Routes.userProfile(p.id)),
              onToggle: () => _toggle(p),
              onRemove: _isMine && !widget.following ? () => _removeFollower(p) : null,
            ),
          if (_loadingMore)
            const Padding(
              padding: EdgeInsets.all(16),
              child: Center(
                child: CircularProgressIndicator(
                  color: AppColors.terracotta,
                  strokeWidth: 2,
                ),
              ),
            ),
        ],
      ),
    );
  }

  List<Widget> _empty(BuildContext context) {
    final String title;
    final String? hint;
    if (_isMine) {
      title = widget.following ? 'Вы ещё ни на кого не подписаны' : 'Пока нет подписчиков';
      hint = widget.following
          ? 'Откройте профиль участницы — нажмите на её аватар в чате клуба или в ленте — и подпишитесь'
          : 'Когда кто-то подпишется на вас, она появится здесь';
    } else {
      title = widget.following ? 'Пока ни на кого не подписана' : 'Пока нет подписчиков';
      hint = null;
    }
    return [
      const SizedBox(height: 24),
      const Icon(Icons.people_outline, size: 44, color: AppColors.textTertiary),
      const SizedBox(height: 10),
      Text(title, style: AppTypography.bodyMedium, textAlign: TextAlign.center),
      if (hint != null) ...[
        const SizedBox(height: 4),
        Text(hint, style: AppTypography.caption, textAlign: TextAlign.center),
      ],
      const SizedBox(height: 20),
      if (_isMine && widget.following)
        _FindMembersCard(onTap: () => context.go(Routes.club)),
    ];
  }
}

/// Мой id (из профиля) — понять, что список свой.
final myUserIdProvider = Provider<String?>((ref) {
  return ref.watch(profileProvider).valueOrNull?.id;
});

/// Строка списка: аватар, имя, кнопка подписки, в своих подписчиках —
/// крестик «убрать». С крупным шрифтом кнопка уходит под имя.
class _PersonRow extends StatelessWidget {
  const _PersonRow({
    required this.person,
    required this.busy,
    required this.onOpen,
    required this.onToggle,
    this.onRemove,
  });

  final SocialPerson person;
  final bool busy;
  final VoidCallback onOpen;
  final VoidCallback onToggle;
  final VoidCallback? onRemove;

  @override
  Widget build(BuildContext context) {
    final p = person;
    final button = p.isMe
        ? null
        : FollowButton(
            iFollow: p.iFollow,
            followsMe: p.followsMe,
            compact: true,
            onTap: busy ? null : onToggle,
          );
    final large = AppTextScale.isLarge(context);
    final name = Text(
      p.name,
      style: AppTypography.bodyLargeMedium,
      maxLines: large ? 2 : 1,
      overflow: TextOverflow.ellipsis,
    );
    return InkWell(
      onTap: onOpen,
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: 10),
        decoration: const BoxDecoration(
          border: Border(bottom: BorderSide(color: AppColors.surfaceMedium)),
        ),
        child: Row(
          crossAxisAlignment: large ? CrossAxisAlignment.start : CrossAxisAlignment.center,
          children: [
            SocialAvatar(name: p.name, avatarUrl: p.avatarUrl),
            const SizedBox(width: 12),
            Expanded(
              child: large && button != null
                  ? Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        name,
                        const SizedBox(height: 8),
                        button,
                      ],
                    )
                  : name,
            ),
            if (!large && button != null) ...[
              const SizedBox(width: 8),
              button,
            ],
            if (onRemove != null)
              IconButton(
                tooltip: 'Убрать из подписчиков',
                icon: const Icon(Icons.close, size: 20, color: AppColors.textSecondary),
                onPressed: busy ? null : onRemove,
              ),
          ],
        ),
      ),
    );
  }
}

/// Кнопка подписки, как в Instagram: «Подписаться» (залитая),
/// «Подписаться в ответ», если она подписана на меня, «Вы подписаны»
/// (с рамкой). compact — узкая, для строки списка.
class FollowButton extends StatelessWidget {
  const FollowButton({
    super.key,
    required this.iFollow,
    required this.followsMe,
    required this.onTap,
    this.compact = false,
  });

  final bool iFollow;
  final bool followsMe;
  final VoidCallback? onTap;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final label = iFollow
        ? 'Вы подписаны'
        : (followsMe ? 'Подписаться в ответ' : 'Подписаться');
    if (!compact) {
      return SocialButton(
        label: label,
        filled: !iFollow,
        icon: iFollow
            ? const Icon(Icons.check, size: 18, color: AppColors.success)
            : null,
        onTap: onTap,
      );
    }
    final style = AppTypography.bodyMedium.copyWith(
      fontSize: 14,
      fontWeight: FontWeight.w700,
      color: iFollow ? AppColors.textPrimary : Colors.white,
    );
    final shape = RoundedRectangleBorder(
      borderRadius: BorderRadius.circular(AppSpacing.radiusButton),
    );
    const pad = EdgeInsets.symmetric(horizontal: 12, vertical: 6);
    final text = Text(label, style: style, textAlign: TextAlign.center);
    if (iFollow) {
      return OutlinedButton(
        onPressed: onTap,
        style: OutlinedButton.styleFrom(
          backgroundColor: AppColors.cardBackground,
          side: const BorderSide(color: AppColors.border),
          minimumSize: const Size(0, 36),
          padding: pad,
          shape: shape,
        ),
        child: text,
      );
    }
    return FilledButton(
      onPressed: onTap,
      style: FilledButton.styleFrom(
        backgroundColor: AppColors.terracotta,
        minimumSize: const Size(0, 36),
        padding: pad,
        shape: shape,
      ),
      child: text,
    );
  }
}

/// Мелкий серый заголовок раздела: «ПОЛКА», «ЦИТАТЫ».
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

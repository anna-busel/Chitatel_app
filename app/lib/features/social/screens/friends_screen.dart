import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/network/network_error.dart';
import '../../../core/router/routes.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../services/social_service.dart';

/// «Друзья» (UPDATES-PLAN F6, 30.11.2026): входящие заявки сверху
/// («Принять» / «Отклонить»), ниже список друзей. Тап → профиль участницы.
class FriendsScreen extends ConsumerStatefulWidget {
  const FriendsScreen({super.key});

  @override
  ConsumerState<FriendsScreen> createState() => _FriendsScreenState();
}

class _FriendsScreenState extends ConsumerState<FriendsScreen> {
  List<SocialPerson> _friends = const [];
  List<FriendRequestItem> _requests = const [];
  bool _loading = true;
  bool _failed = false;
  final Set<String> _busy = {};

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final social = ref.read(socialServiceProvider);
      final results = await Future.wait([
        social.fetchFriends(),
        social.fetchRequests(),
      ]);
      if (!mounted) return;
      setState(() {
        _friends = results[0] as List<SocialPerson>;
        _requests = results[1] as List<FriendRequestItem>;
        _loading = false;
        _failed = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _failed = true;
      });
    }
  }

  Future<void> _answer(FriendRequestItem r, bool accept) async {
    if (_busy.contains(r.id)) return;
    setState(() => _busy.add(r.id));
    try {
      final social = ref.read(socialServiceProvider);
      if (accept) {
        await social.accept(r.id);
      } else {
        await social.decline(r.id);
      }
      await _load();
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(
          content: Text(userMessageFor(e, fallback: 'Заявка уже неактуальна')),
          backgroundColor: AppColors.error,
        ));
        await _load();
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
    if (_loading) {
      return const Center(
        child: CircularProgressIndicator(
          color: AppColors.terracotta,
          strokeWidth: 2.5,
        ),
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
    if (_friends.isEmpty && _requests.isEmpty) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(32),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(
                Icons.people_outline,
                size: 48,
                color: AppColors.textTertiary,
              ),
              const SizedBox(height: 12),
              Text(
                'Пока нет друзей',
                style: AppTypography.bodyMedium,
                textAlign: TextAlign.center,
              ),
              const SizedBox(height: 4),
              Text(
                'Откройте профиль участницы в чате клуба или в списке '
                'участниц и нажмите «Добавить в друзья»',
                style: AppTypography.caption,
                textAlign: TextAlign.center,
              ),
            ],
          ),
        ),
      );
    }
    return RefreshIndicator(
      color: AppColors.terracotta,
      onRefresh: _load,
      child: ListView(
        padding: const EdgeInsets.symmetric(vertical: 8),
        children: [
          if (_requests.isNotEmpty) ...[
            _SectionTitle('Заявки · ${_requests.length}'),
            ..._requests.map((r) {
              final busy = _busy.contains(r.id);
              return ListTile(
                onTap: () => _open(r.from),
                leading: _Avatar(person: r.from),
                title: Text(r.from.name, style: AppTypography.body),
                trailing: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    TextButton(
                      onPressed: busy ? null : () => _answer(r, true),
                      child: Text(
                        'Принять',
                        style: AppTypography.bodyMedium.copyWith(
                          color: AppColors.terracotta,
                        ),
                      ),
                    ),
                    TextButton(
                      onPressed: busy ? null : () => _answer(r, false),
                      child: Text(
                        'Отклонить',
                        style: AppTypography.bodyMedium.copyWith(
                          color: AppColors.textSecondary,
                        ),
                      ),
                    ),
                  ],
                ),
              );
            }),
            const SizedBox(height: 8),
          ],
          if (_friends.isNotEmpty) ...[
            _SectionTitle('Друзья · ${_friends.length}'),
            ..._friends.map((f) => ListTile(
                  onTap: () => _open(f),
                  leading: _Avatar(person: f),
                  title: Text(f.name, style: AppTypography.body),
                  trailing: const Icon(
                    Icons.chevron_right,
                    color: AppColors.textSecondary,
                  ),
                )),
          ],
        ],
      ),
    );
  }
}

class _SectionTitle extends StatelessWidget {
  const _SectionTitle(this.text);

  final String text;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
      child: Text(text, style: AppTypography.sectionHeader),
    );
  }
}

class _Avatar extends StatelessWidget {
  const _Avatar({required this.person});

  final SocialPerson person;

  @override
  Widget build(BuildContext context) {
    final url = person.avatarUrl;
    final has = url != null && url.isNotEmpty;
    return CircleAvatar(
      backgroundColor: AppColors.surfaceMedium,
      backgroundImage: has ? NetworkImage(url!) : null,
      child: has
          ? null
          : Text(
              person.name.isNotEmpty
                  ? person.name.characters.first.toUpperCase()
                  : '?',
              style: AppTypography.bodyMedium,
            ),
    );
  }
}

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/constants/store_policy.dart';
import '../../../core/router/routes.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../../../core/network/network_error.dart';
import '../../../shared/widgets/shimmer_loading.dart';
import '../../../shared/widgets/error_view.dart';
import '../../../shared/widgets/no_connection.dart';
import '../../auth/providers/auth_provider.dart';
import '../../diary/widgets/quote_sheet.dart';
import '../../feed/providers/feed_provider.dart';
import '../../feed/widgets/home_feed.dart';
import '../../feed/widgets/stories_row.dart';
import '../../payments/screens/paywall_screen.dart';
import '../../payments/season_window.dart';
import '../providers/home_banners_provider.dart';
import '../providers/home_provider.dart';
import '../widgets/home_header.dart';
import '../widgets/home_carousel.dart';
import '../widgets/continue_listening_card.dart';
import '../widgets/daily_quote_card.dart';
import '../widgets/free_books_section.dart';
import '../widgets/popular_books_section.dart';

/// Главная страница. MASTER 4.9.
///
/// Структура (сверху вниз):
///   Шапка → [Истории] → Клуб месяца [+ баннеры каруселью] → [Полоска сезона] → Мысль дня →
///   Бесплатные разборы → [Продолжить слушать] → Популярные → Лента фото
///
/// Лента фото (UPDATES-PLAN H, 18.12.2026): ряд историй под шапкой и лента
/// карточек внизу — только после входа (H6); гостю внизу приглашение войти.
/// Экран — CustomScrollView: карточки ленты строятся по мере прокрутки, у
/// конца подгружается следующая страница.
///
/// ⚠️ 13.07.2026 — «МОЙ ПРОГРЕСС» ЗАМЕНЁН НА «ПРОДОЛЖИТЬ СЛУШАТЬ».
/// Старая карточка (ProgressCard, Фаза 2) была МЁРТВОЙ: всегда писала «Начните
/// слушать первый разбор» — данных у неё не было вовсе — и вела в каталог.
/// Теперь на её месте компактная строка: обложка последнего начатого разбора,
/// часть, сколько осталось, полоска прогресса и кнопка ▶ — тап продолжает с
/// сохранённой секунды. Ничего не начато → блок не показывается вовсе.
///
/// ⚠️ 24.07.2026 — СИНХРОНИЗАЦИЯ КАРТОЧКИ С ПЛЕЕРОМ. Раньше главная дёргала
/// invalidate(homeProvider) на каждую смену части, чтобы обновить карточку, но
/// это перерисовывало весь экран в шиммер и обгоняло серверное сохранение
/// прогресса (карточка отставала). Теперь синхронизация живёт ВНУТРИ
/// ContinueListeningCard: она сама читает playerUiStateProvider и показывает
/// живую часть/позицию, если играет эта книга. Главной ничего слушать не надо.
///
/// ⚠️ 12.07.2026 (Фаза 6): баннер «Пригласите подругу» УБРАН — реферальной
/// механики нет ни на сервере, ни в профиле, а баннер обещал «месяц клуба
/// в подарок» и вёл на пустой экран.
///
/// Полоска сезона (11.07.2026): статичная, под карточкой клуба, только в фазы
/// анонса и окна покупки. Тексты — season_window.dart. Тап → paywall.
///
/// FAB-карандаш (задача 5.3): открывает шторку «Новая цитата» (4.17). Иконка —
/// `Icons.edit_outlined` (карандаш, как в дневнике). Живёт только на главной
/// и в дневнике — там, где есть текст, который может зацепить.
///
/// Баннеры (UPDATES-PLAN T, 05.11.2026): если в админке есть активные
/// баннеры для этой платформы, карточка клуба становится первой страницей
/// карусели (HomeCarousel). Баннеров нет или сеть упала — как раньше.
///
/// Обновление: pull-to-refresh (invalidate homeProvider и homeBannersProvider).
class HomeScreen extends ConsumerWidget {
  const HomeScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final homeAsync = ref.watch(homeProvider);
    final isAuthed =
        ref.watch(authProvider.select((s) => s.status)) == AuthStatus.authenticated;
    // 16.10.2026: на Android подписку не продаём — плашку сезона
    // (анонс и окно покупки) не показываем (store_policy.dart).
    final seasonText =
        kPurchasesEnabled ? SeasonWindow.clubBannerText() : null;
    // Ошибка баннеров не ломает главную — провайдер отдаёт [] вместо ошибки;
    // при обновлении остаётся прошлый список (valueOrNull), без мигания.
    final banners = ref.watch(homeBannersProvider).valueOrNull ?? const [];

    return Container(
      color: AppColors.background,
      child: Stack(
        children: [
          Column(
            children: [
              const HomeHeader(),
              Expanded(
                child: homeAsync.when(
                  data: (data) => RefreshIndicator(
                    onRefresh: () async {
                      ref.invalidate(homeProvider);
                      ref.invalidate(homeBannersProvider);
                      await Future.wait<Object?>([
                        ref.read(homeProvider.future),
                        ref.read(homeBannersProvider.future),
                        if (isAuthed) ref.read(feedProvider.notifier).refresh(),
                        if (isAuthed) ref.read(storiesProvider.notifier).load(),
                      ]);
                    },
                    color: AppColors.terracotta,
                    child: NotificationListener<ScrollNotification>(
                      onNotification: (n) {
                        if (isAuthed) HomeFeedSliver.loadMoreIfNeeded(ref, n.metrics);
                        return false;
                      },
                      child: CustomScrollView(
                        physics: const AlwaysScrollableScrollPhysics(),
                        slivers: [
                          SliverPadding(
                            padding: const EdgeInsets.only(top: 8),
                            sliver: SliverList(
                              delegate: SliverChildListDelegate([
                                if (isAuthed) ...[
                                  const StoriesRow(),
                                  const SizedBox(height: 8),
                                ],
                                HomeCarousel(
                                  clubBook: data.clubBook,
                                  clubMonthLabel: data.clubMonthLabel,
                                  banners: banners,
                                ),
                                if (seasonText != null) ...[
                                  const SizedBox(height: 10),
                                  _SeasonHomeBanner(
                                    text: seasonText,
                                    onTap: () {
                                      Navigator.of(context).push(
                                        MaterialPageRoute(
                                          builder: (_) => const PaywallScreen(),
                                        ),
                                      );
                                    },
                                  ),
                                ],
                                const SizedBox(height: 20),
                                if (data.dailyQuote != null) ...[
                                  DailyQuoteCard(quote: data.dailyQuote!),
                                  const SizedBox(height: 24),
                                ],
                                FreeBooksSection(books: data.freeBooks),
                                if (data.freeBooks.isNotEmpty) const SizedBox(height: 24),
                                // Сама решает, показываться ли: играющий в плеере
                                // разбор или начатый по данным сервера (отступ внутри).
                                ContinueListeningCard(item: data.continueListening),
                                PopularBooksSection(books: data.popularBooks),
                                if (!isAuthed) ...[
                                  const SizedBox(height: 24),
                                  const HomeFeedGuestCard(),
                                ],
                                const SizedBox(height: 24),
                              ]),
                            ),
                          ),
                          if (isAuthed) const HomeFeedSliver(),
                          // Нижний отступ под FAB — чтобы карандаш не перекрывал
                          // последнюю карточку.
                          const SliverToBoxAdapter(child: SizedBox(height: 96)),
                        ],
                      ),
                    ),
                  ),
                  loading: () => const HomeShimmer(),
                  // Обрыв/отсутствие сети → экран 4.38 (не пустая ошибка).
                  // Первый холодный старт без сети приходит именно сюда.
                  error: (err, _) => isConnectionError(err)
                      ? NoConnection(
                          onRetry: () {
                            ref.invalidate(homeProvider);
                            ref.invalidate(homeBannersProvider);
                          },
                        )
                      : ErrorView(
                          message: 'Не удалось загрузить главную',
                          onRetry: () {
                            ref.invalidate(homeProvider);
                            ref.invalidate(homeBannersProvider);
                          },
                        ),
                ),
              ),
            ],
          ),

          // FAB «Новая цитата» (карандаш). Показывается только когда главная
          // загрузилась — на шиммере и экране ошибки он бессмыслен.
          if (homeAsync.hasValue)
            Positioned(
              right: 20,
              bottom: 20,
              child: _QuoteFab(onTap: () {
                // M11: гость — дневника нет, ведём на вход.
                if (ref.read(authProvider).status != AuthStatus.authenticated) {
                  context.push(Routes.login);
                  return;
                }
                showQuoteSheet(context);
              }),
            ),
        ],
      ),
    );
  }
}

/// Плавающая кнопка «Новая цитата» (карандаш, как в дневнике).
class _QuoteFab extends StatelessWidget {
  const _QuoteFab({required this.onTap});

  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      label: 'Новая цитата',
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(26),
          child: Container(
            width: 52,
            height: 52,
            decoration: BoxDecoration(
              color: AppColors.terracotta,
              borderRadius: BorderRadius.circular(26),
              boxShadow: AppColors.buttonShadow,
            ),
            child: const Icon(
              Icons.edit_outlined,
              size: 24,
              color: Colors.white,
            ),
          ),
        ),
      ),
    );
  }
}

/// Статичная полоска сезона на главной (фазы анонса и окна покупки).
class _SeasonHomeBanner extends StatelessWidget {
  const _SeasonHomeBanner({required this.text, required this.onTap});

  final String text;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Colors.transparent,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(12),
        child: Container(
          width: double.infinity,
          margin: const EdgeInsets.symmetric(horizontal: 20),
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          decoration: BoxDecoration(
            color: AppColors.terracotta.withOpacity(0.08),
            borderRadius: BorderRadius.circular(12),
            border: Border.all(color: AppColors.terracotta.withOpacity(0.35)),
          ),
          child: Row(
            children: [
              const Icon(Icons.auto_awesome,
                  size: 18, color: AppColors.terracotta),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  text,
                  style: AppTypography.caption.copyWith(
                    color: AppColors.textPrimary,
                  ),
                ),
              ),
              const Icon(Icons.chevron_right,
                  size: 18, color: AppColors.textSecondary),
            ],
          ),
        ),
      ),
    );
  }
}

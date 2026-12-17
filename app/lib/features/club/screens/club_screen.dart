import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:dio/dio.dart';
import '../../../core/constants/store_policy.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/error_view.dart';
import '../../payments/screens/paywall_screen.dart';
import '../../payments/providers/store_prices_provider.dart';
import '../../payments/season_window.dart';
import '../../payments/services/purchase_service.dart';
import '../models/club_access.dart';
import '../models/club_meeting.dart';
import '../models/club_summary.dart';
import '../providers/chat_jump_provider.dart';
import '../providers/club_provider.dart';
import '../providers/club_unread_provider.dart';
import '../services/club_api_service.dart';
import '../widgets/club_about_tab.dart';
import '../widgets/club_meeting_card.dart';
import '../widgets/club_members_sheet.dart';
import '../widgets/chat_tab.dart';
import '../widgets/club_switcher_sheet.dart';
import 'chat_search_screen.dart';
import '../../../shared/widgets/fit_or_scroll.dart';

/// Главный экран клуба месяца. Источник: MASTER.md секция 4.21.
///
/// Структура (сверху вниз):
/// 1. Шапка-переключатель «Клуб <месяца>» + название книги + chevron.
/// 2. Плашка сезона (анонс/окно покупки) — для действующих подписчиц (11.07).
///    12.07: НЕ показывается тем, у кого сезон уже оформлен (plan=='season').
/// 3. Баннер «Архив» если это архивный клуб.
/// 4. TabBar — 2 таба: Разборы / Чат. Вкладку «Вопросы» убрали (решение
///    Анны 15.11.2026) — вопросы Анне задаются в чате кнопкой «Вопрос Анне».
///
/// PAYWALL (модель доступа 08.07.2026): если сервер вернул 403
/// SUBSCRIPTION_REQUIRED — показываем PaywallScreen вместо ошибки.
///
/// ⚠️ 1.0.2 (01.09.2026) — ТРИ ПРАВКИ ОДНОГО СЦЕНАРИЯ «ПОДПИСЧИЦА ПРОШЛОГО
/// МЕСЯЦА И НОВЫЙ КЛУБ»:
/// 1. Петля: тап по новому месяцу в переключателе возвращал в архив. Ручной
///    выбор сбрасывал пометку «архив уже подставляли», приходил 403, и M1
///    подставлял архив второй раз. Теперь ручной выбор текущего клуба
///    (переключатель / карточка на главной) помечается clubManualCurrentProvider,
///    и при 403 архив не подставляется — показывается пейвол.
/// 2. Пейвол во вкладке рисуется ПОД шапкой-переключателем клуба, чтобы из него
///    одним тапом вернуться в свой оплаченный архив (без этого подписчица с
///    августом застревала бы на пейволе).
/// 3. Баннер над архивом стал явным: «Это архив августа. Клуб сентября
///    «…» — оформить подписку», вместо серой строчки «Подписка истекла».
/// Состояние подстановки архива переехало из State в провайдеры
/// (clubArchiveFallbackProvider): ShellRoute пересоздаёт экран при каждом входе
/// во вкладку, и локальные поля терялись.
class ClubScreen extends ConsumerStatefulWidget {
  const ClubScreen({super.key});

  @override
  ConsumerState<ClubScreen> createState() => _ClubScreenState();
}

class _ClubScreenState extends ConsumerState<ClubScreen>
    with SingleTickerProviderStateMixin {
  late final TabController _tabController;

  /// Идёт попытка подобрать архивный клуб — вместо paywall показываем лоадер.
  bool _resolvingArchive = false;

  /// Индекс вкладки «Чат» в TabBar (Разборы / Чат).
  static const int _chatTabIndex = 1;

  /// Открыта вкладка «Чат» — блоки под названием клуба свёрнуты (06.12.2026).
  bool _onChat = false;

  /// Счётчики непрочитанных (V2). Ссылка на notifier сохранена заранее —
  /// в dispose() ref уже не читаем.
  late final ClubUnreadNotifier _unread;

  @override
  void initState() {
    super.initState();
    _tabController = TabController(length: 2, vsync: this);
    _tabController.addListener(_syncChatOpen);
    _tabController.addListener(_syncHeader);
    _unread = ref.read(clubUnreadProvider.notifier);
    // V2: открыли клуб — перечитать счётчики. Если клуб уже в кеше,
    // ref.listen ниже не сработает, поэтому зовём здесь (после кадра).
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      _consumeOpenChatRequest();
      _syncChatOpen();
      final loaded = ref.read(currentClubProvider).valueOrNull != null;
      _unread.refresh(force: loaded);
    });
  }

  @override
  void dispose() {
    _tabController.removeListener(_syncChatOpen);
    _tabController.removeListener(_syncHeader);
    _unread.releaseChatOpen(this);
    _tabController.dispose();
    super.dispose();
  }

  /// Тап по пушу qa_digest попросил открыть вкладку «Чат» (15.11.2026).
  void _consumeOpenChatRequest() {
    if (!mounted || !ref.read(clubOpenChatRequestProvider)) return;
    ref.read(clubOpenChatRequestProvider.notifier).state = false;
    _tabController.animateTo(_chatTabIndex);
  }

  /// Вкладка сменилась — свернуть или развернуть шапку клуба.
  void _syncHeader() {
    if (!mounted) return;
    final onChat = _tabController.index == _chatTabIndex;
    if (onChat != _onChat) setState(() => _onChat = onChat);
  }

  /// Сообщить счётчику, открыт ли сейчас чат клуба: пока он открыт,
  /// новые сообщения из сокета не добавляют +1 (их видно в ленте).
  void _syncChatOpen() {
    if (!mounted) return;
    final clubId = ref.read(currentClubProvider).valueOrNull?.club.id;
    final open = !_tabController.indexIsChanging &&
        _tabController.index == _chatTabIndex;
    _unread.setChatOpen(this, open ? clubId : null);
  }

  @override
  Widget build(BuildContext context) {
    // 403 обрабатываем в слушателе, а не в build: нужно сходить за /club/list
    // и, возможно, поменять выбранный клуб (в build менять провайдеры нельзя).
    ref.listen<AsyncValue<CurrentClubResult>>(currentClubProvider, (_, next) {
      next.whenOrNull(
        error: (err, __) => _handleClubError(err),
        // V2: клуб открылся (или сменился в переключателе) — счётчики заново.
        data: (_) {
          _syncChatOpen();
          _unread.refresh(force: true);
        },
      );
    });

    // Экран уже открыт, а пришёл тап по пушу qa_digest — к вкладке «Чат».
    ref.listen<bool>(clubOpenChatRequestProvider, (_, next) {
      if (next) _consumeOpenChatRequest();
    });

    final clubAsync = ref.watch(currentClubProvider);

    return clubAsync.when(
      data: (result) => _buildContent(result),
      loading: () => const _LoadingView(),
      error: (err, _) {
        // Нет подписки (SUBSCRIPTION_REQUIRED) → показываем paywall, а не ошибку.
        if (_isSubscriptionRequired(err)) {
          // Пока подбираем архив — лоадер, чтобы paywall не мигал зря.
          if (_resolvingArchive) return const _LoadingView();
          return _buildPaywall();
        }
        return ErrorView(
          message: 'Не удалось загрузить клуб',
          onRetry: () => ref.invalidate(currentClubProvider),
        );
      },
    );
  }

  /// Пейвол внутри вкладки — под шапкой-переключателем (1.0.2).
  ///
  /// Шапка называет клуб, к которому нет доступа (текущий из /club/list), и
  /// открывает переключатель — оттуда подписчица прошлого месяца возвращается
  /// в свой архив. showClose: false — пейвол встроен в таб, маршрута нет,
  /// крестик снимать нечего (см. PaywallScreen.showClose); showAppBar: false —
  /// вторая шапка под первой не нужна.
  Widget _buildPaywall() {
    final current = _currentSummary();
    return Column(
      children: [
        _ClubHeaderSwitcher(
          monthLabel: current != null ? clubMonthLabel(current.month) : 'Клуб месяца',
          title: current?.title ??
              (kPurchasesEnabled ? 'Подписка на клуб' : 'Клуб ЧИТАТЕЛЬ'),
          onTap: _openSwitcher,
        ),
        const Expanded(
          child: PaywallScreen(showClose: false, showAppBar: false),
        ),
      ],
    );
  }

  /// Текущий (активный сейчас) клуб из /club/list — для шапки над пейволом и
  /// текста баннера архива. Список кешируется провайдером; пока не загружен —
  /// null, виджеты рисуют нейтральный текст.
  ClubSummary? _currentSummary() {
    final list = ref.watch(clubListProvider).valueOrNull;
    if (list == null || list.current.isEmpty) return null;
    return list.current.first;
  }

  bool _isSubscriptionRequired(Object err) {
    if (err is DioException) {
      final code = ClubApiService.errorCodeFromException(err);
      return code == 'SUBSCRIPTION_REQUIRED';
    }
    return false;
  }

  /// Реакция на 403 SUBSCRIPTION_REQUIRED.
  ///
  /// M2: если 403 пришёл на клуб, выбранный в переключателе — сбрасываем выбор
  /// на текущий (null), иначе paywall «залипает» до перезапуска приложения.
  /// M1: если 403 пришёл на /club/current — подписчица прошлого месяца всё ещё
  /// имеет право на свой оплаченный архив: берём его из /club/list и открываем
  /// с баннером. Если архива нет — остаётся paywall, как раньше.
  Future<void> _handleClubError(Object err) async {
    if (!_isSubscriptionRequired(err)) return;
    if (_resolvingArchive) return;

    final selectedId = ref.read(selectedClubIdProvider);
    final fallbackId = ref.read(clubArchiveFallbackProvider);

    if (selectedId != null) {
      // Архив, который мы сами подставили, тоже закрыт — дальше только paywall.
      if (selectedId == fallbackId) return;
      // M2: выбранный вручную клуб закрыт → возвращаемся к текущему.
      ref.read(clubArchiveFallbackProvider.notifier).state = null;
      ref.read(selectedClubIdProvider.notifier).state = null;
      return;
    }

    // 1.0.2: текущий клуб выбран РУКАМИ (переключатель / главная) — архив не
    // подставляем, остаётся пейвол с шапкой. Иначе тап по новому месяцу
    // возвращал бы в архив (петля).
    if (ref.read(clubManualCurrentProvider)) return;

    // Архив уже пробовали — второй раз не ходим.
    if (fallbackId != null) return;

    if (mounted) setState(() => _resolvingArchive = true);
    try {
      final list = await ref.read(clubListProvider.future);
      final archive = list.archive;
      if (archive.isEmpty) return;
      ref.read(clubArchiveFallbackProvider.notifier).state = archive.first.id;
      ref.read(selectedClubIdProvider.notifier).state = archive.first.id;
    } catch (_) {
      // Список не загрузился — остаётся paywall.
    } finally {
      if (mounted) setState(() => _resolvingArchive = false);
    }
  }

  Widget _buildContent(CurrentClubResult result) {
    final club = result.club;
    final access = result.access;

    // V2: новые сообщения в чате ЭТОГО клуба — бейдж на вкладке «Чат».
    final chatUnread = ref.watch(
      clubUnreadProvider.select((s) => s.forClub(club.id)),
    );

    // Плашка сезона для тех, кто УЖЕ в клубе (подписчицы месяца):
    // анонс и окно покупки сезона — тап ведёт на paywall. Не показываем:
    // админу и тем, у кого сезон уже оформлен (plan=='season', 12.07) —
    // предлагать сезон сезоннице бессмысленно, её продление автоматическое.
    final seasonText = SeasonWindow.clubBannerText();
    // 16.10.2026: на Android подписку не продаём — плашки сезона нет.
    final showSeasonBanner = kPurchasesEnabled &&
        seasonText != null &&
        access.kind != ClubAccessKind.admin &&
        !access.hasSeasonPlan;

    // M1: открыт архив, который мы подставили сами после 403 на текущий клуб.
    final selectedId = ref.watch(selectedClubIdProvider);
    final fallbackId = ref.watch(clubArchiveFallbackProvider);
    final isExpiredFallback = selectedId != null && selectedId == fallbackId;

    // Тариф 2 «клуб + встречи» (UPDATES-PLAN M, 28.10.2026).
    // ⚠️ Apple 3.1.3(b): на iPhone доступ, выданный вне приложения (админка,
    // позже CRM), можно открывать, только если тот же Тариф 2 продаётся и
    // через App Store. Поэтому на iOS карточка встречи видна, только когда
    // StoreKit отдаёт club.premium.monthly. На Android условия нет (Google
    // разрешает доступ, купленный вне приложения, без цен и ссылок на оплату).
    final isIos = defaultTargetPlatform == TargetPlatform.iOS;
    final storePrices = ref.watch(storePricesProvider);
    if (isIos) {
      ref
          .read(storePricesProvider.notifier)
          .ensure(const [PurchaseService.premiumMonthlyId]);
    }
    final tier2SoldInStore =
        storePrices.containsKey(PurchaseService.premiumMonthlyId);
    final meetings = result.meetings;
    // Подписчица «Клуба» на iPhone может перейти на Тариф 2 подпиской Apple
    // (та же группа подписок — апгрейд делает Apple).
    final showTier2Offer = isIos &&
        tier2SoldInStore &&
        meetings == null &&
        access.kind == ClubAccessKind.active &&
        access.tier == 'basic';

    // Крупный шрифт (03.12.2026): шапка клуба с ним занимает пол-экрана, и
    // при открытой клавиатуре чату остаётся одна строка. Пока клавиатура
    // открыта, шапку (всё, что выше вкладок) убираем. Обычный шрифт — как было.
    final compactHeader = MediaQuery.viewInsetsOf(context).bottom > 0 &&
        AppTextScale.isLarge(context);

    // 06.12.2026: на вкладке «Чат» строка с названием клуба остаётся на месте,
    // а блоки под ней (участницы, встреча, баннеры) плавно сворачиваются —
    // чату хватает места при любом шрифте. Участницы и встреча переезжают
    // в строку названия. На «Разборах» — всё как раньше.
    final now = DateTime.now();
    final nextMeeting = meetings == null || (isIos && !tier2SoldInStore)
        ? null
        : ClubMeeting.nextOf(meetings, now);
    String? meetingLabel;
    if (nextMeeting != null) {
      final d = nextMeeting.startsAt;
      final today = now.isAfter(d) ||
          (d.year == now.year && d.month == now.month && d.day == now.day);
      // Коротко (значок камеры уже говорит «встреча»), чтобы название клуба
      // рядом оставалось читаемым и с крупным шрифтом.
      meetingLabel = today
          ? 'Сегодня'
          : '${d.day.toString().padLeft(2, '0')}.'
              '${d.month.toString().padLeft(2, '0')}';
    }

    return Column(
      children: [
        if (!compactHeader) ...[
          _ClubTitleRow(
            monthLabel: clubMonthLabel(club.month),
            title: club.title,
            onSwitch: _openSwitcher,
            compact: _onChat,
            clubMonthId: club.id,
            meetingLabel: meetingLabel,
            onMeeting: () => _tabController.animateTo(0),
            onSearch: () => _openChatSearch(club.id),
          ),
          SizedBox(
            width: double.infinity,
            child: AnimatedCrossFade(
              duration: const Duration(milliseconds: 250),
              sizeCurve: Curves.easeOut,
              alignment: Alignment.topCenter,
              crossFadeState: _onChat
                  ? CrossFadeState.showSecond
                  : CrossFadeState.showFirst,
              secondChild: const SizedBox(width: double.infinity),
              firstChild: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
          // E2: «N участниц» + аватары. Грузится отдельно и не блокирует клуб;
          // ошибка или пусто — строки просто нет.
          ClubMembersRow(clubMonthId: club.id),

          if (meetings != null && (!isIos || tier2SoldInStore))
            ClubMeetingCard(meetings: meetings),

          if (showTier2Offer)
            _SeasonClubBanner(
              text: 'Живые встречи с Анной в Zoom — подписка «Месяц + встречи»',
              onTap: () {
                Navigator.of(context).push(
                  MaterialPageRoute(builder: (_) => const PaywallScreen()),
                );
              },
            ),

          if (showSeasonBanner)
            _SeasonClubBanner(
              text: seasonText,
              onTap: () {
                Navigator.of(context).push(
                  MaterialPageRoute(builder: (_) => const PaywallScreen()),
                );
              },
            ),

          // M1: сюда попали после 403 на текущий клуб — объясняем, что это архив,
          // называем новый клуб и ведём к нему (= ручной выбор текущего → пейвол
          // с шапкой, как из переключателя).
          if (isExpiredFallback)
            _ExpiredArchiveBanner(
              archiveMonth: club.month,
              current: _currentSummary(),
              onTap: _selectCurrentManually,
            )
          else if (access.kind == ClubAccessKind.archive)
            _ArchiveBanner(archiveUntil: club.archiveUntilDate),
                ],
              ),
            ),
          ),
        ],

        Container(
          color: AppColors.background,
          child: TabBar(
            controller: _tabController,
            indicatorColor: AppColors.terracotta,
            indicatorWeight: 2.5,
            labelColor: AppColors.textPrimary,
            unselectedLabelColor: AppColors.textSecondary,
            labelStyle: AppTypography.bodyMedium,
            unselectedLabelStyle: AppTypography.body,
            tabs: [
              const Tab(text: 'Разборы'),
              Tab(child: _ChatTabLabel(unread: chatUnread)),
            ],
          ),
        ),

        Expanded(
          child: TabBarView(
            controller: _tabController,
            children: [
              ClubAboutTab(club: club, bookJson: result.bookJson),
              ChatTab(
                // Другой клуб (переключатель, ссылка на сообщение) — новый чат.
                key: ValueKey('chat-${club.id}'),
                club: club,
                access: access,
                tabController: _tabController,
                tabIndex: _chatTabIndex,
              ),
            ],
          ),
        ),
      ],
    );
  }

  /// CH4 (1.0.8): поиск по чату. Выбранное сообщение — запрос перехода,
  /// его выполняет ChatTab этого клуба.
  Future<void> _openChatSearch(String clubMonthId) async {
    FocusScope.of(context).unfocus();
    final messageId = await Navigator.of(context).push<String>(
      MaterialPageRoute(
        builder: (_) => ChatSearchScreen(clubMonthId: clubMonthId),
      ),
    );
    if (!mounted || messageId == null) return;
    ref.read(chatJumpRequestProvider.notifier).state =
        ChatJumpRequest(clubMonthId, messageId);
  }

  Future<void> _openSwitcher() async {
    final selectedId = await showModalBottomSheet<String?>(
      context: context,
      isScrollControlled: true,
      backgroundColor: AppColors.background,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(16)),
      ),
      builder: (ctx) => const ClubSwitcherSheet(),
    );

    if (selectedId == null) return;
    if (!mounted) return;

    if (selectedId == '__current__') {
      _selectCurrentManually();
    } else {
      // Конкретный клуб выбран руками: это уже не наша подстановка архива,
      // баннер «это архив, сентябрь по подписке» не нужен.
      ref.read(clubManualCurrentProvider.notifier).state = false;
      ref.read(clubArchiveFallbackProvider.notifier).state = null;
      ref.read(selectedClubIdProvider.notifier).state = selectedId;
    }
  }

  /// Пользователь сам выбрал текущий клуб (переключатель или баннер архива).
  /// При 403 на него архив не подставляем — пейвол с шапкой (см. класс).
  void _selectCurrentManually() {
    ref.read(clubManualCurrentProvider.notifier).state = true;
    ref.read(clubArchiveFallbackProvider.notifier).state = null;
    ref.read(selectedClubIdProvider.notifier).state = null;
  }
}

/// «Клуб сентября» — подпись месяца клуба (шапка, баннеры).
String clubMonthLabel(int month) => 'Клуб ${clubMonthGenitive(month)}';

/// Месяц в родительном падеже: 9 → «сентября».
String clubMonthGenitive(int month) {
  const months = <int, String>{
    1: 'января',
    2: 'февраля',
    3: 'марта',
    4: 'апреля',
    5: 'мая',
    6: 'июня',
    7: 'июля',
    8: 'августа',
    9: 'сентября',
    10: 'октября',
    11: 'ноября',
    12: 'декабря',
  };
  return months[month] ?? 'месяца';
}

/// Подпись вкладки «Чат» с красным бейджем непрочитанных (V2, 1.0.5):
/// «Чат 12», «Чат 99+». Без новых — просто «Чат».
class _ChatTabLabel extends StatelessWidget {
  const _ChatTabLabel({required this.unread});
  final int unread;

  @override
  Widget build(BuildContext context) {
    if (unread <= 0) return const Text('Чат');
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        const Text('Чат'),
        const SizedBox(width: 6),
        Container(
          constraints: const BoxConstraints(minWidth: 18),
          height: 18,
          padding: const EdgeInsets.symmetric(horizontal: 5),
          alignment: Alignment.center,
          decoration: BoxDecoration(
            color: AppColors.error,
            borderRadius: BorderRadius.circular(9),
          ),
          child: Text(
            unreadBadgeLabel(unread),
            style: const TextStyle(
              color: Colors.white,
              fontSize: 11,
              fontWeight: FontWeight.w700,
              height: 1.1,
            ),
          ),
        ),
      ],
    );
  }
}

/// Плашка сезона внутри клуба (анонс или окно покупки).
/// Спокойно-информативная, без таймеров. Тап → paywall.
class _SeasonClubBanner extends StatelessWidget {
  const _SeasonClubBanner({required this.text, required this.onTap});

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
          margin: const EdgeInsets.fromLTRB(20, 4, 20, 4),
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

/// Строка названия клуба на экране клуба (06.12.2026). Подпись месяца,
/// название и «⌄» стоят на месте на обеих вкладках — переход не прыгает.
/// На «Чате» ([compact]) справа появляются кнопка встречи (ведёт на
/// «Разборы» к карточке с «Подключиться») и аватары с числом участниц.
class _ClubTitleRow extends StatelessWidget {
  const _ClubTitleRow({
    required this.monthLabel,
    required this.title,
    required this.onSwitch,
    required this.compact,
    this.onSearch,
    required this.clubMonthId,
    required this.meetingLabel,
    required this.onMeeting,
  });

  final String monthLabel;
  final String title;
  final VoidCallback onSwitch;
  final bool compact;
  final String clubMonthId;
  final String? meetingLabel;
  final VoidCallback onMeeting;

  /// CH4 (1.0.8): поиск по чату — лупа в строке названия на вкладке «Чат».
  final VoidCallback? onSearch;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: AppColors.background,
      child: Padding(
        padding: const EdgeInsets.only(right: 8),
        child: Row(
          children: [
            Expanded(
              child: InkWell(
                onTap: onSwitch,
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(20, 12, 4, 8),
                  child: Row(
                    children: [
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              monthLabel.toUpperCase(),
                              style: AppTypography.microBold.copyWith(
                                letterSpacing: 1.2,
                                color: AppColors.terracotta,
                              ),
                            ),
                            const SizedBox(height: 4),
                            Text(
                              title,
                              style: AppTypography.serifSectionTitle,
                              // Название целиком, как на «Разборах»: длинное
                              // переносится на вторую строку, не обрезается.
                              maxLines: 2,
                              overflow: TextOverflow.ellipsis,
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(width: 4),
                      const Icon(
                        Icons.expand_more,
                        size: 22,
                        color: AppColors.textSecondary,
                      ),
                    ],
                  ),
                ),
              ),
            ),
            AnimatedSwitcher(
              duration: const Duration(milliseconds: 200),
              child: compact
                  ? Row(
                      key: const ValueKey('compact'),
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        if (meetingLabel != null)
                          _MeetingChip(label: meetingLabel!, onTap: onMeeting),
                        _CompactMembers(clubMonthId: clubMonthId),
                        if (onSearch != null)
                          IconButton(
                            onPressed: onSearch,
                            tooltip: 'Поиск по чату',
                            icon: const Icon(
                              Icons.search,
                              color: AppColors.textPrimary,
                            ),
                          ),
                      ],
                    )
                  : const SizedBox.shrink(key: ValueKey('full')),
            ),
          ],
        ),
      ),
    );
  }
}

class _MeetingChip extends StatelessWidget {
  const _MeetingChip({required this.label, required this.onTap});

  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(left: 4),
      child: Material(
        color: AppColors.terracotta.withOpacity(0.08),
        borderRadius: BorderRadius.circular(10),
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(10),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(10),
              border: Border.all(
                color: AppColors.terracotta.withOpacity(0.35),
              ),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Icon(Icons.videocam_outlined,
                    size: 16, color: AppColors.terracotta),
                const SizedBox(width: 4),
                Text(
                  label,
                  style: AppTypography.caption.copyWith(
                    color: AppColors.terracotta,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Аватары и число участниц в строке названия (на «Чате»). Тап — список.
class _CompactMembers extends ConsumerWidget {
  const _CompactMembers({required this.clubMonthId});

  final String clubMonthId;

  static const double _avatarSize = 24;
  static const double _overlap = 8;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final page =
        ref.watch(clubMembersPreviewProvider(clubMonthId)).valueOrNull;
    if (page == null || page.count <= 0) return const SizedBox.shrink();
    final shown = page.members.take(3).toList(growable: false);
    final step = _avatarSize - _overlap;
    return InkWell(
      onTap: () => showClubMembersSheet(
        context,
        clubMonthId: clubMonthId,
        initial: page,
      ),
      borderRadius: BorderRadius.circular(8),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(8, 6, 2, 6),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (shown.isNotEmpty) ...[
              SizedBox(
                width: _avatarSize + step * (shown.length - 1),
                height: _avatarSize,
                child: Stack(
                  children: [
                    for (var i = 0; i < shown.length; i++)
                      Positioned(
                        left: step * i,
                        top: 0,
                        child: Container(
                          width: _avatarSize,
                          height: _avatarSize,
                          padding: const EdgeInsets.all(1.5),
                          decoration: const BoxDecoration(
                            color: AppColors.background,
                            shape: BoxShape.circle,
                          ),
                          child: MemberAvatar(
                            name: shown[i].name,
                            avatarUrl: shown[i].avatarUrl,
                            isAdmin: shown[i].isAdmin,
                            size: _avatarSize - 3,
                          ),
                        ),
                      ),
                  ],
                ),
              ),
              const SizedBox(width: 4),
            ],
            Text(
              '${page.count}',
              style: AppTypography.caption.copyWith(
                color: AppColors.textSecondary,
              ),
            ),
            const Icon(
              Icons.chevron_right,
              size: 18,
              color: AppColors.textSecondary,
            ),
          ],
        ),
      ),
    );
  }
}

/// Шапка-переключатель. Тап → открыть bottom sheet.
class _ClubHeaderSwitcher extends StatelessWidget {
  const _ClubHeaderSwitcher({
    required this.monthLabel,
    required this.title,
    required this.onTap,
  });
  final String monthLabel;
  final String title;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: AppColors.background,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 12, 16, 8),
          child: Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      monthLabel.toUpperCase(),
                      style: AppTypography.microBold.copyWith(
                        letterSpacing: 1.2,
                        color: AppColors.terracotta,
                      ),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      title,
                      style: AppTypography.serifSectionTitle,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              const Icon(
                Icons.expand_more,
                size: 22,
                color: AppColors.textSecondary,
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Лоадер на весь экран клуба (один раз при первом открытии).
class _LoadingView extends StatelessWidget {
  const _LoadingView();

  @override
  Widget build(BuildContext context) {
    return Container(
      color: AppColors.background,
      child: const Center(
        child: CircularProgressIndicator(
          color: AppColors.terracotta,
          strokeWidth: 2.5,
        ),
      ),
    );
  }
}

/// M1: баннер для истёкшей подписки, когда вместо paywall открыт оплаченный
/// архив. 1.0.2: явный текст — какой месяц открыт и какой клуб по подписке;
/// терракотовый, как плашка сезона. Тап → текущий клуб (пейвол с шапкой).
class _ExpiredArchiveBanner extends StatelessWidget {
  const _ExpiredArchiveBanner({
    required this.archiveMonth,
    required this.current,
    required this.onTap,
  });
  final int archiveMonth;
  final ClubSummary? current;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final archiveText = 'Это архив ${clubMonthGenitive(archiveMonth)}. ';
    // 16.10.2026: на Android без призыва оформить подписку (store_policy.dart).
    final tail = kPurchasesEnabled ? 'оформить подписку' : 'для участниц клуба';
    final currentText = current != null
        ? '${clubMonthLabel(current!.month)} «${current!.title}» — $tail'
        : 'Новый клуб месяца — $tail';

    return Material(
      color: Colors.transparent,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(12),
        child: Container(
          width: double.infinity,
          margin: const EdgeInsets.fromLTRB(20, 4, 20, 12),
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          decoration: BoxDecoration(
            color: AppColors.terracotta.withOpacity(0.08),
            borderRadius: BorderRadius.circular(12),
            border: Border.all(color: AppColors.terracotta.withOpacity(0.35)),
          ),
          child: Row(
            children: [
              const Icon(Icons.history, size: 18, color: AppColors.terracotta),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  archiveText + currentText,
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

/// Баннер архивного клуба (прошлый месяц).
/// В архиве МОЖНО писать (модель 08.07) — баннер лишь информирует.
class _ArchiveBanner extends StatelessWidget {
  const _ArchiveBanner({required this.archiveUntil});
  final DateTime archiveUntil;

  @override
  Widget build(BuildContext context) {
    final dd = archiveUntil.day.toString().padLeft(2, '0');
    final mm = archiveUntil.month.toString().padLeft(2, '0');

    return Container(
      width: double.infinity,
      margin: const EdgeInsets.fromLTRB(20, 4, 20, 12),
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
      decoration: BoxDecoration(
        color: AppColors.surfaceLight,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppColors.border),
      ),
      child: Row(
        children: [
          const Icon(Icons.archive_outlined, size: 18, color: AppColors.textTertiary),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              'Прошлый клуб — обсуждение открыто до $dd.$mm.',
              style: AppTypography.caption,
            ),
          ),
        ],
      ),
    );
  }
}

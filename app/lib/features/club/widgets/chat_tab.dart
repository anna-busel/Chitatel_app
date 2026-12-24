import 'dart:async';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:dio/dio.dart';
import 'package:image_picker/image_picker.dart';
import '../../../core/network/network_error.dart';
import '../../../core/router/routes.dart';
import '../../../core/storage/secure_storage.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/error_view.dart';
import '../models/chat_message.dart';
import '../models/club_access.dart';
import '../models/club_month.dart';
import '../providers/chat_jump_provider.dart';
import '../providers/club_provider.dart';
import '../providers/club_unread_provider.dart';
import '../services/block_service.dart';
import '../services/club_api_service.dart';
import '../services/club_socket_service.dart';
import 'ask_question_sheet.dart';
import 'chat_message_bubble.dart';
import 'chat_input.dart';
import 'chat_questions_sheet.dart';
import '../screens/message_link_screen.dart';
import 'pinned_list_sheet.dart';
import 'pinned_message_banner.dart';

/// Подпись разделителя даты: «Сегодня» / «Вчера» / «5 июня» (+год для прошлых).
String _formatDateLabel(DateTime dt) {
  final d = dt.toLocal();
  final now = DateTime.now();
  final today = DateTime(now.year, now.month, now.day);
  final that = DateTime(d.year, d.month, d.day);
  final diff = today.difference(that).inDays;
  if (diff == 0) return 'Сегодня';
  if (diff == 1) return 'Вчера';
  const months = [
    'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
    'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
  ];
  final label = '${d.day} ${months[d.month - 1]}';
  if (d.year != now.year) return '$label ${d.year}';
  return label;
}

bool _sameDay(DateTime a, DateTime b) {
  final la = a.toLocal();
  final lb = b.toLocal();
  return la.year == lb.year && la.month == lb.month && la.day == lb.day;
}

/// Результат шторки жалобы: причина + флаг «заблокировать автора».
class _ReportResult {
  const _ReportResult({required this.reason, required this.block});
  final String reason;
  final bool block;
}

/// Таб «Чат» клуба.
///
/// ⚠️ 13.07.2026 — ФОТО БОЛЬШЕ НЕ ВОСКРЕСАЕТ. Удаление оптимистичное: сообщение
/// исчезает сразу, реальный DELETE уходит через 4 с (окно «Отменить») — всё это
/// время на сервере оно ЖИВОЕ. Раньше список «удалённых мной» жил в State этого
/// экрана: уходишь на другую страницу и возвращаешься → ChatTab пересоздан →
/// список умер → история перезапрошена → сервер отдал ещё не удалённое фото →
/// оно вернулось в ленту. Теперь список живёт в `locallyDeletedMessageIdsProvider`
/// (переживает пересоздание экрана), и `_visible` отсекает такие сообщения из
/// ЛЮБОГО источника: истории, контекста и WebSocket.
///
/// ⚠️ 13.07.2026 — ТОЧНЫЙ ПЕРЕХОД К ЗАКРЕПУ / ОТВЕТУ. Эксперимент 1 (`85c02c9`)
/// снял GlobalKey со ВСЕХ сообщений, и переход считался «по доле индекса» — в
/// ленте переменной высоты это врёт, приходилось жать дважды. Теперь GlobalKey
/// вешается РОВНО НА ОДНО сообщение — цель прыжка (`_jumpTargetId` + `_jumpKey`),
/// и скролл доводится `Scrollable.ensureVisible`. Лента остаётся на ValueKey,
/// поэтому лаг (из-за которого ключи и снимали) НЕ возвращается.
///
/// ⚠️ 12.07.2026 — БЛОКИРОВКА УЧАСТНИЦ (Фаза 6, A1 — Apple Guideline 1.2).
/// Блокировка живёт в шторке жалобы: причина + тумблер «Заблокировать».
/// Сообщения заблокированной: убираются мгновенно, не принимаются из WebSocket,
/// не приходят из истории (фильтр в club.js), не протекают через reply-превью и
/// закреп. Ведущую клуба заблокировать нельзя. Разблокировать — в профиле.
///
/// ⚠️ КЛЮЧИ ЭЛЕМЕНТОВ ЛЕНТЫ: `ValueKey(m.id)` обязателен. Без ключей ListView
/// сопоставляет элементы по индексу → при удалении из середины состояние
/// (картинка, голосовое) переиспользуется под чужим индексом.
/// ⛔️ НИКОГДА не убирать ключи из itemBuilder ленты чата.
///
/// ⚠️ СНЕКБАР «Сообщение удалено» ЗАКРЫВАЕМ САМИ: после Flutter 3.44 он перестал
/// уходить по `duration`. 17.08.2026 — гасим его ещё и в `dispose()` через
/// заранее сохранённый `_messenger`: мессенджер КОРНЕВОЙ, поэтому плашка
/// переживала уход с экрана и висела поверх другой страницы всё окно отмены.
///
/// ⚠️ 17.08.2026 — УДАЛЕНИЕ НЕ ТЕРЯЕТСЯ ПРИ СВОРАЧИВАНИИ. В окне «Отменить»
/// (4 с) сообщение удалено только на клиенте, DELETE ещё не ушёл. Уход с
/// экрана закрывал `dispose()`, но сворачивание приложения — нет: таймер
/// замирает вместе с процессом, а если iOS выгрузит приложение, `dispose()`
/// не вызовется вовсе и удаление пропадёт (сообщение вернётся при следующем
/// запуске, потому что пометка `locallyDeletedMessageIdsProvider` живёт в
/// памяти). Теперь экран слушает жизненный цикл и на `paused`/`detached`
/// дожимает отложенное удаление немедленно.
///
/// V3 (1.0.5) — ОТКРЫТИЕ С МЕСТА, ГДЕ ОСТАНОВИЛАСЬ. Сервер хранит «прочитано
/// до» (ChatReadState, первая страница истории отдаёт lastReadAt). При входе:
/// если есть новые — догружаем до 2 страниц вверх, чтобы дойти до первого
/// непрочитанного, ставим над ним плашку «Новые сообщения» и прокручиваем к
/// нему; не дошли — плашка над самым старым загруженным. Новых нет — вниз,
/// как раньше. Прочитанным отмечается САМОЕ НОВОЕ ВИДИМОЕ сообщение (по
/// раскладке ленты, `_newestVisibleMessage`) — с дебаунсом 1 с после
/// прокрутки/открытия, только пока вкладка «Чат» открыта. После отметки
/// счётчик вкладки (clubUnreadProvider) = сколько новых осталось ниже.
///
/// Real-time через Socket.io (singleton; виджет не рвёт сокет — урок #16).
/// ПРОИЗВОДИТЕЛЬНОСТЬ: RepaintBoundary на каждом элементе, cacheExtent 600,
/// пузыри без теней (рамка), клипы hardEdge — см. chat_message_bubble.
class ChatTab extends ConsumerStatefulWidget {
  const ChatTab({
    super.key,
    required this.club,
    required this.access,
    this.tabController,
    this.tabIndex = 1,
  });
  final ClubMonth club;
  final ClubAccess access;

  /// TabBar экрана клуба (V3): прочитанное отмечаем, только пока выбрана
  /// вкладка [tabIndex]. null — считаем, что чат всегда на экране.
  final TabController? tabController;
  final int tabIndex;

  @override
  ConsumerState<ChatTab> createState() => _ChatTabState();
}

class _ChatTabState extends ConsumerState<ChatTab> with WidgetsBindingObserver {
  final List<ChatMessage> _messages = [];

  String? _currentUserId;
  /// CH1 (1.0.8): закреплённые, последние закреплённые первыми.
  List<ChatMessage> _pins = const [];

  /// Какое закреплённое сейчас на плашке (индекс в [_pins]). Нажатие на
  /// плашку ведёт к нему и переключает на следующее (более раннее), как в
  /// Telegram.
  int _pinCursor = 0;

  /// CH5 (1.0.8): непрочитанные ответы мне и упоминания, от старых к новым.
  List<String> _mentionIds = const [];
  ChatMessage? _replyingTo;
  List<MentionableUser> _mentionable = const [];
  bool _isAdmin = false;

  /// «Вопросы» у Анны (15.11.2026): новых вопросов с последнего открытия
  /// списка. С сервера при входе, дальше +1 по сокету на чужой вопрос.
  int _newQuestionsCount = 0;
  final Set<String> _adminIds = {};
  final Set<String> _readSent = {};
  Timer? _readDebounce;

  /// V3: «прочитано до» — с сервера при входе, дальше двигаем сами.
  DateTime? _lastReadAt;
  String? _lastReadMessageId;

  /// V3: над этим сообщением — плашка «Новые сообщения» (до выхода из чата).
  String? _firstUnreadId;

  /// Ключ на ВСЮ ленту (один, не на элементы) — чтобы найти раскладку и
  /// понять, какое сообщение сейчас видно внизу экрана.
  final GlobalKey _listKey = GlobalKey();

  Timer? _deleteTimer;
  ChatMessage? _pendingDeleteMessage;
  int _pendingDeleteIndex = -1;
  bool _pendingDeleteWasPinned = false;
  List<ChatMessage> _pendingDeletePins = const [];

  String? _highlightedMessageId;
  Timer? _highlightTimer;

  /// Сообщение, к которому сейчас прыгаем. РОВНО ОДНО за раз — только на него
  /// вешается GlobalKey (`_jumpKey`), чтобы довести скролл через ensureVisible.
  String? _jumpTargetId;
  final GlobalKey _jumpKey = GlobalKey();

  bool _isLoading = true;
  bool _hasError = false;
  bool _isLoadingMore = false;
  bool _hasMoreBefore = false;
  bool _hasMoreAfter = false;
  bool _isLoadingAfter = false;
  bool _showJumpDown = false;
  bool _isJumping = false;
  bool _isUploadingImage = false;
  bool _isUploadingVoice = false;

  ClubSocketService? _socketService;

  /// Сокет уже подключался хотя бы раз за жизнь экрана. Нужен, чтобы отличить
  /// первое подключение (историю загрузил _bootstrap) от переподключения
  /// после обрыва — во втором случае надо догрузить пропущенное.
  bool _socketEverConnected = false;

  final ImagePicker _imagePicker = ImagePicker();
  StreamSubscription<ClubSocketEvent>? _socketSub;
  final ScrollController _scrollController = ScrollController();

  /// ScaffoldMessenger приложения, сохранённый заранее. В `dispose()` вызывать
  /// `ScaffoldMessenger.of(context)` уже нельзя, а снекбар «Сообщение удалено»
  /// живёт на корневом мессенджере и переживает уход с экрана — без этой
  /// ссылки плашка висит поверх другой страницы до конца своего duration.
  ScaffoldMessengerState? _messenger;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _scrollController.addListener(_onScroll);
    widget.tabController?.addListener(_onTabChanged);
    _bootstrap();
  }

  @override
  void didUpdateWidget(covariant ChatTab oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.tabController != widget.tabController) {
      oldWidget.tabController?.removeListener(_onTabChanged);
      widget.tabController?.addListener(_onTabChanged);
    }
  }

  /// Вкладка «Чат» открыта и приложение на экране.
  bool get _isChatVisible {
    final tc = widget.tabController;
    if (tc != null && (tc.indexIsChanging || tc.index != widget.tabIndex)) {
      return false;
    }
    final life = WidgetsBinding.instance.lifecycleState;
    return life == null || life == AppLifecycleState.resumed;
  }

  void _onTabChanged() {
    if (!mounted) return;
    if (_isChatVisible) _scheduleMarkRead();
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _messenger = ScaffoldMessenger.of(context);
  }

  /// Приложение уходит в фон, пока идёт окно «Отменить»: таймер замрёт вместе
  /// с процессом, а при выгрузке приложения iOS не вызовет `dispose()` —
  /// удаление пропадёт совсем. Дожимаем его прямо сейчас (отменять всё равно
  /// уже некому — плашку гасим вместе с окном).
  @override
  void didChangeAppLifecycleState(AppLifecycleState lifecycleState) {
    super.didChangeAppLifecycleState(lifecycleState);
    if (lifecycleState == AppLifecycleState.resumed) _scheduleMarkRead();
    final leaving = lifecycleState == AppLifecycleState.paused ||
        lifecycleState == AppLifecycleState.detached;
    if (!leaving || _pendingDeleteMessage == null) return;
    _messenger?.hideCurrentSnackBar();
    _flushPendingDelete();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    widget.tabController?.removeListener(_onTabChanged);
    _highlightTimer?.cancel();
    _readDebounce?.cancel();
    if (_deleteTimer != null && _deleteTimer!.isActive) {
      _deleteTimer!.cancel();
      // Плашка «Сообщение удалено» с кнопкой «Отменить» ещё висит: она живёт на
      // корневом ScaffoldMessenger и переживает уход с экрана. Отменять уже
      // некому — гасим её вместе с экраном.
      _messenger?.hideCurrentSnackBar();
      final pending = _pendingDeleteMessage;
      if (pending != null) {
        // Экран умирает, но удаление должно дойти до сервера. Id остаётся в
        // провайдере — поэтому даже если история успеет вернуть это сообщение,
        // фильтр `_visible` его не покажет.
        ref
            .read(clubApiServiceProvider)
            .deleteMessage(pending.id)
            .catchError((_) => false);
      }
    }
    _socketSub?.cancel();
    _scrollController.dispose();
    super.dispose();
  }

  /// Заблокированные мной (локальный блок-лист, blockedIdsProvider).
  Set<String> get _blockedIds => ref.read(blockedIdsProvider);

  /// Удалённые мной, пока идёт окно «Отменить» (живут в провайдере — см. шапку).
  Set<String> get _locallyDeletedIds =>
      ref.read(locallyDeletedMessageIdsProvider);

  /// Единая точка фильтрации ЛЮБОГО входящего списка сообщений.
  Iterable<ChatMessage> _visible(Iterable<ChatMessage> src) {
    final blocked = _blockedIds;
    final deleted = _locallyDeletedIds;
    return src.where(
      (m) =>
          !m.isDeleted &&
          !deleted.contains(m.id) &&
          !blocked.contains(m.author.id),
    );
  }

  /// Прокрутка к низу (низ = offset 0 при reverse:true).
  void _scrollToBottom() {
    if (!_scrollController.hasClients) return;
    final pos = _scrollController.position;
    final target = pos.minScrollExtent;
    if (pos.pixels - target > 800) {
      _scrollController.jumpTo(target);
    } else if (pos.pixels != target) {
      _scrollController.animateTo(
        target,
        duration: const Duration(milliseconds: 250),
        curve: Curves.easeOut,
      );
    }
  }

  /// Уйти вниз после отправки (два кадра — высота пузыря может дорасти).
  void _scrollToBottomAfterSend() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      _scrollToBottom();
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted || !_scrollController.hasClients) return;
        final pos = _scrollController.position;
        if (pos.pixels > pos.minScrollExtent) {
          _scrollController.jumpTo(pos.minScrollExtent);
        }
      });
    });
  }

  /// Вставить своё отправленное сообщение (из ответа POST) и уйти вниз.
  void _insertOwnMessage(ChatMessage message) {
    final alreadyThere = _messages.any((m) => m.id == message.id);
    if (!alreadyThere) {
      setState(() {
        _messages.insert(0, message);
      });
    }
    _scrollToBottomAfterSend();
    _scheduleMarkRead();
  }

  Future<void> _bootstrap() async {
    try {
      final storage = ref.read(secureStorageProvider);
      _currentUserId = await storage.getUserId();

      // Свежий блок-лист: если блокировали с другого устройства — подтянем.
      await ref.read(blockedIdsProvider.notifier).load();

      final api = ref.read(clubApiServiceProvider);
      final history = await api.fetchChatHistory(
        clubMonthId: widget.club.id,
        limit: 20,
      );
      if (!mounted) return;

      // V3: первое непрочитанное старше загруженной страницы — догружаем
      // вверх (до 2 страниц по 50), чтобы открыть чат с того места.
      final lastReadAt = history.lastReadAt;
      final loaded = <ChatMessage>[..._visible(history.messages)];
      var hasMoreBefore = history.hasMore;
      if (lastReadAt != null) {
        for (var page = 0; page < 2; page++) {
          if (!hasMoreBefore || history.messages.isEmpty) break;
          final oldest = loaded.isNotEmpty
              ? loaded.last.createdAt
              : history.messages.last.createdAt;
          if (!oldest.isAfter(lastReadAt)) break;
          try {
            final older = await api.fetchChatHistory(
              clubMonthId: widget.club.id,
              limit: 50,
              before: oldest,
            );
            if (!mounted) return;
            final known = loaded.map((m) => m.id).toSet();
            loaded.addAll(
              _visible(older.messages).where((m) => !known.contains(m.id)),
            );
            hasMoreBefore = older.hasMore;
            if (older.messages.isEmpty) break;
          } catch (_) {
            break; // не догрузили — плашка встанет над верхом загруженного
          }
        }
      }

      final mentionable = await api.fetchMentionable(widget.club.id);

      if (!mounted) return;
      setState(() {
        _messages
          ..clear()
          ..addAll(loaded);
        _hasMoreBefore = hasMoreBefore;
        _lastReadAt = lastReadAt;
        _lastReadMessageId = history.lastReadMessageId;
        _firstUnreadId = _findFirstUnreadId();
        _hasMoreAfter = false;
        _setPins(history.pinnedMessages);
        _mentionIds = history.mentionIds
            .where((id) => !_locallyDeletedIds.contains(id))
            .toList();
        _mentionable = mentionable;
        _adminIds
          ..clear()
          ..addAll(mentionable.where((m) => m.isAdmin).map((m) => m.id));
        _isAdmin =
            _currentUserId != null && _adminIds.contains(_currentUserId);
        _isLoading = false;
      });

      // CH2/CH4: открыли по ссылке или из поиска — к этому сообщению.
      final jump = ref.read(chatJumpRequestProvider);
      if (jump != null && jump.clubMonthId == widget.club.id) {
        ref.read(chatJumpRequestProvider.notifier).state = null;
        WidgetsBinding.instance.addPostFrameCallback((_) {
          _jumpToMessage(jump.messageId);
        });
      } else
      // V3: есть новые — к первому непрочитанному; нет — лента и так внизу.
      if (_firstUnreadId != null) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          _scrollToFirstUnread();
        });
      }

      _socketService = ref.read(clubSocketServiceProvider);
      _socketSub = _socketService!.events.listen(_onSocketEvent);
      await _socketService!.connect(widget.club.id);

      _scheduleMarkRead();
      if (_isAnna) _refreshNewQuestionsCount();
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _isLoading = false;
        _hasError = true;
      });
    }
  }

  void _onSocketEvent(ClubSocketEvent event) {
    if (!mounted) return;

    if (event is ChatNewMessageEvent) {
      // Удалённое мной не может вернуться даже через WS.
      if (_locallyDeletedIds.contains(event.message.id)) return;
      // Сообщения заблокированных не показываем.
      if (_blockedIds.contains(event.message.author.id)) return;
      if (_messages.any((m) => m.id == event.message.id)) return;
      final isMine = event.message.isMine(_currentUserId);
      final mentionsMe = !isMine && _isReplyOrMentionToMe(event.message);
      setState(() {
        _messages.insert(0, event.message);
        if (mentionsMe && !_mentionIds.contains(event.message.id)) {
          _mentionIds = [..._mentionIds, event.message.id];
        }
        // У Анны: новый вопрос → +1 на кнопке «Вопросы».
        if (_isAnna && event.message.isQuestion && !isMine) {
          _newQuestionsCount += 1;
        }
      });
      if (isMine) _scrollToBottomAfterSend();
      _scheduleMarkRead();
    } else if (event is ChatMessageHiddenEvent) {
      setState(() {
        _messages.removeWhere((m) => m.id == event.messageId);
        _removePinLocal(event.messageId);
        _mentionIds = _mentionIds.where((id) => id != event.messageId).toList();
      });
    } else if (event is ChatPinChangedEvent) {
      _applyPinIds(event.pinnedMessageIds);
    } else if (event is ChatReactionUpdatedEvent) {
      final idx = _messages.indexWhere((m) => m.id == event.messageId);
      if (idx != -1) {
        setState(() {
          _messages[idx] =
              _messages[idx].copyWith(reactions: event.reactions);
        });
      }
    } else if (event is ChatMessageEditedEvent) {
      final idx = _messages.indexWhere((m) => m.id == event.message.id);
      if (idx != -1) {
        setState(() => _messages[idx] = event.message);
      }
      if (_isPinnedId(event.message.id)) {
        setState(() {
          _pins = [
            for (final p in _pins) p.id == event.message.id ? event.message : p,
          ];
        });
      }
    } else if (event is ChatMessageDeletedEvent) {
      setState(() {
        _messages.removeWhere((m) => m.id == event.messageId);
        _removePinLocal(event.messageId);
        _mentionIds = _mentionIds.where((id) => id != event.messageId).toList();
      });
    } else if (event is ConnectedEvent) {
      // Первое подключение — историю уже загрузил _bootstrap.
      // Каждое следующее — это ПЕРЕподключение после обрыва: пока связи не
      // было, сообщения приходили мимо нас. Догружаем пропущенное.
      if (_socketEverConnected) {
        _syncMissedMessages();
      }
      _socketEverConnected = true;
    }
  }

  /// Догрузить сообщения, пришедшие пока не было связи (25.09.2026).
  ///
  /// Вызывается после ПЕРЕподключения сокета. Берём свежую страницу истории и
  /// добавляем те сообщения, которых в ленте ещё нет. Порядок сохраняется:
  /// и лента, и ответ сервера идут от новых к старым, поэтому новые кладём
  /// в начало списка.
  ///
  /// Ошибку глушим намеренно: это фоновое доведение ленты, а не действие
  /// пользователя — ругаться плашкой не за что, при следующем открытии экрана
  /// история подтянется целиком.
  Future<void> _syncMissedMessages() async {
    try {
      final api = ref.read(clubApiServiceProvider);
      final history = await api.fetchChatHistory(
        clubMonthId: widget.club.id,
        limit: 20,
      );
      if (!mounted) return;

      final known = _messages.map((m) => m.id).toSet();
      final missed = _visible(history.messages)
          .where((m) => !known.contains(m.id))
          .toList(growable: false);
      if (missed.isEmpty) return;

      setState(() {
        _messages.insertAll(0, missed);
        _setPins(history.pinnedMessages);
      });
      _scheduleMarkRead();
    } catch (_) {
      // Молча: лента дозагрузится при следующем открытии экрана.
    }
  }

  /// V3: самое старое НЕ своё сообщение новее «прочитано до» — над ним
  /// плашка «Новые сообщения». Если до него не догрузили — это самое старое
  /// из загруженных новых (плашка у верха ленты). Без «прочитано до» (первый
  /// вход / старый сервер) плашки нет — открываем внизу, как раньше.
  String? _findFirstUnreadId() {
    final lastReadAt = _lastReadAt;
    if (lastReadAt == null) return null;
    String? id;
    for (final m in _messages) {
      // _messages — от новых к старым: последнее подходящее и есть первое.
      if (!m.createdAt.isAfter(lastReadAt)) break;
      if (!m.isMine(_currentUserId)) id = m.id;
    }
    return id;
  }

  /// Прокрутка к плашке «Новые сообщения» (V3). Как `_scrollToTarget`, но
  /// без подсветки, плашка — у верхнего края экрана.
  Future<void> _scrollToFirstUnread() async {
    final id = _firstUnreadId;
    if (id == null || !mounted) return;
    final idx = _messages.indexWhere((m) => m.id == id);
    if (idx == -1) return;

    setState(() => _jumpTargetId = id);
    await WidgetsBinding.instance.endOfFrame;
    if (!mounted) return;

    if (_scrollController.hasClients) {
      final max = _scrollController.position.maxScrollExtent;
      final frac =
          _messages.length <= 1 ? 0.0 : idx / (_messages.length - 1);
      _scrollController.jumpTo((max * frac).clamp(0.0, max));
    }

    for (var attempt = 0; attempt < 2; attempt++) {
      await WidgetsBinding.instance.endOfFrame;
      if (!mounted) return;
      final ctx = _jumpKey.currentContext;
      if (ctx == null) continue;
      // reverse: true — 1.0 = у ВЕРХНЕГО края (ось ленты идёт снизу вверх).
      await Scrollable.ensureVisible(ctx, alignment: 0.95);
    }

    if (!mounted) return;
    if (_jumpTargetId == id && _highlightedMessageId == null) {
      setState(() => _jumpTargetId = null);
    }
    _scheduleMarkRead();
  }

  /// RenderSliver ленты (для `_newestVisibleMessage`).
  RenderSliverMultiBoxAdaptor? _findListSliver() {
    final root = _listKey.currentContext?.findRenderObject();
    if (root == null) return null;
    RenderSliverMultiBoxAdaptor? found;
    void visit(RenderObject o) {
      if (found != null) return;
      if (o is RenderSliverMultiBoxAdaptor) {
        found = o;
        return;
      }
      o.visitChildren(visit);
    }

    visit(root);
    return found;
  }

  /// V3: самое новое сообщение, которое сейчас видно (хотя бы наполовину)
  /// у нижнего края ленты. Лента reverse: индекс 0 — внизу, смещения
  /// элементов растут вверх. Не вышло посчитать — если лента внизу, это
  /// самое новое, иначе null (ничего не отмечаем).
  ChatMessage? _newestVisibleMessage() {
    if (_messages.isEmpty || !_scrollController.hasClients) return null;
    try {
      final sliver = _findListSliver();
      if (sliver != null) {
        final visibleFrom = sliver.constraints.scrollOffset;
        int? best;
        RenderBox? child = sliver.firstChild;
        while (child != null) {
          final index = sliver.indexOf(child);
          final offset = sliver.childScrollOffset(child);
          if (offset != null && index < _messages.length && child.hasSize) {
            final middle = offset + child.size.height / 2;
            if (middle >= visibleFrom && (best == null || index < best)) {
              best = index;
            }
          }
          child = sliver.childAfter(child);
        }
        if (best != null) return _messages[best];
      }
    } catch (_) {
      // Раскладка ещё не готова — ниже запасной путь.
    }
    final pos = _scrollController.position;
    if (pos.pixels <= pos.minScrollExtent + 40) return _messages.first;
    return null;
  }

  /// Отметить прочитанное — дебаунс 1 с (прокрутка, открытие, новое
  /// сообщение), не на каждый кадр.
  void _scheduleMarkRead() {
    _readDebounce?.cancel();
    _readDebounce = Timer(const Duration(seconds: 1), _flushMarkRead);
  }

  Future<void> _flushMarkRead() async {
    if (!mounted || _isLoading || !_isChatVisible) return;
    final unread = ref.read(clubUnreadProvider.notifier);

    // V3: «прочитано до» — самое новое видимое, если оно новее сохранённого.
    final newest = _newestVisibleMessage();
    final lastReadAt = _lastReadAt;
    final advance = newest != null &&
        (lastReadAt == null || newest.createdAt.isAfter(lastReadAt));
    final upToId = advance ? newest!.id : _lastReadMessageId;

    // readBy (4.11, метрика для Анны) — как раньше, все загруженные. Только
    // вместе с messageId: без него сервер сдвинул бы «прочитано до» к самому
    // новому из списка (так работает 1.0.4).
    final ids = upToId == null
        ? const <String>[]
        : _messages
            .map((m) => m.id)
            .where((id) => !_readSent.contains(id))
            .toList();

    if (advance || ids.isNotEmpty) {
      _readSent.addAll(ids);
      final ok = await ref.read(clubApiServiceProvider).markRead(
            clubMonthId: widget.club.id,
            messageIds: ids,
            upToMessageId: upToId,
          );
      if (!mounted) return;
      if (!ok) {
        _readSent.removeAll(ids);
        return; // сеть — молча, счётчик не трогаем
      }
      if (advance) {
        _lastReadAt = newest!.createdAt;
        _lastReadMessageId = newest.id;
        // CH5: ответы и упоминания, до которых долистала, уже прочитаны.
        final readAt = newest.createdAt;
        final left = _mentionIds.where((id) {
          final m = _messageById(id);
          return m == null || m.createdAt.isAfter(readAt);
        }).toList();
        if (left.length != _mentionIds.length) {
          setState(() => _mentionIds = left);
        }
      }
    }

    // Счётчик вкладки «Чат» = сколько новых осталось ниже видимого.
    final readAt = _lastReadAt;
    final left = readAt == null
        ? 0
        : _messages
            .where((m) =>
                m.createdAt.isAfter(readAt) && !m.isMine(_currentUserId))
            .length;
    unread.setClub(widget.club.id, left);
  }

  void _onScroll() {
    if (!_scrollController.hasClients) return;
    final pos = _scrollController.position;

    final bool nextShow;
    if (_showJumpDown) {
      nextShow = pos.pixels > 120 || _hasMoreAfter;
    } else {
      nextShow = pos.pixels > 300 || _hasMoreAfter;
    }
    if (nextShow != _showJumpDown) {
      setState(() => _showJumpDown = nextShow);
    }

    // V3: прокрутка остановилась на 1 с — отметить видимое прочитанным.
    _scheduleMarkRead();

    if (!_isLoadingMore &&
        _hasMoreBefore &&
        pos.pixels >= pos.maxScrollExtent - 200) {
      _loadMoreBefore();
    }

    if (!_isLoadingAfter && _hasMoreAfter && pos.pixels <= 80) {
      _loadMoreAfter();
    }
  }

  Future<void> _loadMoreBefore() async {
    if (_messages.isEmpty) return;
    setState(() => _isLoadingMore = true);
    try {
      final api = ref.read(clubApiServiceProvider);
      final history = await api.fetchChatHistory(
        clubMonthId: widget.club.id,
        limit: 20,
        before: _messages.last.createdAt,
      );
      if (!mounted) return;
      setState(() {
        final existing = _messages.map((m) => m.id).toSet();
        _messages.addAll(
          _visible(history.messages).where((m) => !existing.contains(m.id)),
        );
        _hasMoreBefore = history.hasMore;
        _isLoadingMore = false;
      });
      _scheduleMarkRead();
    } catch (_) {
      if (!mounted) return;
      setState(() => _isLoadingMore = false);
    }
  }

  Future<void> _loadMoreAfter() async {
    setState(() => _isLoadingAfter = true);
    try {
      final api = ref.read(clubApiServiceProvider);
      final history = await api.fetchChatHistory(
        clubMonthId: widget.club.id,
        limit: 20,
      );
      if (!mounted) return;
      setState(() {
        _messages
          ..clear()
          ..addAll(_visible(history.messages));
        _hasMoreBefore = history.hasMore;
        _hasMoreAfter = false;
        _isLoadingAfter = false;
        _showJumpDown = false;
        _setPins(history.pinnedMessages);
      });
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (_scrollController.hasClients) {
          _scrollController.jumpTo(
            _scrollController.position.minScrollExtent,
          );
        }
      });
    } catch (_) {
      if (!mounted) return;
      setState(() => _isLoadingAfter = false);
    }
  }

  Future<void> _jumpToBottom() async {
    if (_hasMoreAfter) {
      await _loadMoreAfter();
      return;
    }
    _scrollToBottom();
  }

  /* ---------------- CH1: несколько закреплённых ---------------- */

  ChatMessage? get _shownPin =>
      _pins.isEmpty ? null : _pins[_pinCursor.clamp(0, _pins.length - 1)];

  bool _isPinnedId(String id) => _pins.any((m) => m.id == id);

  /// Новый список закрепов (последние первыми). Флаг isPinned у сообщений в
  /// ленте — по списку (от него зависит «Закрепить/Открепить» в меню).
  void _setPins(List<ChatMessage> pins) {
    final visible = _visible(pins).toList();
    final ids = visible.map((m) => m.id).toSet();
    final shownId = _shownPin?.id;
    _pins = visible;
    final keep = shownId == null ? -1 : visible.indexWhere((m) => m.id == shownId);
    _pinCursor = keep >= 0 ? keep : 0;
    for (var i = 0; i < _messages.length; i++) {
      final m = _messages[i];
      final pinned = ids.contains(m.id);
      if (m.isPinned != pinned) _messages[i] = m.copyWith(isPinned: pinned);
    }
  }

  void _removePinLocal(String id) {
    if (_isPinnedId(id)) _setPins(_pins.where((m) => m.id != id).toList());
  }

  /// Пришли id закрепов (ответ /pin или сокет): берём сообщения из ленты и
  /// прежнего списка; если какого-то нет — перечитываем закрепы с сервера.
  Future<void> _applyPinIds(List<String> ids) async {
    final known = <String, ChatMessage>{
      for (final m in _pins) m.id: m,
      for (final m in _messages) m.id: m,
    };
    if (ids.every(known.containsKey)) {
      if (!mounted) return;
      setState(() => _setPins([for (final id in ids) known[id]!]));
      return;
    }
    try {
      final history = await ref
          .read(clubApiServiceProvider)
          .fetchChatHistory(clubMonthId: widget.club.id, limit: 1);
      if (!mounted) return;
      setState(() => _setPins(history.pinnedMessages));
    } catch (_) {
      // Молча: плашка обновится при следующем входе в чат.
    }
  }

  /// Нажатие на плашку: к показанному закрепу, а плашка — на следующий
  /// (более ранний); после самого раннего снова последний.
  void _onPinBannerTap() {
    final pin = _shownPin;
    if (pin == null) return;
    _jumpToMessage(pin.id);
    if (_pins.length > 1) {
      setState(() => _pinCursor = (_pinCursor + 1) % _pins.length);
    }
  }

  Future<void> _openPinnedList() async {
    final id = await showPinnedListSheet(
      context,
      pins: _pins,
      isAdmin: _isAdmin,
      onUnpin: (messageId) => _togglePin(messageId, false),
    );
    if (id != null && mounted) {
      final idx = _pins.indexWhere((m) => m.id == id);
      if (idx >= 0) setState(() => _pinCursor = idx);
      _jumpToMessage(id);
    }
  }

  /* ---------------- CH5: ответы мне и упоминания ---------------- */

  bool _isReplyOrMentionToMe(ChatMessage m) {
    final me = _currentUserId;
    if (me == null) return false;
    if (m.mentions.contains(me)) return true;
    final parentId = m.replyToId;
    if (parentId == null || parentId.isEmpty) return false;
    for (final p in _messages) {
      if (p.id == parentId) return p.isMine(me);
    }
    return false;
  }

  void _jumpToNextMention() {
    if (_mentionIds.isEmpty) return;
    final id = _mentionIds.first;
    setState(() => _mentionIds = _mentionIds.sublist(1));
    _jumpToMessage(id);
  }

  /* ---------------- CH2/CH3: копировать и ссылка ---------------- */

  void _copyText(ChatMessage m) {
    Clipboard.setData(ClipboardData(text: m.text));
    _showInfo('Текст скопирован');
  }

  void _copyLink(ChatMessage m) {
    Clipboard.setData(ClipboardData(text: clubMessageLink(m.id)));
    _showInfo('Ссылка скопирована');
  }

  void _showInfo(String text) {
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(
        content: Text(text),
        duration: const Duration(seconds: 2),
        backgroundColor: AppColors.textPrimary,
        behavior: SnackBarBehavior.floating,
      ));
  }

  /// Превью для карточки ссылки: сообщение из ленты или закрепов.
  ChatMessage? _messageById(String id) {
    for (final m in _messages) {
      if (m.id == id) return m;
    }
    for (final m in _pins) {
      if (m.id == id) return m;
    }
    return null;
  }

  /// Тап по ссылке на сообщение: этот клуб — переход в ленте; другой — через
  /// поиск клуба сообщения (как ссылка снаружи).
  Future<void> _openMessageLink(String messageId) async {
    if (_messageById(messageId) != null) {
      _jumpToMessage(messageId);
      return;
    }
    final clubId =
        await ref.read(clubApiServiceProvider).locateMessage(messageId);
    if (!mounted) return;
    if (clubId == null) {
      _showInfo('Сообщение недоступно');
    } else if (clubId == widget.club.id) {
      _jumpToMessage(messageId);
    } else {
      await openClubMessage(ref, GoRouter.of(context), messageId);
    }
  }

  /// ТОЧНЫЙ переход к сообщению, которое уже есть в ленте.
  ///
  /// 1. Грубый `jumpTo` по доле индекса — цель может быть далеко за пределами
  ///    build-диапазона, и тогда её элемент не построен (ключа нет).
  /// 2. После кадра элемент построен → `ensureVisible` доводит точно.
  ///    Повторяем дважды: высота соседей могла дорасти (картинки/голосовые).
  Future<void> _scrollToTarget(String id) async {
    final idx = _messages.indexWhere((m) => m.id == id);
    if (idx == -1) return;

    // 24.12.2026: подсветка прошлого перехода гаснет через 1,8 с и снимает
    // ключ — если нажать снова раньше, она сбивала новый переход посередине.
    _highlightTimer?.cancel();
    setState(() {
      _highlightedMessageId = null;
      _jumpTargetId = id;
    });

    if (_scrollController.hasClients) {
      final max = _scrollController.position.maxScrollExtent;
      final frac =
          _messages.length <= 1 ? 0.0 : idx / (_messages.length - 1);
      _scrollController.jumpTo((max * frac).clamp(0.0, max));
    }

    // Прыжок по доле индекса неточный: сообщения разной высоты, и цель может
    // оказаться далеко за построенными. Пока её нет — оцениваем место по
    // средней высоте построенных сообщений и докручиваем (до 10 шагов).
    for (var step = 0; step < 10; step++) {
      await WidgetsBinding.instance.endOfFrame;
      if (!mounted || _jumpTargetId != id) return;
      if (_jumpKey.currentContext != null || !_scrollController.hasClients) {
        break;
      }
      final span = _builtSpan();
      if (span == null) continue;
      final count = span.last - span.first + 1;
      final avg = (span.lastEnd - span.firstOffset) / count;
      final double estimate;
      if (idx > span.last) {
        estimate = span.lastEnd + (idx - span.last - 1) * avg;
      } else if (idx < span.first) {
        estimate = span.firstOffset - (span.first - idx) * avg;
      } else {
        continue; // уже среди построенных — ключ будет в следующем кадре
      }
      final pos = _scrollController.position;
      final target =
          estimate.clamp(pos.minScrollExtent, pos.maxScrollExtent).toDouble();
      if ((target - pos.pixels).abs() >= 1) _scrollController.jumpTo(target);
    }

    for (var attempt = 0; attempt < 2; attempt++) {
      final ctx = _jumpKey.currentContext;
      if (ctx == null) break;
      // Лента reverse: 0 — низ экрана, 1.0 — верх. Короткое сообщение ставим
      // чуть выше центра (виден контекст под ним). Длинное (больше половины
      // экрана, например закреп Анны) — началом к верху ленты, иначе
      // открывается его середина или конец.
      var alignment = 0.4;
      final box = ctx.findRenderObject();
      if (box is RenderBox &&
          box.hasSize &&
          _scrollController.hasClients &&
          box.size.height >
              _scrollController.position.viewportDimension * 0.5) {
        alignment = 1.0;
      }
      await Scrollable.ensureVisible(
        ctx,
        alignment: alignment,
        duration: const Duration(milliseconds: 220),
        curve: Curves.easeOut,
      );
      // Второй раз — если высота соседей (картинки, голосовые) доросла.
      await WidgetsBinding.instance.endOfFrame;
      if (!mounted || _jumpTargetId != id) return;
    }

    _highlight(id);
  }

  /// Построенные сейчас сообщения ленты: первый и последний индекс, начало
  /// первого и конец последнего (в координатах прокрутки). null — раскладки
  /// ещё нет.
  ({int first, double firstOffset, int last, double lastEnd})? _builtSpan() {
    final sliver = _findListSliver();
    if (sliver == null) return null;
    int? first;
    int? last;
    var firstOffset = 0.0;
    var lastEnd = 0.0;
    RenderBox? child = sliver.firstChild;
    while (child != null) {
      final index = sliver.indexOf(child);
      final offset = sliver.childScrollOffset(child);
      if (offset != null && child.hasSize && index < _messages.length) {
        if (first == null || index < first) {
          first = index;
          firstOffset = offset;
        }
        if (last == null || index > last) {
          last = index;
          lastEnd = offset + child.size.height;
        }
      }
      child = sliver.childAfter(child);
    }
    if (first == null || last == null) return null;
    return (first: first, firstOffset: firstOffset, last: last, lastEnd: lastEnd);
  }

  Future<void> _jumpToMessage(String? id) async {
    if (id == null || id.isEmpty || _isJumping) return;

    // 1) Сообщение уже в ленте — прыгаем.
    if (_messages.any((m) => m.id == id)) {
      await _scrollToTarget(id);
      return;
    }

    // 2) Нет в ленте — грузим окно контекста с сервера.
    setState(() => _isJumping = true);
    try {
      final api = ref.read(clubApiServiceProvider);
      final ctxResult = await api.fetchChatContext(
        clubMonthId: widget.club.id,
        messageId: id,
        radius: 15,
      );
      if (!mounted) return;

      setState(() {
        _messages
          ..clear()
          ..addAll(_visible(ctxResult.messages));
        _hasMoreBefore = ctxResult.hasMoreBefore;
        _hasMoreAfter = ctxResult.hasMoreAfter;
        _isJumping = false;
      });

      WidgetsBinding.instance.addPostFrameCallback((_) {
        _scrollToTarget(id);
      });
    } on DioException catch (e) {
      if (!mounted) return;
      setState(() => _isJumping = false);
      final code = ClubApiService.errorCodeFromException(e);
      final msg = code == 'NOT_FOUND'
          ? 'Сообщение не найдено или удалено'
          : 'Не удалось перейти к сообщению';
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: Text(msg),
        backgroundColor: AppColors.error,
      ));
    } catch (_) {
      if (!mounted) return;
      setState(() => _isJumping = false);
    }
  }

  void _highlight(String id) {
    _highlightTimer?.cancel();
    setState(() => _highlightedMessageId = id);
    _highlightTimer = Timer(const Duration(milliseconds: 1800), () {
      if (!mounted) return;
      setState(() {
        _highlightedMessageId = null;
        _jumpTargetId = null; // ключ больше не нужен
      });
    });
  }

  void _startReply(ChatMessage m) {
    setState(() => _replyingTo = m);
  }

  void _cancelReply() {
    setState(() => _replyingTo = null);
  }

  String _replyPreviewText(ChatMessage m) {
    if (m.type == ChatMessageType.image) return '🖼 Картинка';
    if (m.type == ChatMessageType.voice) return '🎤 Голосовое сообщение';
    return m.text;
  }

  Future<void> _sendMessage(String text, List<String> mentions) async {
    if (text.trim().isEmpty) return;
    final replyId = _replyingTo?.id;
    if (mounted) _cancelReply();
    try {
      final api = ref.read(clubApiServiceProvider);
      final sent = await api.sendTextMessage(
        clubMonthId: widget.club.id,
        text: text.trim(),
        replyToId: replyId,
        mentions: mentions,
      );
      if (!mounted) return;
      _insertOwnMessage(sent);
    } on DioException catch (e) {
      if (!mounted) return;
      final code = ClubApiService.errorCodeFromException(e);
      String msg;
      if (code == 'LINK_NOT_ALLOWED') {
        msg = 'Ссылки в чате запрещены. Уберите ссылку из сообщения';
      } else if (code == 'FORBIDDEN') {
        msg = 'В архиве нельзя отправлять сообщения';
      } else {
        msg = userMessageFor(e,
            fallback: 'Не удалось отправить. Попробуйте ещё раз');
      }
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: Text(msg),
        backgroundColor: AppColors.error,
      ));
    }
  }

  /// Анна (админ клуба): вместо «Вопрос Анне» у неё кнопка «Вопросы».
  bool get _isAnna =>
      widget.access.kind == ClubAccessKind.admin || _isAdmin;

  /// Цифра на кнопке «Вопросы» у Анны — newCount с сервера. Ошибку глушим:
  /// цифры просто не будет до следующего входа.
  Future<void> _refreshNewQuestionsCount() async {
    try {
      final api = ref.read(clubApiServiceProvider);
      final result = await api.fetchChatQuestions(widget.club.id);
      if (!mounted) return;
      setState(() => _newQuestionsCount = result.newCount);
    } catch (_) {}
  }

  /// Участница: шторка «Вопрос Анне». Вопрос уходит обычным сообщением в чат
  /// с пометкой; шторка возвращает отправленное — ставим его в ленту.
  Future<void> _openAskQuestion() async {
    FocusScope.of(context).unfocus();
    final sent = await showModalBottomSheet<ChatMessage>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (_) => AskQuestionSheet(clubMonthId: widget.club.id),
    );
    if (sent == null || !mounted) return;
    _insertOwnMessage(sent);
  }

  /// Анна: шторка со списком вопросов клуба. Открыла — цифра обнуляется
  /// (на сервере questionsSeenAt = now). Тап по вопросу → переход к
  /// сообщению в ленте с подсветкой (как к закрепу).
  Future<void> _openQuestions() async {
    FocusScope.of(context).unfocus();
    setState(() => _newQuestionsCount = 0);
    final api = ref.read(clubApiServiceProvider);
    unawaited(api.markChatQuestionsSeen(widget.club.id));
    final messageId = await showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (_) => ChatQuestionsSheet(clubMonthId: widget.club.id),
    );
    if (messageId == null || !mounted) return;
    await _jumpToMessage(messageId);
  }

  Future<void> _sendVoice(
    String filePath,
    int durationSec,
    List<int> waveform,
  ) async {
    if (_isUploadingVoice) return;
    setState(() => _isUploadingVoice = true);
    final replyId = _replyingTo?.id;
    try {
      final api = ref.read(clubApiServiceProvider);
      final sent = await api.sendVoiceMessage(
        clubMonthId: widget.club.id,
        filePath: filePath,
        durationSec: durationSec,
        waveform: waveform,
        replyToId: replyId,
      );
      if (mounted) {
        _cancelReply();
        _insertOwnMessage(sent);
      }
    } on DioException catch (e) {
      if (!mounted) return;
      final code = ClubApiService.errorCodeFromException(e);
      String msg;
      if (code == 'VOICE_ADMIN_ONLY') {
        msg = 'Голосовые может отправлять только ведущая клуба';
      } else if (code == 'VALIDATION') {
        msg = 'Запись не прошла проверку. Попробуйте записать ещё раз';
      } else if (code == 'FORBIDDEN') {
        msg = 'В архиве нельзя отправлять сообщения';
      } else {
        msg = userMessageFor(e,
            fallback: 'Не удалось отправить голосовое. Попробуйте ещё раз');
      }
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: Text(msg),
        backgroundColor: AppColors.error,
      ));
    } finally {
      if (mounted) setState(() => _isUploadingVoice = false);
    }
  }

  Future<void> _editMessage(ChatMessage m) async {
    final controller = TextEditingController(text: m.text);
    final newText = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: AppColors.background,
        title: Text('Изменить сообщение', style: AppTypography.sectionHeader),
        content: TextField(
          controller: controller,
          autofocus: true,
          maxLength: 1000,
          minLines: 1,
          maxLines: 6,
          style: AppTypography.body,
          decoration: InputDecoration(
            counterText: '',
            border: OutlineInputBorder(
              borderRadius: BorderRadius.circular(12),
            ),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(),
            child: Text(
              'Отмена',
              style: AppTypography.bodyMedium.copyWith(
                color: AppColors.textSecondary,
              ),
            ),
          ),
          FilledButton(
            style: FilledButton.styleFrom(
              backgroundColor: AppColors.terracotta,
            ),
            onPressed: () => Navigator.of(ctx).pop(controller.text.trim()),
            child: const Text('Сохранить'),
          ),
        ],
      ),
    );

    if (newText == null || newText.isEmpty || !mounted) return;
    if (newText == m.text) return;

    try {
      final api = ref.read(clubApiServiceProvider);
      await api.editMessage(messageId: m.id, text: newText);
    } on DioException catch (e) {
      if (!mounted) return;
      final code = ClubApiService.errorCodeFromException(e);
      String msg;
      if (code == 'LINK_NOT_ALLOWED') {
        msg = 'Ссылки в чате запрещены. Уберите ссылку из сообщения';
      } else if (code == 'EDIT_WINDOW_EXPIRED') {
        msg = 'Прошло больше 15 минут — сообщение нельзя изменить';
      } else if (code == 'FORBIDDEN') {
        msg = 'Это сообщение нельзя редактировать';
      } else {
        msg = userMessageFor(e, fallback: 'Не удалось изменить сообщение');
      }
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: Text(msg),
        backgroundColor: AppColors.error,
      ));
    }
  }

  void _deleteMessage(String messageId) {
    _flushPendingDelete();

    final idx = _messages.indexWhere((m) => m.id == messageId);
    if (idx == -1) return;
    final message = _messages[idx];

    _pendingDeleteMessage = message;
    _pendingDeleteIndex = idx;
    _pendingDeleteWasPinned = _isPinnedId(messageId);
    _pendingDeletePins = _pins;

    // Пометка живёт в ПРОВАЙДЕРЕ — переживёт уход с экрана и обратно, поэтому
    // сообщение не «воскреснет» из истории, пока DELETE в пути.
    ref.read(locallyDeletedMessageIdsProvider.notifier).add(messageId);

    setState(() {
      _messages.removeAt(idx);
      if (_pendingDeleteWasPinned) _removePinLocal(messageId);
    });

    _deleteTimer?.cancel();
    _deleteTimer = Timer(const Duration(seconds: 4), () {
      _commitPendingDelete();
    });

    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(
        SnackBar(
          content: const Text('Сообщение удалено'),
          duration: const Duration(milliseconds: 3800),
          backgroundColor: AppColors.textPrimary,
          behavior: SnackBarBehavior.floating,
          action: SnackBarAction(
            label: 'Отменить',
            textColor: AppColors.terracotta,
            onPressed: _undoPendingDelete,
          ),
        ),
      );
  }

  /// Убрать снекбар «Сообщение удалено» руками (после Flutter 3.44 он перестал
  /// уходить по `duration`).
  void _hideDeleteSnackBar() {
    if (!mounted) return;
    ScaffoldMessenger.of(context).hideCurrentSnackBar();
  }

  void _undoPendingDelete() {
    _deleteTimer?.cancel();
    _deleteTimer = null;
    final message = _pendingDeleteMessage;
    if (message == null) return;

    // Отмена — снимаем пометку, сообщение снова видно.
    ref.read(locallyDeletedMessageIdsProvider.notifier).remove(message.id);

    setState(() {
      final insertAt = _pendingDeleteIndex.clamp(0, _messages.length);
      _messages.insert(insertAt, message);
      if (_pendingDeleteWasPinned) _setPins(_pendingDeletePins);
    });

    _pendingDeleteMessage = null;
    _pendingDeleteIndex = -1;
    _pendingDeleteWasPinned = false;
    _hideDeleteSnackBar();
  }

  void _commitPendingDelete() {
    final message = _pendingDeleteMessage;
    _pendingDeleteMessage = null;
    _pendingDeleteIndex = -1;
    _pendingDeleteWasPinned = false;
    _deleteTimer = null;
    _hideDeleteSnackBar();
    if (message == null) return;
    _sendDeleteRequest(message);
  }

  void _flushPendingDelete() {
    if (_deleteTimer != null && _deleteTimer!.isActive) {
      _deleteTimer!.cancel();
    }
    _deleteTimer = null;
    final message = _pendingDeleteMessage;
    _pendingDeleteMessage = null;
    _pendingDeleteIndex = -1;
    _pendingDeleteWasPinned = false;
    if (message != null) {
      _sendDeleteRequest(message);
    }
  }

  Future<void> _sendDeleteRequest(ChatMessage message) async {
    try {
      final api = ref.read(clubApiServiceProvider);
      await api.deleteMessage(message.id);
    } on DioException catch (e) {
      if (!mounted) return;
      // Сервер не принял удаление — снимаем пометку и возвращаем сообщение.
      ref.read(locallyDeletedMessageIdsProvider.notifier).remove(message.id);
      setState(() {
        if (!_messages.any((m) => m.id == message.id)) {
          _messages.insert(0, message);
        }
      });
      final code = ClubApiService.errorCodeFromException(e);
      final msg = code == 'FORBIDDEN'
          ? 'Это сообщение нельзя удалить'
          : userMessageFor(e, fallback: 'Не удалось удалить сообщение');
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: Text(msg),
        backgroundColor: AppColors.error,
      ));
    }
  }

  Future<void> _togglePin(String messageId, bool pin) async {
    try {
      final api = ref.read(clubApiServiceProvider);
      final ids = await api.pinMessage(
        clubMonthId: widget.club.id,
        messageId: messageId,
        pinned: pin,
      );
      if (mounted) {
        await _applyPinIds(ids);
        // Только что закреплённое — на плашку.
        if (pin && mounted) setState(() => _pinCursor = 0);
      }
    } on DioException catch (e) {
      if (!mounted) return;
      final code = ClubApiService.errorCodeFromException(e);
      final msg = code == 'FORBIDDEN'
          ? 'Закреплять может только ведущая клуба'
          : userMessageFor(e, fallback: 'Не удалось изменить закреп');
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: Text(msg),
        backgroundColor: AppColors.error,
      ));
    }
  }

  Future<void> _toggleReaction(String messageId, String emoji) async {
    final uid = _currentUserId;
    if (uid == null) return;

    final idx = _messages.indexWhere((m) => m.id == messageId);
    if (idx == -1) return;
    final original = _messages[idx];

    final reactions = original.reactions
        .map((r) => MessageReaction(
              emoji: r.emoji,
              userIds: List<String>.from(r.userIds),
            ))
        .toList();

    bool hadThisEmoji = false;
    for (final r in reactions) {
      if (r.userIds.remove(uid) && r.emoji == emoji) {
        hadThisEmoji = true;
      }
    }
    if (!hadThisEmoji) {
      final existing = reactions.where((r) => r.emoji == emoji).toList();
      if (existing.isNotEmpty) {
        existing.first.userIds.add(uid);
      } else {
        reactions.add(MessageReaction(emoji: emoji, userIds: [uid]));
      }
    }
    final cleaned = reactions.where((r) => r.userIds.isNotEmpty).toList();

    setState(() {
      _messages[idx] = original.copyWith(reactions: cleaned);
    });
    HapticFeedback.selectionClick();

    try {
      final api = ref.read(clubApiServiceProvider);
      await api.toggleReaction(messageId: messageId, emoji: emoji);
    } on DioException catch (e) {
      if (!mounted) return;
      final curIdx = _messages.indexWhere((m) => m.id == messageId);
      if (curIdx != -1) {
        setState(() => _messages[curIdx] = original);
      }
      final msg =
          userMessageFor(e, fallback: 'Не удалось поставить реакцию');
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: Text(msg),
        backgroundColor: AppColors.error,
      ));
    }
  }

  Future<void> _onAttachImage() async {
    final source = await _showImageSourceSheet();
    if (source == null || !mounted) return;

    XFile? picked;
    try {
      picked = await _imagePicker.pickImage(
        source: source,
        maxWidth: 2000,
        maxHeight: 2000,
        imageQuality: 85,
      );
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
        content: Text('Не удалось открыть фото'),
        backgroundColor: AppColors.error,
      ));
      return;
    }

    if (picked == null || !mounted) return;

    final caption = await _showImagePreviewDialog(File(picked.path));
    if (caption == null || !mounted) return;

    await _uploadImage(picked.path, caption);
  }

  Future<ImageSource?> _showImageSourceSheet() {
    return showModalBottomSheet<ImageSource>(
      context: context,
      backgroundColor: AppColors.cardBackground,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(16)),
      ),
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const SizedBox(height: 8),
            ListTile(
              leading: const Icon(Icons.photo_library_outlined,
                  color: AppColors.terracotta),
              title: Text('Выбрать из галереи', style: AppTypography.body),
              onTap: () => Navigator.of(ctx).pop(ImageSource.gallery),
            ),
            ListTile(
              leading: const Icon(Icons.camera_alt_outlined,
                  color: AppColors.terracotta),
              title: Text('Сделать фото', style: AppTypography.body),
              onTap: () => Navigator.of(ctx).pop(ImageSource.camera),
            ),
            const SizedBox(height: 8),
          ],
        ),
      ),
    );
  }

  Future<String?> _showImagePreviewDialog(File file) {
    final captionController = TextEditingController();
    return showDialog<String>(
      context: context,
      builder: (ctx) => Dialog(
        backgroundColor: AppColors.background,
        insetPadding: const EdgeInsets.all(20),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ClipRRect(
              borderRadius:
                  const BorderRadius.vertical(top: Radius.circular(8)),
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxHeight: 360),
                child: Image.file(file, fit: BoxFit.contain),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
              child: TextField(
                controller: captionController,
                maxLength: 1000,
                minLines: 1,
                maxLines: 3,
                style: AppTypography.body,
                decoration: InputDecoration(
                  hintText: 'Добавить подпись (необязательно)',
                  hintStyle: AppTypography.body.copyWith(
                    color: AppColors.textPlaceholder,
                  ),
                  counterText: '',
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(12),
                  ),
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
              child: Row(
                children: [
                  Expanded(
                    child: TextButton(
                      onPressed: () => Navigator.of(ctx).pop(),
                      child: Text(
                        'Отмена',
                        style: AppTypography.bodyMedium.copyWith(
                          color: AppColors.textSecondary,
                        ),
                      ),
                    ),
                  ),
                  Expanded(
                    child: FilledButton(
                      style: FilledButton.styleFrom(
                        backgroundColor: AppColors.terracotta,
                      ),
                      onPressed: () =>
                          Navigator.of(ctx).pop(captionController.text.trim()),
                      child: const Text('Отправить'),
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _uploadImage(String filePath, String caption) async {
    setState(() => _isUploadingImage = true);
    final replyId = _replyingTo?.id;
    try {
      final api = ref.read(clubApiServiceProvider);
      final sent = await api.sendImageMessage(
        clubMonthId: widget.club.id,
        filePath: filePath,
        caption: caption,
        replyToId: replyId,
      );
      if (mounted) {
        _cancelReply();
        _insertOwnMessage(sent);
      }
    } on DioException catch (e) {
      if (!mounted) return;
      final code = ClubApiService.errorCodeFromException(e);
      String msg;
      if (code == 'LINK_NOT_ALLOWED') {
        msg = 'Ссылки в чате запрещены. Уберите ссылку из подписи';
      } else if (code == 'VALIDATION') {
        msg = 'Файл слишком большой или неподдерживаемый формат';
      } else if (code == 'FORBIDDEN') {
        msg = 'В архиве нельзя отправлять сообщения';
      } else {
        msg = userMessageFor(e,
            fallback: 'Не удалось отправить фото. Попробуйте ещё раз');
      }
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: Text(msg),
        backgroundColor: AppColors.error,
      ));
    } finally {
      if (mounted) setState(() => _isUploadingImage = false);
    }
  }

  /// Пожаловаться на сообщение (+ по желанию заблокировать автора).
  Future<void> _reportMessage(ChatMessage m) async {
    final canBlock = !_authorIsAdmin(m) && !m.isMine(_currentUserId);

    final result = await _showReportSheet(
      authorName: m.author.name,
      canBlock: canBlock,
    );
    if (result == null || !mounted) return;

    try {
      final api = ref.read(clubApiServiceProvider);
      await api.reportMessage(messageId: m.id, reason: result.reason);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
        content: Text('Жалоба отправлена. Мы рассмотрим её в ближайшее время'),
        backgroundColor: AppColors.success,
      ));
    } on DioException catch (e) {
      if (!mounted) return;
      final code = ClubApiService.errorCodeFromException(e);
      final msg = code == 'DUPLICATE_KEY'
          ? 'Вы уже жаловались на это сообщение'
          : 'Не удалось отправить жалобу';
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: Text(msg),
        backgroundColor: AppColors.error,
      ));
    }

    if (result.block && mounted) {
      await _blockAuthor(m.author.id, m.author.name);
    }
  }

  /// Заблокировать участницу: сервер + локальный блок-лист + чистка ленты.
  Future<void> _blockAuthor(String userId, String name) async {
    try {
      await ref.read(blockedIdsProvider.notifier).block(userId);
      if (!mounted) return;

      setState(() {
        _messages.removeWhere((m) => m.author.id == userId);
        _setPins(_pins.where((m) => m.author.id != userId).toList());
        if (_replyingTo != null && _replyingTo!.author.id == userId) {
          _replyingTo = null;
        }
      });

      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: Text(
          'Вы заблокировали $name. Её сообщения больше не показываются. '
          'Разблокировать можно в профиле',
        ),
        backgroundColor: AppColors.textPrimary,
      ));
    } on DioException catch (e) {
      if (!mounted) return;
      final code = ClubApiService.errorCodeFromException(e);
      final msg = code == 'VALIDATION_ERROR'
          ? 'Этого участника нельзя заблокировать'
          : 'Не удалось заблокировать. Попробуйте ещё раз';
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: Text(msg),
        backgroundColor: AppColors.error,
      ));
    }
  }

  /// Шторка жалобы: 5 причин + тумблер «Заблокировать участницу» (A1).
  Future<_ReportResult?> _showReportSheet({
    required String authorName,
    required bool canBlock,
  }) {
    const reasons = <Map<String, String>>[
      {'code': 'spam', 'label': 'Спам'},
      {'code': 'inappropriate', 'label': 'Неуместный контент'},
      {'code': 'offensive', 'label': 'Оскорбления'},
      {'code': 'copyright', 'label': 'Нарушение авторских прав'},
      {'code': 'other', 'label': 'Другое'},
    ];

    bool block = false;

    return showModalBottomSheet<_ReportResult>(
      context: context,
      backgroundColor: AppColors.cardBackground,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(16)),
      ),
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheetState) => SafeArea(
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 8),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(20, 12, 20, 8),
                  child: Text(
                    'Причина жалобы',
                    style: AppTypography.sectionHeader,
                  ),
                ),
                if (canBlock) ...[
                  SwitchListTile.adaptive(
                    value: block,
                    activeColor: AppColors.terracotta,
                    title: Text(
                      'Заблокировать $authorName',
                      style: AppTypography.body,
                    ),
                    subtitle: Text(
                      'Вы не будете видеть её сообщения в чате',
                      style: AppTypography.caption,
                    ),
                    onChanged: (v) => setSheetState(() => block = v),
                  ),
                  const Divider(height: 1),
                ],
                ...reasons.map(
                  (r) => ListTile(
                    title: Text(r['label']!, style: AppTypography.body),
                    onTap: () => Navigator.of(ctx).pop(
                      _ReportResult(reason: r['code']!, block: block),
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  bool _authorIsAdmin(ChatMessage m) => _adminIds.contains(m.author.id);

  @override
  Widget build(BuildContext context) {
    // CH2/CH4: запрос перехода (поиск, ссылка), пока чат уже открыт.
    ref.listen<ChatJumpRequest?>(chatJumpRequestProvider, (_, next) {
      if (next == null || next.clubMonthId != widget.club.id || _isLoading) {
        return;
      }
      ref.read(chatJumpRequestProvider.notifier).state = null;
      _jumpToMessage(next.messageId);
    });

    // Подписка на блок-лист и на список удалённых мной: если они изменились
    // (например, разблокировали в профиле) — лента перерисуется.
    ref.watch(blockedIdsProvider);
    ref.watch(locallyDeletedMessageIdsProvider);

    if (_isLoading) {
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

    if (_hasError) {
      return ErrorView(
        message: 'Не удалось загрузить чат',
        onRetry: () {
          setState(() {
            _isLoading = true;
            _hasError = false;
          });
          _bootstrap();
        },
      );
    }

    final pinned = _shownPin;
    final unreadBelow =
        ref.watch(clubUnreadProvider).forClub(widget.club.id);

    return Container(
      color: AppColors.background,
      child: Column(
        children: [
          if (pinned != null)
            PinnedMessageBanner(
              message: pinned,
              index: _pinCursor.clamp(0, _pins.length - 1),
              total: _pins.length,
              onTap: _onPinBannerTap,
              onShowAll: _openPinnedList,
            ),
          Expanded(
            child: Stack(
              children: [
                GestureDetector(
                  behavior: HitTestBehavior.translucent,
                  onTap: () => FocusScope.of(context).unfocus(),
                  child: _messages.isEmpty
                      ? _EmptyChat()
                      : ListView.builder(
                          key: _listKey,
                          controller: _scrollController,
                          reverse: true,
                          keyboardDismissBehavior:
                              ScrollViewKeyboardDismissBehavior.onDrag,
                          cacheExtent: 600,
                          padding: const EdgeInsets.symmetric(
                            horizontal: 12,
                            vertical: 8,
                          ),
                          itemCount:
                              _messages.length + (_isLoadingMore ? 1 : 0),
                          itemBuilder: (context, index) {
                            if (_isLoadingMore &&
                                index == _messages.length) {
                              return const Padding(
                                key: ValueKey('chat-loader-before'),
                                padding: EdgeInsets.symmetric(vertical: 16),
                                child: Center(
                                  child: SizedBox(
                                    width: 20,
                                    height: 20,
                                    child: CircularProgressIndicator(
                                      strokeWidth: 2,
                                      color: AppColors.terracotta,
                                    ),
                                  ),
                                ),
                              );
                            }
                            final m = _messages[index];
                            final isMine = m.isMine(_currentUserId);
                            final bool isOldest =
                                index == _messages.length - 1;
                            final bool showDateHeader = isOldest ||
                                !_sameDay(m.createdAt,
                                    _messages[index + 1].createdAt);
                            final bool prevSameAuthor = !isOldest &&
                                !showDateHeader &&
                                _messages[index + 1].author.id ==
                                    m.author.id;
                            final bool showAvatar = !prevSameAuthor;
                            final bubble = ChatMessageBubble(
                              message: m,
                              currentUserId: _currentUserId,
                              isHighlighted:
                                  _highlightedMessageId == m.id,
                              isAdmin: _isAdmin,
                              authorIsAdmin: _authorIsAdmin(m),
                              showAvatar: showAvatar,
                              onReactionTap: (emoji) =>
                                  _toggleReaction(m.id, emoji),
                              onReply: () => _startReply(m),
                              onEdit:
                                  isMine ? () => _editMessage(m) : null,
                              onDelete: isMine
                                  ? () => _deleteMessage(m.id)
                                  : null,
                              onReplyTap: m.hasReply
                                  ? () => _jumpToMessage(m.replyToId)
                                  : null,
                              // F7 (30.11.2026): аватар → профиль участницы.
                              onAuthorTap: m.author.id.isEmpty
                                  ? null
                                  : () => GoRouter.of(context)
                                      .push(Routes.userProfile(m.author.id)),
                              onReport: isMine
                                  ? null
                                  : () => _reportMessage(m),
                              onPinToggle: _isAdmin
                                  ? (pin) => _togglePin(m.id, pin)
                                  : null,
                              onCopy: () => _copyText(m),
                              onCopyLink: () => _copyLink(m),
                              onMessageLinkTap: _openMessageLink,
                              linkPreviewFor: _messageById,
                            );

                            // V3: плашка «Новые сообщения» над первым
                            // непрочитанным (под датой, если она есть).
                            final bool showNewHeader =
                                m.id == _firstUnreadId;
                            final Widget content =
                                showDateHeader || showNewHeader
                                    ? Column(
                                        crossAxisAlignment:
                                            CrossAxisAlignment.stretch,
                                        children: [
                                          if (showDateHeader)
                                            _DateSeparator(
                                              label: _formatDateLabel(
                                                  m.createdAt),
                                            ),
                                          if (showNewHeader)
                                            const _NewMessagesSeparator(),
                                          bubble,
                                        ],
                                      )
                                    : bubble;

                            // ⛔️ ValueKey ОБЯЗАТЕЛЕН на каждом элементе.
                            // GlobalKey — РОВНО НА ОДНОМ: цель прыжка.
                            return RepaintBoundary(
                              key: ValueKey(m.id),
                              child: m.id == _jumpTargetId
                                  ? KeyedSubtree(
                                      key: _jumpKey,
                                      child: content,
                                    )
                                  : content,
                            );
                          },
                        ),
                ),

                if (_isJumping)
                  const Positioned.fill(
                    child: ColoredBox(
                      color: Color(0x11000000),
                      child: Center(
                        child: SizedBox(
                          width: 28,
                          height: 28,
                          child: CircularProgressIndicator(
                            strokeWidth: 2.5,
                            color: AppColors.terracotta,
                          ),
                        ),
                      ),
                    ),
                  ),

                if (_showJumpDown || _mentionIds.isNotEmpty)
                  Positioned(
                    right: 16,
                    bottom: 16,
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        // CH5: «@» — к следующему ответу мне / упоминанию.
                        if (_mentionIds.isNotEmpty)
                          _MentionsButton(
                            count: _mentionIds.length,
                            onTap: _jumpToNextMention,
                          ),
                        if (_mentionIds.isNotEmpty && _showJumpDown)
                          const SizedBox(height: 10),
                        if (_showJumpDown)
                          _JumpDownButton(
                            onTap: _jumpToBottom,
                            hasNewer: _hasMoreAfter,
                            // CH6: сколько новых ниже, вместо точки.
                            count: unreadBelow,
                          ),
                      ],
                    ),
                  ),
              ],
            ),
          ),
          if (_isUploadingImage)
            Container(
              width: double.infinity,
              color: AppColors.surfaceLight,
              padding: const EdgeInsets.symmetric(vertical: 8),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  const SizedBox(
                    width: 16,
                    height: 16,
                    child: CircularProgressIndicator(
                      strokeWidth: 2,
                      color: AppColors.terracotta,
                    ),
                  ),
                  const SizedBox(width: 10),
                  Text('Отправка фото...', style: AppTypography.caption),
                ],
              ),
            ),
          if (_isUploadingVoice)
            Container(
              width: double.infinity,
              color: AppColors.surfaceLight,
              padding: const EdgeInsets.symmetric(vertical: 8),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  const SizedBox(
                    width: 16,
                    height: 16,
                    child: CircularProgressIndicator(
                      strokeWidth: 2,
                      color: AppColors.terracotta,
                    ),
                  ),
                  const SizedBox(width: 10),
                  Text('Отправка голосового...',
                      style: AppTypography.caption),
                ],
              ),
            ),
          ChatInput(
            canPost: widget.access.canPost,
            isMuted: widget.access.isMuted,
            mutedUntil: widget.access.mutedUntil,
            isArchive: widget.access.kind == ClubAccessKind.archive,
            mentionable: _mentionable,
            isAdmin: _isAdmin,
            onSend: _sendMessage,
            onSendVoice: _isAdmin ? _sendVoice : null,
            onAttachImage: _onAttachImage,
            replyToName: _replyingTo?.author.name,
            replyToText: _replyingTo == null
                ? null
                : _replyPreviewText(_replyingTo!),
            onCancelReply: _replyingTo == null ? null : _cancelReply,
            // 15.11.2026: участнице — «Вопрос Анне», Анне — «Вопросы» с цифрой.
            onAskQuestion: _isAnna ? null : _openAskQuestion,
            onOpenQuestions: _isAnna ? _openQuestions : null,
            newQuestionsCount: _newQuestionsCount,
          ),
        ],
      ),
    );
  }
}

/// Плавающая кнопка «вниз».
class _JumpDownButton extends StatelessWidget {
  const _JumpDownButton({
    required this.onTap,
    required this.hasNewer,
    this.count = 0,
  });
  final VoidCallback onTap;
  final bool hasNewer;

  /// CH6 (1.0.8): сколько новых сообщений ниже. 0 — без числа (точка, если
  /// ниже ещё не загружено).
  final int count;

  @override
  Widget build(BuildContext context) {
    return _RoundChatButton(
      onTap: onTap,
      semanticLabel: count > 0 ? 'Вниз, новых: $count' : 'Вниз',
      badge: count > 0 ? (count > 99 ? '99+' : '$count') : null,
      dot: count == 0 && hasNewer,
      child: const Icon(
        Icons.keyboard_arrow_down,
        color: AppColors.textSecondary,
        size: 26,
      ),
    );
  }
}

/// CH5 (1.0.8): «@» — непрочитанные ответы мне и упоминания.
class _MentionsButton extends StatelessWidget {
  const _MentionsButton({required this.count, required this.onTap});
  final int count;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return _RoundChatButton(
      onTap: onTap,
      semanticLabel: 'Ответы вам и упоминания: $count',
      badge: count > 99 ? '99+' : '$count',
      child: Text(
        '@',
        style: AppTypography.bodyLargeMedium.copyWith(
          color: AppColors.terracotta,
          fontSize: 19,
          fontWeight: FontWeight.w700,
          height: 1.0,
        ),
      ),
    );
  }
}

/// Круглая кнопка над полем ввода (вниз, «@») со счётчиком в углу.
class _RoundChatButton extends StatelessWidget {
  const _RoundChatButton({
    required this.onTap,
    required this.child,
    required this.semanticLabel,
    this.badge,
    this.dot = false,
  });
  final VoidCallback onTap;
  final Widget child;
  final String semanticLabel;
  final String? badge;
  final bool dot;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      label: semanticLabel,
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          Material(
            color: AppColors.cardBackground,
            shape: const CircleBorder(),
            elevation: 3,
            child: InkWell(
              customBorder: const CircleBorder(),
              onTap: onTap,
              child: SizedBox(
                width: 44,
                height: 44,
                child: Center(child: child),
              ),
            ),
          ),
          if (dot)
            Positioned(
              top: 6,
              right: 6,
              child: Container(
                width: 9,
                height: 9,
                decoration: const BoxDecoration(
                  color: AppColors.terracotta,
                  shape: BoxShape.circle,
                ),
              ),
            ),
          if (badge != null)
            Positioned(
              top: -4,
              right: -4,
              child: IgnorePointer(
                child: Container(
                  constraints: const BoxConstraints(minWidth: 18),
                  height: 18,
                  padding: const EdgeInsets.symmetric(horizontal: 4),
                  decoration: BoxDecoration(
                    color: AppColors.terracotta,
                    borderRadius: BorderRadius.circular(9),
                  ),
                  alignment: Alignment.center,
                  child: MediaQuery.withNoTextScaling(
                    child: Text(
                      badge!,
                      style: const TextStyle(
                        color: Colors.white,
                        fontSize: 11,
                        fontWeight: FontWeight.w700,
                        height: 1.0,
                      ),
                    ),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// Пустой чат.
class _EmptyChat extends StatelessWidget {
  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(32),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Icon(
              Icons.chat_bubble_outline,
              size: 48,
              color: AppColors.textTertiary,
            ),
            const SizedBox(height: 12),
            Text(
              'Пока никто не написал',
              style: AppTypography.bodyMedium.copyWith(
                color: AppColors.textSecondary,
              ),
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: 4),
            Text(
              'Будьте первой — поделитесь впечатлениями от книги',
              style: AppTypography.caption,
              textAlign: TextAlign.center,
            ),
          ],
        ),
      ),
    );
  }
}

/// Плашка «Новые сообщения» над первым непрочитанным (V3, 1.0.5).
class _NewMessagesSeparator extends StatelessWidget {
  const _NewMessagesSeparator();

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: Row(
        children: [
          Expanded(
            child: Container(
              height: 1,
              color: AppColors.terracotta.withOpacity(0.35),
            ),
          ),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 10),
            child: Text(
              'Новые сообщения',
              style: AppTypography.small.copyWith(
                color: AppColors.terracotta,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
          Expanded(
            child: Container(
              height: 1,
              color: AppColors.terracotta.withOpacity(0.35),
            ),
          ),
        ],
      ),
    );
  }
}

/// Разделитель даты по центру ленты.
class _DateSeparator extends StatelessWidget {
  const _DateSeparator({required this.label});
  final String label;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 10),
      child: Center(
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 3),
          decoration: BoxDecoration(
            color: AppColors.surfaceMedium,
            borderRadius: BorderRadius.circular(12),
          ),
          child: Text(
            label,
            style: AppTypography.small.copyWith(
              color: AppColors.textTertiary,
              fontWeight: FontWeight.w500,
            ),
          ),
        ),
      ),
    );
  }
}

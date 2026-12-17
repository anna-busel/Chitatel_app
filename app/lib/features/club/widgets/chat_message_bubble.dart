import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../models/chat_message.dart';
import '../../../shared/widgets/fit_or_scroll.dart';
import '../providers/chat_jump_provider.dart';
import 'voice_player.dart';

/// 6 разрешённых реакций. Должен совпадать с ALLOWED_REACTIONS
/// в server/src/models/ChatMessage.js (белый список v5).
const List<String> kAllowedReactions = ['❤️', '👍', '🔥', '👏', '🥲', '🙏'];

/// Построить Text с подсветкой @упоминаний (4.9). Слова вида @Имя
/// красятся terracotta + жирным (на тёмном фоне своего сообщения —
/// белым жирным, чтобы читалось). Остальной текст — обычный.
///
/// ОПТИМИЗАЦИЯ (чат-лаг 11.07.2026): если в тексте нет '@' — сразу обычный
/// Text без RegExp. 99% сообщений без упоминаний, а этот разбор гонялся на
/// каждый build каждого пузыря при прокрутке.
Widget buildMentionText(
  String text, {
  required Color baseColor,
  required bool isMine,
}) {
  final baseStyle = AppTypography.body.copyWith(color: baseColor);
  if (!text.contains('@')) {
    return Text(text, style: baseStyle);
  }

  final mentionStyle = AppTypography.body.copyWith(
    color: isMine ? Colors.white : AppColors.terracotta,
    fontWeight: FontWeight.w700,
  );

  // @ + буквы/цифры/_ + опц. один пробел + ещё буквы (для «@Имя Фамилия»).
  final re = RegExp(
    r'@[A-Za-zА-Яа-яЁё0-9_]+(?:\s[A-ZА-ЯЁ][A-Za-zА-Яа-яЁё0-9_]+)?',
  );

  final spans = <InlineSpan>[];
  int last = 0;
  for (final m in re.allMatches(text)) {
    if (m.start > last) {
      spans.add(TextSpan(text: text.substring(last, m.start), style: baseStyle));
    }
    spans.add(TextSpan(text: m.group(0), style: mentionStyle));
    last = m.end;
  }
  if (last < text.length) {
    spans.add(TextSpan(text: text.substring(last), style: baseStyle));
  }
  if (spans.isEmpty) {
    return Text(text, style: baseStyle);
  }
  return RichText(text: TextSpan(children: spans));
}

/// Рамка чужого пузыря (ОПТИМИЗАЦИЯ чат-лага 11.07.2026).
///
/// Раньше чужие пузыри рисовались с boxShadow (AppColors.cardShadow) — тень
/// с размытием на КАЖДОМ сообщении, самая дорогая операция отрисовки, и
/// главный источник «вязкого» скролла. Заменена на тонкую рамку 1px
/// (AppColors.border) — визуально пузырь так же отделён от бумажного фона,
/// но кадр дешевеет радикально (Telegram-подход: у него теней на пузырях нет).
/// У сообщений Анны (автор-админ) рамка целиком терракотовая, у остальных —
/// серая. Обе ОДНОРОДНЫЕ (одинаковый цвет и толщина со всех сторон).
///
/// БАГ 25.09.2026: раньше у админа рамка была неоднородной — полоска 2.5px
/// слева, серые остальные стороны. Flutter запрещает такое вместе со
/// скруглением углов: BoxDecoration в debug-сборке бросает исключение
/// «A borderRadius can only be given for a uniform Border», отрисовка
/// содержимого пузыря обрывается, и сообщения Анны показывались пустыми
/// (фон и время есть, имя и текст нет). В релизной сборке проверка
/// отключена, поэтому на iOS баг был не виден.
Border? _bubbleBorder({required bool isMine, required bool adminAuthor}) {
  if (isMine) return null;
  if (adminAuthor) {
    return const Border.fromBorderSide(
      BorderSide(color: AppColors.terracotta, width: 1),
    );
  }
  return const Border.fromBorderSide(
    BorderSide(color: AppColors.border, width: 1),
  );
}

/// Bubble одного сообщения в чате.
///
/// Логика стиля:
/// - Своё сообщение — справа, terracotta фон, белый текст, без аватара
/// - Чужое — слева, бежевый фон + тонкая рамка (без тени — оптимизация 11.07),
///   тёмный текст, с круглым аватаром-инициалом
/// - Удалённое (deletedAt != null) — серый курсив «Сообщение удалено»
/// - Reply preview — компактная полоска (1 строка) сверху bubble с цитатой
///   родителя. Берётся из message.replySnapshot (приходит с сервера populated,
///   самодостаточно — НЕ ищем родителя в загруженном списке). Тап по превью →
///   onReplyTap (переход к оригиналу в chat_tab, с догрузкой контекста).
/// - Edited badge — «изменено» после времени
/// - @упоминания в тексте — подсвечены (buildMentionText), 4.9
/// - Голосовое (type=voice) — VoicePlayer (play/pause + waveform), 4.12
/// - Реакции — ряд чипов под bubble (эмодзи + счётчик, свои подсвечены)
/// - isHighlighted — временная подсветка (после перехода к закрепу/reply),
///   снимается таймером в chat_tab. Рисуется через foregroundDecoration
///   ПОВЕРХ пузыря (оптимизация 11.07: раньше был AnimatedContainer с
///   постоянной прозрачной рамкой 2.5px на каждом сообщении; теперь декорация
///   создаётся только когда подсветка реально включена, layout не дёргается).
///
/// КЛИПЫ (оптимизация чат-лага 12.07.2026): скругление картинок в ленте —
/// Clip.hardEdge вместо Clip.antiAlias. Clip-операции — одна из самых дорогих
/// вещей в элементах списков (официальная рекомендация Flutter — минимизировать
/// клипы в списках); antiAlias дополнительно сглаживает каждый пиксель дуги на
/// каждом кадре. На фотографиях разница неразличима (ступенька в 1px тонет в
/// пестроте фото). Аватары (ClipOval) НЕ трогаем — они маленькие, там
/// сглаживание заметно.
///
/// Скругления пузырей — 18px (редизайн чата 28.06, мягче) с асимметричным
/// «хвостиком»: свой пузырь острый снизу-справа (4px), чужой — снизу-слева,
/// чтобы визуально «указывал» на отправителя (как в Telegram/iMessage).
///
/// Картинки (4.6, как в Telegram):
/// - БЕЗ подписи → bubble = сама картинка, без цветного фона и padding,
///   скруглена. Никакой «оранжевой рамки».
/// - С подписью → картинка сверху во всю ширину bubble (скруглены верхние
///   углы, без padding), подпись снизу на цветном фоне с padding.
/// Время/edited/pin для картинок — поверх картинки на полупрозрачной подложке
/// (если нет подписи) либо в строке подписи (если есть).
/// Картинки кэшируются на диск (CachedNetworkImage) — после первого показа
/// берутся локально, мгновенно, без сети (как в Telegram). signed URL картинок
/// фиксированный (стабильный), поэтому кэш по URL работает между заходами.
///
/// Long-press на bubble → контекстное меню (как в Telegram): всплывает по
/// центру с анимацией увеличения (showGeneralDialog + ScaleTransition), а не
/// выезжает снизу. Ряд 6 эмодзи-реакций сверху, ниже действия:
/// - «Ответить» (всем)
/// - «Изменить» (своим, не voice)
/// - «Удалить» (своим)
/// - «Закрепить»/«Открепить» (только админ — Анна, 4.10)
/// - «Пожаловаться» (чужим)
///
/// Клавиатура (как в Telegram): при долгом тапе клавиатура закрывается ДО
/// показа меню (иначе при последующем диалоге «Удалить?» клавиатура дёргано
/// анимируется на фоне). Если действие — «Ответить», после закрытия меню
/// фокус возвращается в поле ввода (продолжаешь печатать ответ).
class ChatMessageBubble extends StatelessWidget {
  const ChatMessageBubble({
    super.key,
    required this.message,
    required this.currentUserId,
    this.isHighlighted = false,
    this.isAdmin = false,
    this.authorIsAdmin = false,
    this.showAvatar = true,
    this.onReactionTap,
    this.onReport,
    this.onReply,
    this.onEdit,
    this.onDelete,
    this.onReplyTap,
    this.onAuthorTap,
    this.onPinToggle,
    this.onCopy,
    this.onCopyLink,
    this.onMessageLinkTap,
    this.linkPreviewFor,
  });

  final ChatMessage message;
  final String? currentUserId;

  /// CH3 (1.0.8): «Копировать» текст в меню. null — пункта нет.
  final VoidCallback? onCopy;

  /// CH2 (1.0.8): «Скопировать ссылку» на это сообщение. null — пункта нет.
  final VoidCallback? onCopyLink;

  /// CH2: тап по карточке ссылки на сообщение клуба в тексте.
  final void Function(String messageId)? onMessageLinkTap;

  /// CH2: сообщение по id для превью карточки ссылки (если оно уже загружено).
  final ChatMessage? Function(String messageId)? linkPreviewFor;

  /// Временная подсветка после перехода к этому сообщению (закреп/reply).
  /// Управляется таймером в chat_tab (выставляется на ~1.8 сек).
  final bool isHighlighted;

  /// Текущий юзер — админ (Анна). Только тогда в меню есть «Закрепить» (4.10).
  final bool isAdmin;

  /// Автор ЭТОГО сообщения — админ (Анна). Тогда у чужого сообщения рисуем
  /// бейдж «АВТОР КЛУБА» рядом с именем и терракотовую рамку пузыря (редизайн
  /// чата 28.06). Вычисляется в chat_tab по списку админов (_adminIds).
  final bool authorIsAdmin;

  /// Показывать аватар слева (у чужих сообщений). false — для сообщения в
  /// середине серии того же автора: аватар скрыт, слева пустой отступ 32px,
  /// чтобы пузырь не «прыгал» по горизонтали (редизайн чата 28.06, как в
  /// Telegram). Вычисляется в chat_tab по соседнему сообщению.
  final bool showAvatar;

  /// Тап по эмодзи (тап по чипу реакции или выбор в меню).
  final void Function(String emoji)? onReactionTap;

  /// «Пожаловаться» в меню (только для чужих).
  final VoidCallback? onReport;

  /// «Ответить» в меню (для всех сообщений).
  final VoidCallback? onReply;

  /// «Изменить» в меню (только для своих text/image).
  final VoidCallback? onEdit;

  /// «Удалить» в меню (только для своих).
  final VoidCallback? onDelete;

  /// Тап по reply-превью → переход к оригинальному сообщению.
  final VoidCallback? onReplyTap;

  /// Тап по аватару автора → профиль участницы (F7, 30.11.2026).
  final VoidCallback? onAuthorTap;

  /// Закрепить/открепить (4.10). Передаётся только для админа. Аргумент —
  /// новое состояние (true = закрепить, false = открепить).
  final void Function(bool pin)? onPinToggle;

  @override
  Widget build(BuildContext context) {
    if (message.isDeleted) {
      return _DeletedBubble(isMine: message.isMine(currentUserId));
    }

    final isMine = message.isMine(currentUserId);
    final isImage = message.type == ChatMessageType.image;
    final hasCaption = message.text.isNotEmpty;

    // Картинка без подписи — особый случай: bubble это сама картинка,
    // без цветного фона и без padding (стандарт всех мессенджеров).
    final bareImage = isImage && !hasCaption;

    final bubbleColor =
        isMine ? AppColors.terracotta : AppColors.beige;
    final textColor = isMine ? Colors.white : AppColors.textPrimary;
    final metaColor = isMine ? Colors.white70 : AppColors.textTertiary;

    final snapshot = message.replySnapshot;

    // Скругления 18px (мягче прежних 16) с асимметричным хвостиком:
    // свой — острый снизу-справа, чужой — снизу-слева.
    final borderRadius = BorderRadius.only(
      topLeft: const Radius.circular(18),
      topRight: const Radius.circular(18),
      bottomLeft: Radius.circular(isMine ? 18 : 4),
      bottomRight: Radius.circular(isMine ? 4 : 18),
    );

    // Бейдж «АВТОР КЛУБА» — только у чужих сообщений Анны (автор-админ).
    final showAuthorBadge = authorIsAdmin && !isMine;

    // Рамка вместо тени (оптимизация чат-лага 11.07, см. _bubbleBorder).
    final border =
        _bubbleBorder(isMine: isMine, adminAuthor: showAuthorBadge);

    // — Внутренность bubble —
    Widget inner;
    if (bareImage) {
      inner = Stack(
        children: [
          _ChatImage(
            imageUrl: message.imageUrl ?? '',
            heroTag: 'chat-img-${message.id}',
            borderRadius: borderRadius,
            fullWidth: false,
          ),
          Positioned(
            right: 8,
            bottom: 8,
            child: _TimeOverlay(message: message),
          ),
          if (!isMine)
            Positioned(
              left: 10,
              top: 8,
              child: _NameOverlay(name: message.author.name),
            ),
        ],
      );
    } else if (isImage && hasCaption) {
      inner = Container(
        decoration: BoxDecoration(
          color: bubbleColor,
          borderRadius: borderRadius,
          border: border,
        ),
        // hardEdge вместо antiAlias — дешёвый клип (оптимизация 12.07).
        clipBehavior: Clip.hardEdge,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            if (!isMine)
              Padding(
                padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Flexible(
                      child: Text(
                        message.author.name,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: AppTypography.smallMedium.copyWith(
                          color: AppColors.terracotta,
                        ),
                      ),
                    ),
                    if (showAuthorBadge) ...[
                      const SizedBox(width: 6),
                      const _AuthorBadge(),
                    ],
                  ],
                ),
              ),
            if (snapshot != null)
              Padding(
                padding: const EdgeInsets.fromLTRB(12, 6, 12, 0),
                child: _ReplyPreview(
                  snapshot: snapshot,
                  isMine: isMine,
                  onTap: onReplyTap,
                ),
              ),
            Padding(
              padding: EdgeInsets.only(top: (!isMine || snapshot != null) ? 6 : 0),
              child: _ChatImage(
                imageUrl: message.imageUrl ?? '',
                heroTag: 'chat-img-${message.id}',
                borderRadius: BorderRadius.zero,
                fullWidth: true,
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  buildMentionText(
                    message.text,
                    baseColor: textColor,
                    isMine: isMine,
                  ),
                  const SizedBox(height: 4),
                  _MetaRow(message: message, metaColor: metaColor),
                ],
              ),
            ),
          ],
        ),
      );
    } else {
      inner = Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
        decoration: BoxDecoration(
          color: bubbleColor,
          borderRadius: borderRadius,
          border: border,
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (!isMine) ...[
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Flexible(
                    child: Text(
                      message.author.name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTypography.smallMedium.copyWith(
                        color: AppColors.terracotta,
                      ),
                    ),
                  ),
                  if (showAuthorBadge) ...[
                    const SizedBox(width: 6),
                    const _AuthorBadge(),
                  ],
                ],
              ),
              const SizedBox(height: 4),
            ],
            if (snapshot != null) ...[
              _ReplyPreview(
                snapshot: snapshot,
                isMine: isMine,
                onTap: onReplyTap,
              ),
              const SizedBox(height: 6),
            ],
            // «Вопрос Анне» (15.11.2026) — плашка над текстом вопроса.
            if (message.isQuestion) ...[
              _QuestionBadge(isMine: isMine),
              const SizedBox(height: 6),
            ],
            _MessageContent(
              message: message,
              textColor: textColor,
              isMine: isMine,
              onMessageLinkTap: onMessageLinkTap,
              linkPreviewFor: linkPreviewFor,
            ),
            const SizedBox(height: 4),
            _MetaRow(message: message, metaColor: metaColor),
          ],
        ),
      );
    }

    // Подсветка перехода — foregroundDecoration ПОВЕРХ пузыря: не влияет на
    // layout и создаётся только когда реально включена (оптимизация 11.07,
    // раньше — AnimatedContainer с прозрачной рамкой на каждом сообщении).
    final bubble = ConstrainedBox(
      constraints: BoxConstraints(
        maxWidth: MediaQuery.of(context).size.width * 0.72,
      ),
      child: GestureDetector(
        onLongPress: () => _showActionMenu(context, isMine),
        child: Container(
          foregroundDecoration: isHighlighted
              ? BoxDecoration(
                  borderRadius: borderRadius,
                  border: Border.all(
                    color: AppColors.terracotta,
                    width: 2.5,
                  ),
                  color: AppColors.terracotta.withOpacity(0.10),
                )
              : null,
          child: inner,
        ),
      ),
    );

    final reactionsRow = message.hasReactions
        ? Padding(
            padding: EdgeInsets.only(
              top: 4,
              left: isMine ? 0 : 40,
            ),
            child: _ReactionsRow(
              reactions: message.reactions,
              currentUserId: currentUserId,
              onTap: onReactionTap,
            ),
          )
        : const SizedBox.shrink();

    // Ответ свайпом влево, как в Telegram (30.11.2026). Только если «Ответить»
    // доступно; удалённые сообщения сюда не доходят (ранний return выше).
    Widget swipeable(Widget row) => onReply == null
        ? row
        : _SwipeToReply(onReply: onReply!, child: row);

    if (isMine) {
      return swipeable(Padding(
        padding: const EdgeInsets.symmetric(vertical: 3),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.end,
              children: [bubble],
            ),
            reactionsRow,
          ],
        ),
      ));
    }

    return swipeable(Padding(
      padding: const EdgeInsets.symmetric(vertical: 3),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              showAvatar
                  ? GestureDetector(
                      onTap: onAuthorTap,
                      behavior: HitTestBehavior.opaque,
                      child: _Avatar(
                        name: message.author.name,
                        avatarUrl: message.author.avatarUrl,
                        isAdmin: authorIsAdmin,
                      ),
                    )
                  : const SizedBox(width: 32),
              const SizedBox(width: 8),
              Flexible(child: bubble),
            ],
          ),
          reactionsRow,
        ],
      ),
    ));
  }

  /// Long-press меню в стиле Telegram: всплывает по центру с анимацией
  /// увеличения (scale + fade), фон затемняется. Ряд из 6 эмодзи-реакций
  /// сверху (крупные), ниже — действия.
  ///
  /// Клавиатура: если она была открыта — закрываем ДО показа меню (иначе при
  /// последующем диалоге «Удалить?» клавиатура дёргано анимируется на фоне).
  /// Запоминаем факт «была открыта» в wasKeyboardOpen. После закрытия меню,
  /// если выбрано «Ответить» (replyChosen) и клавиатура была открыта —
  /// возвращаем фокус в поле ввода (продолжаешь печатать ответ, как в Telegram).
  Future<void> _showActionMenu(BuildContext context, bool isMine) async {
    final canEdit = isMine &&
        onEdit != null &&
        message.type != ChatMessageType.voice;

    // Была ли открыта клавиатура (есть активный фокус с виртуальной клавой).
    final wasKeyboardOpen = MediaQuery.of(context).viewInsets.bottom > 0;
    final primaryFocus = FocusManager.instance.primaryFocus;

    // Закрываем клавиатуру до показа меню — убирает дёрганье на фоне диалогов.
    if (wasKeyboardOpen) {
      FocusManager.instance.primaryFocus?.unfocus();
      // Ждём, пока клавиатура уедет, чтобы меню всплывало на спокойном фоне.
      await Future<void>.delayed(const Duration(milliseconds: 150));
    }
    if (!context.mounted) return;

    // Флаг: выбрали «Ответить» — тогда после меню вернём фокус (клавиатуру).
    var replyChosen = false;

    await showGeneralDialog<void>(
      context: context,
      barrierDismissible: true,
      barrierLabel: 'Меню сообщения',
      barrierColor: Colors.black.withOpacity(0.45),
      transitionDuration: const Duration(milliseconds: 180),
      pageBuilder: (ctx, _, __) {
        return _ActionMenuContent(
          message: message,
          currentUserId: currentUserId,
          isMine: isMine,
          isAdmin: isAdmin,
          canEdit: canEdit,
          onReactionTap: onReactionTap,
          onReply: () {
            replyChosen = true;
            onReply?.call();
          },
          onEdit: onEdit,
          onDelete: onDelete,
          onReport: onReport,
          onPinToggle: onPinToggle,
          onCopy: message.text.trim().isEmpty ? null : onCopy,
          onCopyLink: onCopyLink,
        );
      },
      transitionBuilder: (ctx, anim, _, child) {
        final curved =
            CurvedAnimation(parent: anim, curve: Curves.easeOutBack);
        return FadeTransition(
          opacity: anim,
          child: ScaleTransition(
            scale: Tween<double>(begin: 0.85, end: 1.0).animate(curved),
            child: child,
          ),
        );
      },
    );

    // После закрытия меню: если выбрали «Ответить» и клавиатура была открыта —
    // возвращаем фокус (клавиатура снова появляется, продолжаешь печатать).
    if (replyChosen && wasKeyboardOpen && primaryFocus != null) {
      primaryFocus.requestFocus();
    }
  }
}

/// Содержимое контекстного меню (выносим отдельно — чтобы анимация scale/fade
/// применялась к всей карточке). Ряд эмодзи + список действий.
class _ActionMenuContent extends StatelessWidget {
  const _ActionMenuContent({
    required this.message,
    required this.currentUserId,
    required this.isMine,
    required this.isAdmin,
    required this.canEdit,
    this.onReactionTap,
    this.onReply,
    this.onEdit,
    this.onDelete,
    this.onReport,
    this.onPinToggle,
    this.onCopy,
    this.onCopyLink,
  });

  final ChatMessage message;
  final String? currentUserId;
  final bool isMine;
  final bool isAdmin;
  final bool canEdit;
  final VoidCallback? onCopy;
  final VoidCallback? onCopyLink;
  final void Function(String emoji)? onReactionTap;
  final VoidCallback? onReply;
  final VoidCallback? onEdit;
  final VoidCallback? onDelete;
  final VoidCallback? onReport;
  final void Function(bool pin)? onPinToggle;

  @override
  Widget build(BuildContext context) {
    // Крупный шрифт: 7 пунктов меню могут не влезть по высоте — прокрутка.
    return Center(
      child: SheetScroll(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 32, vertical: 24),
          child: Material(
            color: Colors.transparent,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                // — Ряд эмодзи-реакций (крупные) — отдельная «пилюля» сверху.
                Container(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                  decoration: BoxDecoration(
                    color: AppColors.cardBackground,
                    borderRadius: BorderRadius.circular(28),
                    boxShadow: AppColors.cardShadow,
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: kAllowedReactions.map((emoji) {
                      final mine = message.reactions.any((r) =>
                          r.emoji == emoji &&
                          currentUserId != null &&
                          r.containsUser(currentUserId!));
                      return GestureDetector(
                        onTap: () {
                          Navigator.of(context).pop();
                          onReactionTap?.call(emoji);
                        },
                        child: Container(
                          margin:
                              const EdgeInsets.symmetric(horizontal: 2),
                          padding: const EdgeInsets.all(8),
                          decoration: BoxDecoration(
                            color: mine
                                ? AppColors.terracotta.withOpacity(0.15)
                                : Colors.transparent,
                            shape: BoxShape.circle,
                          ),
                          child: Text(
                            emoji,
                            style: const TextStyle(fontSize: 30),
                          ),
                        ),
                      );
                    }).toList(),
                  ),
                ),
                const SizedBox(height: 10),
                // — Карточка действий —
                Container(
                  width: 240,
                  decoration: BoxDecoration(
                    color: AppColors.cardBackground,
                    borderRadius: BorderRadius.circular(16),
                    boxShadow: AppColors.cardShadow,
                  ),
                  clipBehavior: Clip.antiAlias,
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      if (onReply != null)
                        _ActionTile(
                          icon: Icons.reply,
                          label: 'Ответить',
                          onTap: () {
                            Navigator.of(context).pop();
                            onReply?.call();
                          },
                        ),
                      if (onCopy != null)
                        _ActionTile(
                          icon: Icons.copy_rounded,
                          label: 'Копировать',
                          onTap: () {
                            Navigator.of(context).pop();
                            onCopy?.call();
                          },
                        ),
                      if (onCopyLink != null)
                        _ActionTile(
                          icon: Icons.link_rounded,
                          label: 'Скопировать ссылку',
                          onTap: () {
                            Navigator.of(context).pop();
                            onCopyLink?.call();
                          },
                        ),
                      if (isAdmin && onPinToggle != null)
                        _ActionTile(
                          icon: message.isPinned
                              ? Icons.push_pin_outlined
                              : Icons.push_pin,
                          label: message.isPinned ? 'Открепить' : 'Закрепить',
                          iconColor: AppColors.terracotta,
                          onTap: () {
                            Navigator.of(context).pop();
                            onPinToggle?.call(!message.isPinned);
                          },
                        ),
                      if (canEdit)
                        _ActionTile(
                          icon: Icons.edit_outlined,
                          label: 'Изменить',
                          onTap: () {
                            Navigator.of(context).pop();
                            onEdit?.call();
                          },
                        ),
                      if (isMine && onDelete != null)
                        _ActionTile(
                          icon: Icons.delete_outline,
                          label: 'Удалить',
                          iconColor: AppColors.error,
                          labelColor: AppColors.error,
                          onTap: () {
                            Navigator.of(context).pop();
                            onDelete?.call();
                          },
                        ),
                      if (!isMine && onReport != null)
                        _ActionTile(
                          icon: Icons.flag_outlined,
                          label: 'Пожаловаться',
                          iconColor: AppColors.error,
                          labelColor: AppColors.error,
                          onTap: () {
                            Navigator.of(context).pop();
                            onReport?.call();
                          },
                        ),
                    ],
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

/// Строка действия в контекстном меню (иконка + подпись).
class _ActionTile extends StatelessWidget {
  const _ActionTile({
    required this.icon,
    required this.label,
    required this.onTap,
    this.iconColor,
    this.labelColor,
  });
  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final Color? iconColor;
  final Color? labelColor;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 13),
        child: Row(
          children: [
            Icon(icon, size: 21, color: iconColor ?? AppColors.textSecondary),
            const SizedBox(width: 14),
            Text(
              label,
              style: AppTypography.body.copyWith(color: labelColor),
            ),
          ],
        ),
      ),
    );
  }
}

/// Строка времени + «изменено» + pin (под текстом).
class _MetaRow extends StatelessWidget {
  const _MetaRow({required this.message, required this.metaColor});
  final ChatMessage message;
  final Color metaColor;

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      mainAxisAlignment: MainAxisAlignment.end,
      children: [
        if (message.isPinned) ...[
          Icon(Icons.push_pin, size: 11, color: metaColor),
          const SizedBox(width: 4),
        ],
        if (message.isEdited) ...[
          Text(
            'изменено',
            style: AppTypography.micro.copyWith(color: metaColor),
          ),
          const SizedBox(width: 6),
        ],
        Text(
          _formatTime(message.createdAt),
          style: AppTypography.micro.copyWith(color: metaColor),
        ),
      ],
    );
  }
}

/// Время поверх картинки без подписи — на полупрозрачной тёмной подложке
/// (читается на любом фоне, как в Telegram).
class _TimeOverlay extends StatelessWidget {
  const _TimeOverlay({required this.message});
  final ChatMessage message;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: Colors.black.withOpacity(0.45),
        borderRadius: BorderRadius.circular(10),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (message.isPinned) ...[
            const Icon(Icons.push_pin, size: 10, color: Colors.white),
            const SizedBox(width: 4),
          ],
          if (message.isEdited) ...[
            Text(
              'изменено',
              style: AppTypography.micro.copyWith(color: Colors.white),
            ),
            const SizedBox(width: 6),
          ],
          Text(
            _formatTime(message.createdAt),
            style: AppTypography.micro.copyWith(color: Colors.white),
          ),
        ],
      ),
    );
  }
}

/// Имя автора поверх картинки без подписи (чужие сообщения).
class _NameOverlay extends StatelessWidget {
  const _NameOverlay({required this.name});
  final String name;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: Colors.black.withOpacity(0.45),
        borderRadius: BorderRadius.circular(10),
      ),
      child: Text(
        name,
        style: AppTypography.micro.copyWith(
          color: Colors.white,
          fontWeight: FontWeight.w700,
        ),
      ),
    );
  }
}

String _formatTime(DateTime dt) {
  final local = dt.toLocal();
  final hh = local.hour.toString().padLeft(2, '0');
  final mm = local.minute.toString().padLeft(2, '0');
  return '$hh:$mm';
}

/// Ряд чипов реакций под bubble. Каждый чип: эмодзи + счётчик.
/// Свои реакции (где есть currentUserId) подсвечены terracotta-обводкой.
/// Тап по чипу — toggle этой реакции. Эмодзи крупные (как в Telegram).
class _ReactionsRow extends StatelessWidget {
  const _ReactionsRow({
    required this.reactions,
    required this.currentUserId,
    required this.onTap,
  });

  final List<MessageReaction> reactions;
  final String? currentUserId;
  final void Function(String emoji)? onTap;

  @override
  Widget build(BuildContext context) {
    return Wrap(
      spacing: 6,
      runSpacing: 4,
      children: reactions.where((r) => r.count > 0).map((r) {
        final mine = currentUserId != null && r.containsUser(currentUserId!);
        return GestureDetector(
          onTap: () => onTap?.call(r.emoji),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
            decoration: BoxDecoration(
              color: mine
                  ? AppColors.terracotta.withOpacity(0.12)
                  : AppColors.surfaceLight,
              borderRadius: BorderRadius.circular(14),
              border: Border.all(
                color: mine ? AppColors.terracotta : AppColors.border,
                width: mine ? 1.4 : 1,
              ),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(r.emoji, style: const TextStyle(fontSize: 16)),
                const SizedBox(width: 5),
                Text(
                  '${r.count}',
                  style: AppTypography.small.copyWith(
                    color: mine
                        ? AppColors.terracotta
                        : AppColors.textSecondary,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ],
            ),
          ),
        );
      }).toList(),
    );
  }
}

/// Круглый аватар. Если `avatarUrl` есть — пытаемся загрузить картинку.
/// При ошибке загрузки или если url пустой — fallback: цветной круг с инициалом.
class _Avatar extends StatelessWidget {
  const _Avatar({required this.name, this.avatarUrl, this.isAdmin = false});
  final String name;
  final String? avatarUrl;

  /// Автор — ведущая клуба. У неё кружок всегда винный, чтобы узнавалась
  /// мгновенно, независимо от имени.
  final bool isAdmin;

  static const double _size = 32;

  // Цвета аватарок-инициалов — ТОЛЬКО бренд (25.09.2026).
  //
  // Раньше здесь были фиолетовый, зелёный, золотой и чёрный. Первые три —
  // служебные цвета статусов, к бренду отношения не имеют, а чёрный на
  // светлом чате выглядит мрачно. Палитра сайта annabusel.org — белый,
  // чёрный, беж, винный, холодный серый; из них под белую букву годятся
  // только винный и его светлый вариант, остальные слишком светлые.
  static const List<Color> _palette = [
    AppColors.terracotta, // винный
    AppColors.coral, // светлее винный
  ];

  Color _colorForName(String n) {
    if (isAdmin) return AppColors.terracotta;
    if (n.isEmpty) return _palette[0];
    var sum = 0;
    for (final c in n.codeUnits) {
      sum = (sum + c) & 0x7fffffff;
    }
    return _palette[sum % _palette.length];
  }

  String _initial(String n) {
    final trimmed = n.trim();
    if (trimmed.isEmpty) return '?';
    return trimmed.characters.first.toUpperCase();
  }

  @override
  Widget build(BuildContext context) {
    final color = _colorForName(name);
    final initial = _initial(name);

    final fallback = Container(
      width: _size,
      height: _size,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: color,
        shape: BoxShape.circle,
      ),
      child: Text(
        initial,
        style: const TextStyle(
          color: Colors.white,
          fontSize: 14,
          fontWeight: FontWeight.w700,
        ),
      ),
    );

    if (avatarUrl == null || avatarUrl!.isEmpty) {
      return fallback;
    }

    return ClipOval(
      child: CachedNetworkImage(
        imageUrl: avatarUrl!,
        width: _size,
        height: _size,
        fit: BoxFit.cover,
        errorWidget: (_, __, ___) => fallback,
      ),
    );
  }
}

/// Содержимое: текст (с подсветкой @упоминаний), голосовое (VoicePlayer).
/// Картинка рендерится в build напрямую (особый layout).
class _MessageContent extends StatelessWidget {
  const _MessageContent({
    required this.message,
    required this.textColor,
    required this.isMine,
    this.onMessageLinkTap,
    this.linkPreviewFor,
  });
  final ChatMessage message;
  final Color textColor;
  final bool isMine;
  final void Function(String messageId)? onMessageLinkTap;
  final ChatMessage? Function(String messageId)? linkPreviewFor;

  /// CH2: ссылки на сообщения клуба — карточкой под текстом, сама ссылка
  /// из текста убирается (видно «Сообщение в чате · автор, дата»).
  Widget _textWithLinks() {
    final linkIds = messageLinkIds(message.text);
    if (linkIds.isEmpty) {
      return buildMentionText(
        message.text,
        baseColor: textColor,
        isMine: isMine,
      );
    }
    final rest = message.text.replaceAll(clubMessageLinkRegExp, '').trim();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        if (rest.isNotEmpty)
          buildMentionText(rest, baseColor: textColor, isMine: isMine),
        for (final id in linkIds.take(3))
          Padding(
            padding: const EdgeInsets.only(top: 6),
            child: _MessageLinkCard(
              preview: linkPreviewFor?.call(id),
              isMine: isMine,
              onTap: onMessageLinkTap == null
                  ? null
                  : () => onMessageLinkTap!(id),
            ),
          ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    switch (message.type) {
      case ChatMessageType.text:
      case ChatMessageType.unknown:
        return _textWithLinks();

      case ChatMessageType.image:
        return buildMentionText(
          message.text,
          baseColor: textColor,
          isMine: isMine,
        );

      case ChatMessageType.voice:
        // 4.12 — реальный плеер голосового (play/pause + waveform).
        return VoicePlayer(
          url: message.voiceUrl ?? '',
          durationSec: message.voiceDurationSec ?? 0,
          waveform: message.voiceWaveform,
          isMine: isMine,
        );
    }
  }
}

/// Картинка в bubble. Тап открывает полноэкранный просмотр (зум).
///
/// fullWidth=true — картинка тянется на всю ширину bubble (режим «с подписью»).
/// fullWidth=false — ограничена констрейнтами (режим «без подписи»),
/// скруглена по [borderRadius] (= радиус bubble).
///
/// Клип скругления — Clip.hardEdge (оптимизация 12.07): antiAlias на каждой
/// картинке ленты — дорогая операция на каждом кадре, на фото разница
/// неразличима.
///
/// Кэшируется на диск (CachedNetworkImage): после первого скачивания картинка
/// берётся локально, мгновенно, без сети — даже после перезахода в приложение
/// (как в Telegram). Работает благодаря фиксированному (стабильному) signed URL
/// картинок: URL один и тот же → кэш по нему попадает.
///
/// Скачок размера (placeholder → картинка) убран: загрузка показывается через
/// progressIndicatorBuilder ПОВЕРХ области картинки в тех же констрейнтах, а не
/// отдельным контейнером другого размера. Поэтому блок сразу занимает место и
/// не «прыгает» с маленького окна на большое.
/// Заглушка «фото не открылось» (задача D4 ANDROID-PLAN, 17.09.2026).
///
/// Раньше здесь был светло-серый значок на светло-сером фоне — на экране его
/// не видно, и сломанное фото выглядело просто пустым прямоугольником. На
/// разборе одного такого бага ушло два дня: искали «пустые сообщения от
/// несуществующего пользователя», а это были фото в формате HEIC, которые
/// Android не показывает. Состояние ошибки должно читаться сразу.
class _ImageFailed extends StatelessWidget {
  const _ImageFailed();

  @override
  Widget build(BuildContext context) {
    return Container(
      color: AppColors.surfaceMedium,
      alignment: Alignment.center,
      padding: const EdgeInsets.all(12),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(
            Icons.image_not_supported_outlined,
            size: 28,
            color: AppColors.textSecondary,
          ),
          const SizedBox(height: 6),
          Text(
            'Фото не открылось',
            style: AppTypography.small.copyWith(color: AppColors.textSecondary),
            textAlign: TextAlign.center,
          ),
        ],
      ),
    );
  }
}

class _ChatImage extends StatelessWidget {
  const _ChatImage({
    required this.imageUrl,
    required this.heroTag,
    required this.borderRadius,
    required this.fullWidth,
  });
  final String imageUrl;
  final String heroTag;
  final BorderRadius borderRadius;
  final bool fullWidth;

  @override
  Widget build(BuildContext context) {
    if (imageUrl.isEmpty) {
      return ClipRRect(
        borderRadius: borderRadius,
        clipBehavior: Clip.hardEdge,
        child: const SizedBox(
          width: 220,
          height: 160,
          child: _ImageFailed(),
        ),
      );
    }

    final img = CachedNetworkImage(
      imageUrl: imageUrl,
      fit: BoxFit.cover,
      // fadeIn — плавное появление картинки (мягче, чем резкое возникновение).
      fadeInDuration: const Duration(milliseconds: 200),
      // progressIndicatorBuilder вместо placeholder: индикатор рисуется ПОВЕРХ
      // области картинки в её констрейнтах (не отдельным контейнером другого
      // размера), поэтому нет скачка «маленькое окно → большое». На время
      // загрузки место занимает нейтральный фон с маленьким спиннером по центру.
      progressIndicatorBuilder: (context, url, progress) => Container(
        color: AppColors.surfaceMedium,
        alignment: Alignment.center,
        child: const SizedBox(
          width: 24,
          height: 24,
          child: CircularProgressIndicator(
            strokeWidth: 2,
            color: AppColors.terracotta,
          ),
        ),
      ),
      errorWidget: (_, __, ___) => const _ImageFailed(),
    );

    return GestureDetector(
      onTap: () => _openFullscreen(context),
      child: ClipRRect(
        borderRadius: borderRadius,
        clipBehavior: Clip.hardEdge,
        child: Hero(
          tag: heroTag,
          child: fullWidth
              ? SizedBox(
                  width: double.infinity,
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(
                      maxHeight: 320,
                      minHeight: 160,
                    ),
                    child: img,
                  ),
                )
              : ConstrainedBox(
                  constraints: const BoxConstraints(
                    maxWidth: 260,
                    maxHeight: 320,
                    minWidth: 200,
                    minHeight: 150,
                  ),
                  child: img,
                ),
        ),
      ),
    );
  }

  void _openFullscreen(BuildContext context) {
    Navigator.of(context).push(
      PageRouteBuilder(
        opaque: false,
        barrierColor: Colors.black,
        pageBuilder: (_, __, ___) => _FullscreenImage(
          imageUrl: imageUrl,
          heroTag: heroTag,
        ),
      ),
    );
  }
}

/// Полноэкранный просмотр картинки с зумом (pinch) и закрытием по тапу/свайпу.
class _FullscreenImage extends StatelessWidget {
  const _FullscreenImage({required this.imageUrl, required this.heroTag});
  final String imageUrl;
  final String heroTag;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.black,
      body: Stack(
        children: [
          GestureDetector(
            onTap: () => Navigator.of(context).pop(),
            child: Center(
              child: Hero(
                tag: heroTag,
                child: InteractiveViewer(
                  minScale: 1,
                  maxScale: 4,
                  child: CachedNetworkImage(
                    imageUrl: imageUrl,
                    fit: BoxFit.contain,
                    errorWidget: (_, __, ___) => const Icon(
                      Icons.broken_image_outlined,
                      color: Colors.white54,
                      size: 48,
                    ),
                  ),
                ),
              ),
            ),
          ),
          Positioned(
            top: MediaQuery.of(context).padding.top + 8,
            right: 8,
            child: IconButton(
              icon: const Icon(Icons.close, color: Colors.white, size: 28),
              onPressed: () => Navigator.of(context).pop(),
            ),
          ),
        ],
      ),
    );
  }
}

/// Превью родительского сообщения в reply.
///
/// Берёт данные из ReplySnapshot (приходит с сервера populated — автор,
/// тип, текст). Компактное: ОДНА строка (как в Telegram, не разворачивается).
/// Тап → onTap (переход к оригиналу в chat_tab).
class _ReplyPreview extends StatelessWidget {
  const _ReplyPreview({
    required this.snapshot,
    required this.isMine,
    this.onTap,
  });
  final ReplySnapshot snapshot;
  final bool isMine;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final accent = isMine ? Colors.white : AppColors.terracotta;
    final textColor = isMine ? Colors.white70 : AppColors.textSecondary;

    String preview;
    if (snapshot.isDeleted) {
      preview = 'Сообщение удалено';
    } else if (snapshot.type == ChatMessageType.image) {
      preview = '🖼 Картинка';
    } else if (snapshot.type == ChatMessageType.voice) {
      preview = '🎤 Голосовое сообщение';
    } else {
      preview = snapshot.text;
    }

    return GestureDetector(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.fromLTRB(8, 4, 8, 4),
        decoration: BoxDecoration(
          color: (isMine ? Colors.white : AppColors.surfaceLight).withOpacity(
            isMine ? 0.15 : 1,
          ),
          borderRadius: BorderRadius.circular(8),
          // Рамка ОДНОРОДНАЯ: неоднородная (только слева) вместе со
          // скруглением бросает исключение и обрывает отрисовку — та же
          // ошибка, что была у рамки пузыря (см. _bubbleBorder, 25.09.2026).
          border: Border.all(color: accent, width: 1),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              snapshot.authorName,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: AppTypography.micro.copyWith(
                color: accent,
                fontWeight: FontWeight.w700,
              ),
            ),
            Text(
              preview,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: AppTypography.small.copyWith(color: textColor),
            ),
          ],
        ),
      ),
    );
  }
}

/// Bubble удалённого сообщения.
class _DeletedBubble extends StatelessWidget {
  const _DeletedBubble({required this.isMine});
  final bool isMine;

  @override
  Widget build(BuildContext context) {
    return Align(
      alignment: isMine ? Alignment.centerRight : Alignment.centerLeft,
      child: Container(
        margin: const EdgeInsets.symmetric(vertical: 3),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
        decoration: BoxDecoration(
          color: AppColors.surfaceMedium,
          borderRadius: BorderRadius.circular(14),
        ),
        child: Text(
          'Сообщение удалено',
          style: AppTypography.caption.copyWith(
            fontStyle: FontStyle.italic,
            color: AppColors.textTertiary,
          ),
        ),
      ),
    );
  }
}

/// Бейдж «АВТОР КЛУБА» рядом с именем Анны (автор-админ) в чужом сообщении.
/// Терракотовый текст на бледно-терракотовой подложке — выделяет ведущую
/// клуба, не перетягивая внимание (редизайн чата 28.06).
class _AuthorBadge extends StatelessWidget {
  const _AuthorBadge();

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
      decoration: BoxDecoration(
        color: AppColors.terracotta.withOpacity(0.10),
        borderRadius: BorderRadius.circular(8),
      ),
      child: Text(
        'АВТОР КЛУБА',
        style: AppTypography.micro.copyWith(
          color: AppColors.terracotta,
          fontWeight: FontWeight.w700,
          letterSpacing: 0.3,
          fontSize: 9,
        ),
      ),
    );
  }
}

/// Плашка «Вопрос Анне» над текстом сообщения-вопроса (15.11.2026).
/// В своём (терракотовом) пузыре — белая, в чужом — терракотовая.
class _QuestionBadge extends StatelessWidget {
  const _QuestionBadge({required this.isMine});
  final bool isMine;

  @override
  Widget build(BuildContext context) {
    final color = isMine ? Colors.white : AppColors.terracotta;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: isMine
            ? Colors.white.withOpacity(0.18)
            : AppColors.terracotta.withOpacity(0.10),
        borderRadius: BorderRadius.circular(8),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(Icons.help_outline, size: 14, color: color),
          const SizedBox(width: 4),
          Text(
            'Вопрос Анне',
            style: AppTypography.micro.copyWith(
              color: color,
              fontWeight: FontWeight.w700,
            ),
          ),
        ],
      ),
    );
  }
}

/// Ответ свайпом влево, как в Telegram (30.11.2026).
///
/// Сообщение тянется влево (до [_maxShift]), справа проявляется стрелка
/// «Ответить». Дотянули до [_threshold] — лёгкая вибрация; отпустили после
/// порога — вызывается [onReply] (то же, что «Ответить» в меню). Затем
/// сообщение плавно возвращается на место.
///
/// Свайп вправо этот виджет НЕ забирает ([_LeftSwipeRecognizer]): он уходит
/// в TabBarView клуба, чтобы со вкладки «Чат» по-прежнему можно было
/// перелистнуть на «Разборы».
class _SwipeToReply extends StatefulWidget {
  const _SwipeToReply({required this.onReply, required this.child});

  final VoidCallback onReply;
  final Widget child;

  @override
  State<_SwipeToReply> createState() => _SwipeToReplyState();
}

class _SwipeToReplyState extends State<_SwipeToReply>
    with SingleTickerProviderStateMixin {
  static const double _threshold = 56;
  static const double _maxShift = 80;

  double _dx = 0;
  double _releaseFrom = 0;
  bool _armed = false;
  late final AnimationController _back;

  @override
  void initState() {
    super.initState();
    _back = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 180),
    )..addListener(() {
        setState(() {
          _dx = _releaseFrom * (1 - Curves.easeOut.transform(_back.value));
        });
      });
  }

  @override
  void dispose() {
    _back.dispose();
    super.dispose();
  }

  void _onStart(DragStartDetails _) {
    _back.stop();
    _armed = false;
  }

  void _onUpdate(DragUpdateDetails d) {
    final next = (_dx + d.delta.dx).clamp(-_maxShift, 0.0);
    final armed = -next >= _threshold;
    if (armed && !_armed) {
      HapticFeedback.lightImpact();
    }
    setState(() {
      _dx = next;
      _armed = armed;
    });
  }

  void _onEnd(DragEndDetails _) {
    if (_armed) {
      widget.onReply();
    }
    _release();
  }

  void _release() {
    _armed = false;
    if (_dx == 0) return;
    _releaseFrom = _dx;
    _back.forward(from: 0);
  }

  @override
  Widget build(BuildContext context) {
    final progress = (-_dx / _threshold).clamp(0.0, 1.0);
    return RawGestureDetector(
      behavior: HitTestBehavior.translucent,
      gestures: <Type, GestureRecognizerFactory>{
        _LeftSwipeRecognizer:
            GestureRecognizerFactoryWithHandlers<_LeftSwipeRecognizer>(
          () => _LeftSwipeRecognizer(debugOwner: this),
          (r) {
            r
              ..onStart = _onStart
              ..onUpdate = _onUpdate
              ..onEnd = _onEnd
              ..onCancel = _release;
          },
        ),
      },
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          if (progress > 0)
            Positioned(
              right: 8,
              top: 0,
              bottom: 0,
              child: Center(
                child: Opacity(
                  opacity: progress,
                  child: Transform.scale(
                    scale: 0.6 + 0.4 * progress,
                    child: Container(
                      width: 32,
                      height: 32,
                      decoration: BoxDecoration(
                        color: AppColors.beige,
                        shape: BoxShape.circle,
                      ),
                      child: Icon(
                        Icons.reply,
                        size: 18,
                        color: _armed
                            ? AppColors.terracotta
                            : AppColors.textTertiary,
                      ),
                    ),
                  ),
                ),
              ),
            ),
          Transform.translate(
            offset: Offset(_dx, 0),
            child: widget.child,
          ),
        ],
      ),
    );
  }
}

/// Горизонтальный drag, который принимается только при движении ВЛЕВО.
/// Пока палец уходит вправо, распознаватель жест не забирает, и его получает
/// TabBarView (листание вкладок клуба).
class _LeftSwipeRecognizer extends HorizontalDragGestureRecognizer {
  _LeftSwipeRecognizer({super.debugOwner});

  double _accumulatedDx = 0;

  @override
  void addAllowedPointer(PointerDownEvent event) {
    _accumulatedDx = 0;
    super.addAllowedPointer(event);
  }

  @override
  void handleEvent(PointerEvent event) {
    if (event is PointerMoveEvent) {
      _accumulatedDx += event.delta.dx;
    }
    super.handleEvent(event);
  }

  @override
  bool hasSufficientGlobalDistanceToAccept(
    PointerDeviceKind pointerDeviceKind,
    double? deviceTouchSlop,
  ) {
    return _accumulatedDx < 0 &&
        super.hasSufficientGlobalDistanceToAccept(
          pointerDeviceKind,
          deviceTouchSlop,
        );
  }
}

/// CH2 (1.0.8): карточка ссылки на сообщение клуба внутри пузыря. Превью
/// (автор, дата, начало текста) — если это сообщение уже загружено в чате;
/// иначе просто «Сообщение в чате клуба». Тап — переход к сообщению.
class _MessageLinkCard extends StatelessWidget {
  const _MessageLinkCard({
    required this.preview,
    required this.isMine,
    this.onTap,
  });

  final ChatMessage? preview;
  final bool isMine;
  final VoidCallback? onTap;

  static const _months = [
    'янв', 'фев', 'мар', 'апр', 'мая', 'июн',
    'июл', 'авг', 'сен', 'окт', 'ноя', 'дек',
  ];

  @override
  Widget build(BuildContext context) {
    final p = preview;
    final accent = isMine ? Colors.white : AppColors.terracotta;
    final textColor = isMine ? Colors.white : AppColors.textPrimary;
    String title = 'Сообщение в чате клуба';
    String? body;
    if (p != null && !p.isDeleted) {
      final d = p.createdAt.toLocal();
      title = 'Сообщение в чате · ${p.author.name}, ${d.day} ${_months[d.month - 1]}';
      body = switch (p.type) {
        ChatMessageType.image => p.text.trim().isEmpty ? 'Фото' : p.text.trim(),
        ChatMessageType.voice => 'Голосовое сообщение',
        _ => p.text.trim(),
      };
    }
    return Material(
      color: isMine
          ? Colors.white.withOpacity(0.14)
          : AppColors.cardBackground,
      borderRadius: BorderRadius.circular(10),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(10),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(10, 8, 10, 8),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Row(
                children: [
                  Icon(Icons.link_rounded, size: 14, color: accent),
                  const SizedBox(width: 6),
                  Flexible(
                    child: Text(
                      title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTypography.micro.copyWith(
                        color: accent,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                ],
              ),
              if (body != null && body.isNotEmpty) ...[
                const SizedBox(height: 2),
                Text(
                  body,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: AppTypography.caption.copyWith(color: textColor),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

import 'package:flutter_riverpod/flutter_riverpod.dart';

/// Переход к сообщению в чате клуба (CH2/CH4, 1.0.8).
///
/// Ставят: поиск по чату (нажатие на результат), ссылка на сообщение
/// (https://api.chitatel.app/m/<id> — из другого приложения или из чата).
/// ChatTab нужного клуба прокручивает ленту к сообщению, подсвечивает его и
/// сбрасывает запрос. Если чат ещё грузится — переход после загрузки.
class ChatJumpRequest {
  const ChatJumpRequest(this.clubMonthId, this.messageId);

  final String clubMonthId;
  final String messageId;
}

final chatJumpRequestProvider = StateProvider<ChatJumpRequest?>((_) => null);

/// Ссылка на сообщение клуба. Хост — основной адрес API: на нём лежат файлы
/// проверки домена для Universal Links / App Links (server/src/routes/app-links.js).
String clubMessageLink(String messageId) =>
    'https://api.chitatel.app/m/$messageId';

/// Ссылки на сообщения клуба в тексте (основной и запасной адрес). Такие
/// ссылки сервер разрешает и участницам (routes/club.js, MESSAGE_LINK_REGEX).
final RegExp clubMessageLinkRegExp = RegExp(
  r'https://(?:api|ru)\.chitatel\.app/m/([0-9a-fA-F]{24})(?![0-9a-zA-Z/])',
);

/// Id сообщений из ссылок в тексте, по порядку, без повторов.
List<String> messageLinkIds(String text) {
  if (!text.contains('chitatel.app/m/')) return const [];
  final ids = <String>[];
  for (final m in clubMessageLinkRegExp.allMatches(text)) {
    final id = m.group(1)!.toLowerCase();
    if (!ids.contains(id)) ids.add(id);
  }
  return ids;
}

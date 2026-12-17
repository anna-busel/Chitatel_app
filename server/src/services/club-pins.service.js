/**
 * Несколько закреплённых сообщений в чате клуба (CH1, просьба Анны 15.12.2026).
 *
 * Как в Telegram: новый закреп ДОБАВЛЯЕТСЯ к списку, а не заменяет прежний.
 * Список — ClubMonth.pinnedMessageIds, от старых к новым, не больше MAX_PINS
 * (при переполнении снимается самый старый).
 *
 * ClubMonth.pinnedMessageId остаётся и всегда равно ПОСЛЕДНЕМУ закрепу —
 * его читают версии приложения до 1.0.8 (у них один баннер). Клуб, где
 * закреп был поставлен до этой версии (список пуст, pinnedMessageId есть),
 * читается как список из одного сообщения.
 */

const ClubMonth = require('../models/ClubMonth');
const ChatMessage = require('../models/ChatMessage');

const MAX_PINS = 20;

/** Id закреплённых строками, от старых к новым. */
function pinnedIdsOf(club) {
  if (!club) return [];
  const ids = Array.isArray(club.pinnedMessageIds)
    ? club.pinnedMessageIds.filter(Boolean).map(String)
    : [];
  if (ids.length === 0 && club.pinnedMessageId) {
    return [String(club.pinnedMessageId)];
  }
  return ids;
}

/** Тело события chat:pin_changed и ответа: последний + все (новые первыми). */
function pinPayload(ids) {
  return {
    pinnedMessageId: ids.length ? ids[ids.length - 1] : null,
    pinnedMessageIds: [...ids].reverse(),
  };
}

async function saveIds(clubId, ids) {
  await ClubMonth.updateOne(
    { _id: clubId },
    {
      $set: {
        pinnedMessageIds: ids,
        pinnedMessageId: ids.length ? ids[ids.length - 1] : null,
      },
    }
  );
}

async function loadIds(clubId) {
  const club = await ClubMonth.findById(clubId)
    .select('pinnedMessageIds pinnedMessageId')
    .lean();
  return pinnedIdsOf(club);
}

/**
 * Закрепить: сообщение встаёт в конец списка (уже закреплённое — переезжает
 * в конец, станет «последним»). Возвращает новый список.
 */
async function addPin(clubId, messageId) {
  const id = String(messageId);
  const ids = (await loadIds(clubId)).filter((x) => x !== id);
  ids.push(id);
  const dropped = ids.length > MAX_PINS ? ids.splice(0, ids.length - MAX_PINS) : [];

  await ChatMessage.updateOne({ _id: id }, { $set: { isPinned: true } });
  if (dropped.length) {
    await ChatMessage.updateMany(
      { _id: { $in: dropped } },
      { $set: { isPinned: false } }
    );
  }
  await saveIds(clubId, ids);
  return ids;
}

/**
 * Открепить одно сообщение. Если его нет в списке — список не меняется,
 * флаг isPinned на сообщении всё равно снимается. Возвращает новый список.
 */
async function removePin(clubId, messageId) {
  const id = String(messageId);
  const before = await loadIds(clubId);
  const ids = before.filter((x) => x !== id);
  await ChatMessage.updateOne({ _id: id }, { $set: { isPinned: false } });
  if (ids.length !== before.length) {
    await saveIds(clubId, ids);
  }
  return ids;
}

/** Снять все закрепы клуба. */
async function clearPins(clubId) {
  const ids = await loadIds(clubId);
  if (ids.length) {
    await ChatMessage.updateMany(
      { _id: { $in: ids } },
      { $set: { isPinned: false } }
    );
  }
  await saveIds(clubId, []);
  return [];
}

module.exports = {
  MAX_PINS,
  pinnedIdsOf,
  pinPayload,
  addPin,
  removePin,
  clearPins,
};

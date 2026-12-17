const path = require('path');
const crypto = require('crypto');
const config = require('../config');
const logger = require('../config/logger');
const { AppError } = require('../middleware/error');
const { verifySignedUrl } = require('./audio.service');

/**
 * Сервис картинок чата клуба (задача 4.6) и аватаров профиля (Фаза 6, 6.2).
 *
 * Переиспользует механизм signed URL из audio.service (тот же AUDIO_SECRET,
 * та же HMAC-SHA256 подпись, та же verifySignedUrl). Картинки хранятся в той
 * же файловой системе что и аудио — AUDIO_BASE_PATH/club-images/<clubMonthId>/<uuid>.<ext>.
 * Аватары — AUDIO_BASE_PATH/avatars/<userId>/<uuid>.<ext>.
 *
 * Это согласовано с архитектурой из AI-CONTEXT: voice messages и картинки
 * переиспользуют ту же signed-URL инфраструктуру что аудиоразборы (2.3),
 * чтобы не плодить отдельные секреты и схемы доступа.
 *
 * Раздаются через GET /images/<filename>?exp&sig (routes/images.js),
 * по аналогии с /audio/. Роут раздачи принимает ЛЮБОЙ относительный путь
 * под AUDIO_BASE_PATH — поэтому аватары не требуют отдельного роута.
 */

// Разрешённые MIME-типы для загрузки картинок в чат.
const ALLOWED_MIME = new Map([
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
  ['image/heic', 'heic'],
  ['image/heif', 'heif'],
]);

// HEIC/HEIF — формат, в котором айфон снимает по умолчанию. Android его НЕ
// декодирует вообще: до 12.09.2026 такие фото сохранялись как есть, и у
// android-участниц они выглядели пустым местом в чате (поймано на живом
// устройстве). Поэтому при загрузке переводим их в JPEG.
const HEIC_MIME = new Set(['image/heic', 'image/heif']);

// Пакет heic-convert грузим лениво и в try/catch: если он ещё не установлен
// (деплой без npm install), сервер не должен падать — загрузка HEIC просто
// ответит понятной ошибкой, остальные форматы продолжат работать.
let heicConvert = null;
let heicConvertTried = false;
function getHeicConvert() {
  if (heicConvertTried) return heicConvert;
  heicConvertTried = true;
  try {
    // eslint-disable-next-line global-require
    heicConvert = require('heic-convert');
  } catch (err) {
    logger.warn('Пакет heic-convert не установлен — HEIC не конвертируется');
  }
  return heicConvert;
}

/**
 * Приводит загруженный файл к формату, который показывают обе платформы.
 *
 * @param {{buffer: Buffer, mimetype: string}} file — req.file от multer
 * @returns {Promise<{buffer: Buffer, ext: string}|null>} null — тип не разрешён
 *   (решение о тексте ошибки остаётся за вызывающим роутом).
 */
async function normalizeUpload({ buffer, mimetype }) {
  const ext = ALLOWED_MIME.get(mimetype);
  if (!ext) return null;
  if (!HEIC_MIME.has(mimetype)) return { buffer, ext };

  const convert = getHeicConvert();
  if (!convert) {
    throw new AppError(
      'VALIDATION',
      'Формат HEIC сейчас не поддерживается. Сохраните фото как JPEG и попробуйте снова',
      400
    );
  }

  try {
    const jpeg = await convert({ buffer, format: 'JPEG', quality: 0.9 });
    return { buffer: Buffer.from(jpeg), ext: 'jpg' };
  } catch (err) {
    logger.warn('Не удалось конвертировать HEIC', { message: err.message });
    throw new AppError(
      'VALIDATION',
      'Не удалось обработать фото. Попробуйте другое изображение',
      400
    );
  }
}

// Максимальный размер файла — 8 МБ (Telegram сжимает до ~10, для книжного
// чата 8 достаточно; экономит диск VPS).
const MAX_FILE_SIZE_BYTES = 8 * 1024 * 1024;

// ФИКСИРОВАННЫЙ срок действия signed URL картинки — 1 января 2099, 00:00 UTC
// (Unix-секунды). Это НЕ «now + TTL», а КОНСТАНТА.
//
// Почему именно константа, а не длинный TTL:
// Раньше URL картинки генерировался как (Date.now() + 10 лет). Срок длинный,
// НО точка отсчёта — текущий момент, поэтому при КАЖДОЙ отдаче истории exp
// получался чуть другим (22:00 vs 22:05) → другой exp → другая подпись (sig
// зависит от exp) → ДРУГОЙ URL. Клиент (cached_network_image) видел каждый раз
// новый URL и грузил картинку заново, кэш не попадал.
//
// С фиксированным exp (константа 2099) одна и та же картинка ВСЕГДА даёт один
// и тот же URL (exp одинаковый → sig одинаковый → URL идентичный). Клиент
// кэширует её на диск и больше не качает — мгновенный показ, как в Telegram.
//
// Безопасность не страдает: защиту картинки даёт ПОДПИСЬ (sig) — без неё URL
// невалиден, чужой не откроет. Срок (2099) для картинки чата роли не играет:
// она иммутабельна (uuid в имени) и не платный контент. Аудио (audio.service)
// остаётся с TTL 1 час — там защита от шеринга платного контента нужна.
//
// Для АВАТАРА это свойство критично вдвойне: его URL хранится в User.avatarUrl
// и попадает в каждое сообщение чата (снапшот автора). Стабильный URL = аватар
// кэшируется один раз и не мигает при каждой загрузке ленты.
const IMAGE_URL_FIXED_EXP = Math.floor(Date.UTC(2099, 0, 1) / 1000);

/**
 * Подпапка относительно AUDIO_BASE_PATH где лежат картинки чата.
 * Полный путь: <AUDIO_BASE_PATH>/club-images/<clubMonthId>/<file>
 */
function clubImagesDir(clubMonthId) {
  return path.join(config.audio.basePath, 'club-images', String(clubMonthId));
}

/**
 * Относительный путь файла от AUDIO_BASE_PATH (для подписи URL).
 * Например: 'club-images/6a06.../a1b2c3d4.jpg'
 */
function relativeImagePath(clubMonthId, fileName) {
  return path.posix.join('club-images', String(clubMonthId), fileName);
}

/**
 * Папка аватаров пользователя (Фаза 6, 6.2 — экран 4.46).
 * Полный путь: <AUDIO_BASE_PATH>/avatars/<userId>/<file>
 *
 * Своя папка на юзера, а не общая свалка: удобно чистить при удалении
 * аккаунта и видеть глазами, чей файл.
 */
function avatarsDir(userId) {
  return path.join(config.audio.basePath, 'avatars', String(userId));
}

/**
 * Относительный путь аватара от AUDIO_BASE_PATH (для подписи URL).
 * Например: 'avatars/6a3e.../a1b2c3d4.jpg'
 */
function relativeAvatarPath(userId, fileName) {
  return path.posix.join('avatars', String(userId), fileName);
}

/**
 * Папка фото своих книг на полке (UPDATES-PLAN G2, 10.12.2026).
 * Полный путь: <AUDIO_BASE_PATH>/shelf/<userId>/<file>. Своя папка на
 * участницу — удаляется целиком вместе с аккаунтом (A4).
 */
function shelfDir(userId) {
  return path.join(config.audio.basePath, 'shelf', String(userId));
}

/** Относительный путь фото полки от AUDIO_BASE_PATH: 'shelf/<userId>/<file>'. */
function relativeShelfPath(userId, fileName) {
  return path.posix.join('shelf', String(userId), fileName);
}

/**
 * Папка фото дня серии (UPDATES-PLAN I7, 13.12.2026): <AUDIO_BASE_PATH>/streak/<userId>/.
 * Удаляется целиком вместе с аккаунтом (A4).
 */
function streakDir(userId) {
  return path.join(config.audio.basePath, 'streak', String(userId));
}

/** Относительный путь фото дня: 'streak/<userId>/<file>'. */
function relativeStreakPath(userId, fileName) {
  return path.posix.join('streak', String(userId), fileName);
}

/**
 * Папка фото ленты (UPDATES-PLAN H2, 18.12.2026): <AUDIO_BASE_PATH>/feed/<userId>/.
 * Полное фото и превью лежат рядом. Удаляется целиком вместе с аккаунтом (A4).
 */
function feedDir(userId) {
  return path.join(config.audio.basePath, 'feed', String(userId));
}

/** Относительный путь фото ленты: 'feed/<userId>/<file>'. */
function relativeFeedPath(userId, fileName) {
  return path.posix.join('feed', String(userId), fileName);
}

/** Абсолютный путь файла по относительному (от AUDIO_BASE_PATH). */
function absoluteImagePath(relPath) {
  return path.join(config.audio.basePath, relPath);
}

/**
 * Сгенерировать уникальное имя файла картинки.
 * Формат: <random-hex-16>.<ext>
 */
function generateImageFileName(ext) {
  const id = crypto.randomBytes(16).toString('hex');
  return `${id}.${ext}`;
}

/**
 * Подписать payload HMAC-SHA256 секретом config.audio.secret.
 * Идентично signPayload в audio.service (тот же секрет, тот же алгоритм,
 * тот же формат payload `filename:expiresAt`), поэтому verifySignedUrl из
 * audio.service корректно проверит подпись. Воспроизводим здесь, чтобы не
 * менять audio.service ради экспорта приватной функции.
 */
function signPayload(filename, expiresAt) {
  const payload = `${filename}:${expiresAt}`;
  return crypto
    .createHmac('sha256', config.audio.secret)
    .update(payload)
    .digest('hex');
}

/**
 * Сгенерировать signed URL для картинки чата с ФИКСИРОВАННЫМ exp.
 *
 * filename — относительный путь от AUDIO_BASE_PATH (см. relativeImagePath
 * и relativeAvatarPath).
 *
 * Ключевое отличие от аудио: exp = IMAGE_URL_FIXED_EXP (константа 2099), а НЕ
 * (now + TTL). Поэтому URL одной картинки ВСЕГДА идентичен между отдачами →
 * клиент кэширует на диск → мгновенный показ. См. подробный комментарий у
 * IMAGE_URL_FIXED_EXP выше.
 *
 * Формат идентичен audio.service.generateSignedUrl, только префикс /images/
 * и exp фиксированный. verifySignedUrl (из audio.service) проверит exp (2099,
 * не истёк) и sig (совпадёт) — URL валиден.
 */
function generateImageSignedUrl(filename) {
  const expiresAt = IMAGE_URL_FIXED_EXP;
  const signature = signPayload(filename, expiresAt);

  // encodeURI чтобы слэши внутри filename сохранились как `/`,
  // но любые специальные символы экранировались корректно.
  const safeFilename = filename
    .split('/')
    .map(encodeURIComponent)
    .join('/');

  return `${config.publicBaseUrl}/images/${safeFilename}?exp=${expiresAt}&sig=${signature}`;
}

module.exports = {
  normalizeUpload,
  ALLOWED_MIME,
  MAX_FILE_SIZE_BYTES,
  IMAGE_URL_FIXED_EXP,
  clubImagesDir,
  relativeImagePath,
  avatarsDir,
  relativeAvatarPath,
  shelfDir,
  relativeShelfPath,
  streakDir,
  relativeStreakPath,
  feedDir,
  relativeFeedPath,
  absoluteImagePath,
  generateImageFileName,
  generateImageSignedUrl,
  // verifySignedUrl переэкспортируем — routes/images.js использует ту же
  // проверку что и аудио (тот же секрет, тот же алгоритм).
  verifySignedUrl,
};

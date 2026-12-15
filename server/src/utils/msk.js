/**
 * Время команды — московское (решение 15.12.2026: в админке и CRM всё, что
 * вводится и показывается, — по Москве; Минск живёт по тому же времени).
 * В базе время по-прежнему хранится в UTC, здесь только перевод.
 *
 * Москва — UTC+3 круглый год (перехода на летнее время нет с 2014 года),
 * поэтому сдвиг постоянный и не зависит от пояса сервера.
 */
const MSK_OFFSET_MS = 3 * 60 * 60 * 1000;
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 'YYYY-MM-DD' → [год, месяц, день] или null. */
function parseYmd(s) {
  const m = DAY_RE.exec(String(s || '').trim());
  if (!m) {return null;}
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) {return null;}
  return [y, mo, d];
}

/** 00:00:00.000 по Москве указанного дня ('YYYY-MM-DD') или null. */
function mskDayStart(ymd) {
  const p = parseYmd(ymd);
  return p ? new Date(Date.UTC(p[0], p[1] - 1, p[2]) - MSK_OFFSET_MS) : null;
}

/** 23:59:59.999 по Москве указанного дня ('YYYY-MM-DD') или null. */
function mskDayEnd(ymd) {
  const start = mskDayStart(ymd);
  return start ? new Date(start.getTime() + 24 * 60 * 60 * 1000 - 1) : null;
}

/** Дата по Москве в виде 'YYYY-MM-DD'. */
function mskYmd(date = new Date()) {
  return new Date(new Date(date).getTime() + MSK_OFFSET_MS).toISOString().slice(0, 10);
}

/** Начало и конец сегодняшнего (по Москве) дня. */
function mskTodayStart(now = new Date()) {
  return mskDayStart(mskYmd(now));
}
function mskTodayEnd(now = new Date()) {
  return mskDayEnd(mskYmd(now));
}

/**
 * Дата из поля «до какого дня»: 'YYYY-MM-DD' → конец этого дня по Москве;
 * полная дата со временем (ISO) — как есть. Неверное значение → null.
 */
function untilEndOfMskDay(value) {
  if (value instanceof Date) {return Number.isNaN(value.getTime()) ? null : value;}
  const s = String(value || '').trim();
  if (!s) {return null;}
  if (DAY_RE.test(s)) {return mskDayEnd(s);}
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

module.exports = {
  MSK_OFFSET_MS,
  parseYmd,
  mskDayStart,
  mskDayEnd,
  mskYmd,
  mskTodayStart,
  mskTodayEnd,
  untilEndOfMskDay,
};

const crypto = require('crypto');
const config = require('../../config');
const logger = require('../../config/logger');
const CrmSend = require('../models/CrmSend');
const CrmClient = require('../models/CrmClient');
const CrmProduct = require('../models/CrmProduct');
const Package = require('../../models/Package');
const Book = require('../../models/Book');

/**
 * Письма CRM клиенткам (CRM-PLAN F1–F3, 01.12.2026).
 *
 * Отправка — SMTP из config.crmMail: сервис (Amazon SES, Яндекс Postbox,
 * Unisender Go, Mailtrap) меняется переменными окружения, код тот же.
 * Пока сервис не выбран и переменные не заданы — письма не уходят, а запись
 * в CrmSend получает статус 'skipped' (видно, что не ушло, можно отправить позже).
 *
 * Письма об операциях (после оплаты, ссылка на оплату) уходят всегда.
 * Рекламные (marketing: true) — только тем, кто не отписался, с заголовком
 * List-Unsubscribe и ссылкой отписки (F3).
 */

let nodemailer = null;
try {
  // eslint-disable-next-line global-require
  nodemailer = require('nodemailer');
} catch (err) {
  logger.warn('Пакет nodemailer не установлен — письма CRM не отправляются');
}

const SUPPORT = Object.freeze({
  manager: 'https://t.me/manager_bookclub',
  phone: '+375 33 620 56 52',
});
const PAY_BASE = 'https://pay.chitatel.app';

let transport = null;

const isConfigured = () => {
  const c = config.crmMail || {};
  return Boolean(nodemailer && c.host && c.user && c.pass);
};

function getTransport() {
  if (transport) {return transport;}
  if (!isConfigured()) {return null;}
  const { host, port, user, pass } = config.crmMail;
  transport = nodemailer.createTransport({ host, port, secure: port === 465, auth: { user, pass } });
  return transport;
}

/**
 * Служебный заголовок почтового сервиса. Unisender Go принимает настройки
 * письма через SMTP в заголовке X-UNISENDER-GO (JSON): global_language — язык
 * их строки и страницы отписки (ru), skip_unsubscribe — убрать их строку
 * (только после разрешения поддержки Unisender). Другим сервисам — ничего.
 */
function providerHeaders() {
  const c = config.crmMail || {};
  if (!/unisender/i.test(String(c.host || ''))) {return {};}
  const opts = { global_language: 'ru' };
  if (c.skipProviderUnsubscribe) {opts.skip_unsubscribe = 1;}
  return { 'X-UNISENDER-GO': JSON.stringify(opts) };
}

/* ------------------------------------------------------------------ *
 *                          ОТПИСКА (F3)                               *
 * ------------------------------------------------------------------ */

const unsubSecret = () => `${config.jwt.secret}:crm-unsubscribe`;
const sign = (id) => crypto.createHmac('sha256', unsubSecret()).update(String(id)).digest('base64url').slice(0, 22);

/** Токен отписки: <clientId>.<подпись>. Не истекает: ссылка из старого письма работает. */
const unsubToken = (clientId) => `${clientId}.${sign(clientId)}`;
const unsubUrl = (clientId) => `${PAY_BASE}/unsubscribe/${unsubToken(clientId)}`;

function verifyUnsub(token) {
  const m = /^([a-f0-9]{24})\.([A-Za-z0-9_-]{22})$/.exec(String(token || ''));
  if (!m) {return null;}
  const expected = Buffer.from(sign(m[1]));
  const got = Buffer.from(m[2]);
  if (expected.length !== got.length || !crypto.timingSafeEqual(expected, got)) {return null;}
  return m[1];
}

/** Отписать от рассылок. Письма об оплатах продолжают приходить. */
async function unsubscribe(token) {
  const id = verifyUnsub(token);
  if (!id) {return { ok: false };}
  const client = await CrmClient.findById(id);
  if (!client) {return { ok: false };}
  if (!client.marketingOptOut) {
    client.marketingOptOut = new Date();
    await client.save();
  }
  return { ok: true };
}

/* ------------------------------------------------------------------ *
 *                             ОТПРАВКА                                *
 * ------------------------------------------------------------------ */

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Текст → простой HTML: абзацы, ссылки кликабельны. */
function textToHtml(text) {
  const linkify = (line) => esc(line).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}">${u}</a>`);
  const paras = String(text).split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px">${p.split('\n').map(linkify).join('<br>')}</p>`);
  return `<!DOCTYPE html><html lang="ru"><body style="margin:0;padding:24px;background:#F7F5F2;font:15px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1C1F26"><div style="max-width:560px;margin:0 auto;background:#fff;border-radius:12px;padding:24px">${paras.join('')}</div></body></html>`;
}

/**
 * Отправить письмо и записать в CrmSend.
 * → { status: 'sent' | 'skipped' | 'failed' | 'optout', sendId }
 */
async function send({ to, subject, text, clientId, orderId = null, autoKey, marketing = false, attachments = null }) {
  if (marketing) {
    const c = await CrmClient.findById(clientId).select('marketingOptOut').lean();
    if (c && c.marketingOptOut) {return { status: 'optout', sendId: null };}
  }
  const body = marketing ? `${text}\n\nОтписаться от рассылок: ${unsubUrl(clientId)}` : text;
  const rec = await CrmSend.create({ clientId, orderId, autoKey, channel: 'email', to, subject, status: 'queued' });
  const t = getTransport();
  if (!t) {
    await CrmSend.updateOne({ _id: rec._id }, { $set: { status: 'skipped', error: 'Почтовый сервис не подключён' } });
    return { status: 'skipped', sendId: rec._id };
  }
  const headers = providerHeaders();
  if (marketing) {
    headers['List-Unsubscribe'] = `<${unsubUrl(clientId)}>`;
    headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
  }
  try {
    const info = await t.sendMail({
      from: config.crmMail.from,
      replyTo: config.crmMail.replyTo || undefined,
      to,
      subject,
      text: body,
      html: textToHtml(body),
      headers,
      attachments: attachments || undefined,
    });
    await CrmSend.updateOne({ _id: rec._id }, { $set: { status: 'sent', extId: info && info.messageId ? String(info.messageId) : null } });
    return { status: 'sent', sendId: rec._id };
  } catch (err) {
    logger.error('CRM: письмо не отправлено', { message: err.message, code: err.code });
    await CrmSend.updateOne({ _id: rec._id }, { $set: { status: 'failed', error: String(err.message).slice(0, 300) } });
    return { status: 'failed', sendId: rec._id };
  }
}

/* ------------------------------------------------------------------ *
 *                        ПИСЬМО ПОСЛЕ ОПЛАТЫ (F2)                     *
 * ------------------------------------------------------------------ */

const APP_LINE = 'Разбор также доступен в приложении ЧИТАТЕЛЬ, войдите под этой почтой.';

/** Ссылки на Telegram-каналы, которые открывает продукт: [{ title, url }]. */
async function channelLinks(product) {
  const g = product.grant || {};
  let slugs = [];
  if (g.type === 'book') {slugs = g.bookSlugs || [];}
  if (g.type === 'pack' && g.packageSlug) {
    const pkg = await Package.findOne({ packageSlug: g.packageSlug }).select('bookSlugs').lean();
    slugs = (pkg && pkg.bookSlugs) || [];
  }
  const own = product.tgLink ? [{ title: product.name, url: product.tgLink }] : [];
  if (!slugs.length || (g.type === 'book' && slugs.length === 1 && own.length)) {return own;}
  // Пакет, факультатив или несколько разборов: каналы — у продуктов-разборов.
  const [books, products] = await Promise.all([
    Book.find({ bookSlug: { $in: slugs } }).select('bookSlug title').lean(),
    CrmProduct.find({ 'grant.type': 'book', 'grant.bookSlugs': { $in: slugs }, tgLink: { $ne: null } }).select('grant.bookSlugs tgLink').lean(),
  ]);
  const titleOf = new Map(books.map((b) => [b.bookSlug, b.title]));
  const out = [];
  slugs.forEach((s) => {
    const p = products.find((x) => (x.grant.bookSlugs || []).length === 1 && x.grant.bookSlugs[0] === s);
    if (p && p.tgLink) {out.push({ title: titleOf.get(s) || s, url: p.tgLink });}
  });
  return out.length ? out : own;
}

/* ---------------------- ПОДАРОК С СЕРТИФИКАТОМ (E10) ---------------------- */

const CERT_FILE = 'Сертификат Книжного клуба Анны Бусел.pdf';
const RELATION_NOM = { friend: 'Ваша подруга', sister: 'Ваша сестра', mom: 'Ваша мама' };

/** Подарок с сертификатом: продукт клуба и заказ со страницы оплаты (есть from/design). */
function isCertificateGift(order, product) {
  const g = order && order.gift;
  return Boolean(g && g.email && product && product.cat === 'club' && g.design);
}

/** PDF сертификата для письма; не собрался — письмо уходит без вложения. */
async function certificateAttachment(order, product, buyer) {
  try {
    // eslint-disable-next-line global-require
    const cert = require('./certificate.service');
    const pdf = await cert.pdfForOrder(order, product, buyer);
    return [{ filename: CERT_FILE, content: pdf, contentType: 'application/pdf' }];
  } catch (err) {
    logger.error('CRM: сертификат не собран', { orderId: String(order._id), message: err.message });
    return null;
  }
}

const ruDay = (d) => new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', day: 'numeric', month: 'long' }).format(new Date(d));

/** Письмо дарительнице сразу после оплаты: сертификат, чтобы распечатать или переслать. */
function buildGiverLetter({ order, product, buyer }) {
  const g = order.gift || {};
  const lines = [buyer && buyer.name ? `Здравствуйте, ${buyer.name}!` : 'Здравствуйте!', ''];
  lines.push(`Спасибо за подарок! Заказ №${order.num}: ${product.name}.`);
  lines.push('', 'Сертификат во вложении: его можно распечатать или переслать.');
  const who = g.name ? `${g.name} (${g.email})` : g.email;
  if (g.deliverAt && !g.deliveredAt && new Date(g.deliverAt) > new Date()) {
    lines.push(`${ruDay(g.deliverAt)} мы отправим его и инструкцию для входа в приложение ЧИТАТЕЛЬ на почту ${who}, в этот же день откроется доступ.`);
  } else {
    lines.push(`Мы уже отправили его и инструкцию для входа в приложение ЧИТАТЕЛЬ на почту ${who}, доступ открыт.`);
  }
  lines.push('', `Если нужно поменять дату или почту, напишите менеджеру: ${SUPPORT.manager}`, '', 'Книжный клуб Анны Бусел');
  return { subject: `Сертификат в подарок: ${product.name}`, text: lines.join('\n') };
}

/** Письмо дарительнице с сертификатом. force — ещё раз (кнопка в CRM). */
async function sendGiftToGiver(order, { force = false } = {}) {
  const product = order.productId ? await CrmProduct.findById(order.productId).lean() : null;
  if (!isCertificateGift(order, product)) {return { status: 'not_needed' };}
  if (!force) {
    const was = await CrmSend.findOne({ orderId: order._id, autoKey: 'gift_giver', status: 'sent' }).select('_id').lean();
    if (was) {return { status: 'already_sent' };}
  }
  const buyer = await CrmClient.findById(order.clientId).lean();
  if (!buyer || !buyer.primaryEmail) {return { status: 'no_email' };}
  const attachments = await certificateAttachment(order, product, buyer);
  return send({ to: buyer.primaryEmail, ...buildGiverLetter({ order, product, buyer }), clientId: buyer._id, orderId: order._id, autoKey: 'gift_giver', attachments });
}

/** Собрать письмо после оплаты. recipient — кто получает доступ (подарок — получательница). */
async function buildPaidLetter({ order, product, recipient, buyer }) {
  const g = (product.grant || {}).type;
  const links = await channelLinks(product);
  const lines = [];
  const gift = Boolean(order.gift && order.gift.recipientClientId && buyer && String(buyer._id) !== String(recipient._id));
  const cert = gift && isCertificateGift(order, product);
  const og = order.gift || {};
  const greetName = recipient.name || (cert && og.name) || '';
  lines.push(greetName ? `Здравствуйте, ${greetName}!` : 'Здравствуйте!');
  lines.push('');
  if (cert) {
    const from = [RELATION_NOM[og.from] || 'Ваша подруга', og.fromName || buyer.name].filter(Boolean).join(' ');
    lines.push(`${from} дарит вам участие в Книжном клубе Анны Бусел: ${product.name}.`);
    lines.push('Сертификат во вложении.');
    if (og.wish) {lines.push('', `Пожелание: «${og.wish}»`);}
  } else if (gift) {
    lines.push(`${buyer.name || 'Вам'} ${buyer.name ? 'дарит вам' : 'подарили'}: ${product.name}.`);
  } else {
    lines.push(`Спасибо за оплату! Заказ №${order.num}: ${product.name}.`);
  }
  if (product.letter) {lines.push('', product.letter.trim());}
  if (links.length === 1) {
    lines.push('', `Ссылка на Telegram-канал: ${links[0].url}`);
  } else if (links.length > 1) {
    lines.push('', 'Ссылки на Telegram-каналы:');
    links.forEach((l) => lines.push(`${l.title}: ${l.url}`));
  }
  if (g === 'book' || g === 'pack') {lines.push('', APP_LINE);}
  if (cert) {
    lines.push('', `Клуб открыт в приложении ЧИТАТЕЛЬ: войдите в приложение под почтой ${recipient.primaryEmail || og.email}.`);
  } else if (['month', 'months', 'year'].includes(g)) {lines.push('', 'Клуб также доступен в приложении ЧИТАТЕЛЬ, войдите под этой почтой.');}
  if (['book', 'pack', 'month', 'months', 'year'].includes(g) && !recipient.appUserId) {
    lines.push('Если вы ещё не зарегистрированы в приложении, зарегистрируйтесь с этой почтой, и всё появится само.');
  }
  if (g === 'deposit') {lines.push('', 'Сумма зачислена на ваш баланс. Оплачивать с него можно на страницах оплаты клуба и разборов.');}
  lines.push('', `Если что-то не открывается, напишите менеджеру: ${SUPPORT.manager}`, '', 'Книжный клуб Анны Бусел');
  const subject = gift ? `Вам подарок: ${product.name}` : `Доступ открыт: ${product.name}`;
  return { subject, text: lines.join('\n') };
}

const LETTER_SOURCES = ['site', 'manual'];

/**
 * Письмо после оплаты по заказу. force — отправить ещё раз (кнопка в CRM).
 * Заказы из сторов, админки и импорта писем не получают.
 */
async function notifyPaid(order, { force = false } = {}) {
  if (!LETTER_SOURCES.includes(order.source) || order.purchaseId) {return { status: 'not_needed' };}
  if (!force) {
    const was = await CrmSend.findOne({ orderId: order._id, autoKey: 'paid', status: 'sent' }).select('_id').lean();
    if (was) {return { status: 'already_sent' };}
  }
  const product = order.productId ? await CrmProduct.findById(order.productId).lean() : null;
  if (!product) {return { status: 'no_product' };}
  const buyer = await CrmClient.findById(order.clientId).lean();
  const recipientId = (order.gift && order.gift.recipientClientId) || order.clientId;
  const recipient = String(recipientId) === String(order.clientId) ? buyer : await CrmClient.findById(recipientId).lean();
  if (!recipient || !recipient.primaryEmail) {return { status: 'no_email' };}
  const letter = await buildPaidLetter({ order, product, recipient, buyer });
  const gift = Boolean(order.gift && order.gift.recipientClientId && String(recipientId) !== String(order.clientId));
  const attachments = gift && isCertificateGift(order, product) ? await certificateAttachment(order, product, buyer) : null;
  return send({ to: recipient.primaryEmail, ...letter, clientId: recipient._id, orderId: order._id, autoKey: 'paid', attachments });
}

/** Ссылка на оплату счёта на почту клиентки (кнопка «Отправить на почту»). */
async function sendInvoice(order, url) {
  const client = await CrmClient.findById(order.clientId).lean();
  if (!client || !client.primaryEmail) {return { status: 'no_email' };}
  const product = order.productId ? await CrmProduct.findById(order.productId).select('name').lean() : null;
  const total = Math.round(((order.price || 0) - (order.discount || 0)) * 100) / 100;
  const text = [
    client.name ? `Здравствуйте, ${client.name}!` : 'Здравствуйте!',
    '',
    `Ссылка на оплату заказа №${order.num}: ${product ? product.name : 'заказ'}, ${total} ${order.cur}.`,
    '',
    url,
    '',
    `Если возникнут вопросы, напишите менеджеру: ${SUPPORT.manager}`,
    '',
    'Книжный клуб Анны Бусел',
  ].join('\n');
  return send({ to: client.primaryEmail, subject: `Ссылка на оплату: заказ №${order.num}`, text, clientId: client._id, orderId: order._id, autoKey: 'invoice' });
}

/**
 * Код из письма, чтобы увидеть и потратить баланс на странице оплаты (E5, L7).
 * Письмо об операции — уходит и отписавшимся. Сам код в CrmSend не пишется.
 */
async function sendBalanceCode({ to, code, clientId, ttlMin }) {
  const text = [
    'Здравствуйте!',
    '',
    `Код для оплаты с баланса: ${code}`,
    '',
    `Введите его на странице оплаты. Код действует ${ttlMin} минут.`,
    'Если вы не запрашивали код, просто не обращайте внимания на это письмо.',
    '',
    'Книжный клуб Анны Бусел',
  ].join('\n');
  return send({ to, subject: 'Код для оплаты с баланса', text, clientId, autoKey: 'balance_code' });
}

/** Письмо с реквизитами для перевода (E7). cards: [{ name, cur, details }]. */
function buildTransferLetter({ order, client, product, cards, amount, cur }) {
  const lines = [
    client && client.name ? `Здравствуйте, ${client.name}!` : 'Здравствуйте!',
    '',
    `Заказ №${order.num}: ${product ? product.name : order.productTitle || 'заказ'}.`,
    `К переводу: ${String(amount).replace('.', ',')} ${cur}.`,
    '',
  ];
  (cards || []).forEach((c, i) => {
    if (cards.length > 1) {lines.push(`${i + 1}. ${c.name}`);}
    lines.push(String(c.details || '').trim(), '');
  });
  lines.push(
    `После перевода пришлите скрин менеджеру: ${SUPPORT.manager}`,
    'Она проведёт оплату, и доступ откроется.',
    '',
    'Книжный клуб Анны Бусел'
  );
  return { subject: `Реквизиты для оплаты: заказ №${order.num}`, text: lines.join('\n') };
}

/**
 * Реквизиты для перевода на карту (E7) — письмом, те же, что на странице оплаты.
 * Одно письмо на заказ: повторный выбор перевода не шлёт его снова.
 */
async function sendTransferDetails(order, { cards, amount, cur }) {
  const was = await CrmSend.findOne({ orderId: order._id, autoKey: 'transfer', status: 'sent' }).select('_id').lean();
  if (was) {return { status: 'already_sent' };}
  const client = await CrmClient.findById(order.clientId).lean();
  if (!client || !client.primaryEmail) {return { status: 'no_email' };}
  const product = order.productId ? await CrmProduct.findById(order.productId).select('name').lean() : null;
  const letter = buildTransferLetter({ order, client, product, cards, amount, cur });
  return send({ to: client.primaryEmail, ...letter, clientId: client._id, orderId: order._id, autoKey: 'transfer' });
}

/** Только для тестов. */
function _resetForTests() {
  transport = null;
}

module.exports = {
  APP_LINE,
  isConfigured,
  providerHeaders,
  unsubToken,
  unsubUrl,
  verifyUnsub,
  unsubscribe,
  textToHtml,
  send,
  channelLinks,
  buildPaidLetter,
  notifyPaid,
  isCertificateGift,
  buildGiverLetter,
  sendGiftToGiver,
  sendInvoice,
  sendBalanceCode,
  buildTransferLetter,
  sendTransferDetails,
  _resetForTests,
};

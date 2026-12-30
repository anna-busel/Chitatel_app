/**
 * Подарочный сертификат (CRM-PLAN E10, 30.12.2026): PDF 21×15 см.
 *
 * Подложки — шаблоны Гульнары из Канвы (server/assets/certificates/1–8.jpg),
 * в них уже закрашен переменный блок (заголовок, обращение, текст) и дата;
 * логотип, подпись «Увидимся в клубе! Анна Бусел» и Inst остались. Сверху
 * пишем: «СЕРТИФИКАТ НА УЧАСТИЕ В КЛУБЕ» (Playfair Display — замена The
 * Youngest, решение Гульнары 28.12), обращение и текст (Open Sans) и дату
 * доставки. Пожелание дарительницы на сертификат не пишем, оно идёт в письме
 * получательнице (Гульнара 30.12).
 *
 * 1–4 — обычные, 5–8 — новогодние: на выбор с 1 декабря по 10 января
 * (Гульнара 23.12), остальное время — только 1–4.
 */
const path = require('path');
const PDFDocument = require('pdfkit');
const { mskYmd } = require('../../utils/msk');

const ASSETS = path.join(__dirname, '..', '..', '..', 'assets');
const FONTS = path.join(ASSETS, 'fonts');
// Подложка 2000×1429 px; страница 21×15 см. Координаты ниже — в пикселях подложки.
const PX_W = 2000;
const PAGE_W = (210 / 25.4) * 72;
const PAGE_H = (150 / 25.4) * 72;
const S = PAGE_W / PX_W;

// Где на шаблоне начинается подпись (текст должен кончиться выше) и строка Inst.
const TEMPLATES = {
  1: { sigTop: 1105, footTop: 1345 },
  2: { sigTop: 1022, footTop: 1323 },
  3: { sigTop: 1022, footTop: 1323 },
  4: { sigTop: 1100, footTop: 1374 },
  5: { sigTop: 1022, footTop: 1323 },
  6: { sigTop: 1022, footTop: 1323 },
  7: { sigTop: 1022, footTop: 1323 },
  8: { sigTop: 1022, footTop: 1323 },
};
const REGULAR = [1, 2, 3, 4];
const NEW_YEAR = [5, 6, 7, 8];
const COL_LEFT = 145;
const COL_RIGHT = 955;
const TEXT = '#4A3F3C';

const RELATIONS = {
  friend: { who: 'Твоя подруга', with: 'подругой' },
  sister: { who: 'Твоя сестра', with: 'сестрой' },
  mom: { who: 'Твоя мама', with: 'мамой' },
};

/** Какие дизайны можно выбрать в этот день (по Москве). */
function designsFor(date = new Date()) {
  const [, m, d] = mskYmd(date).split('-').map(Number);
  const newYear = m === 12 || (m === 1 && d <= 10);
  return newYear ? [...REGULAR, ...NEW_YEAR] : [...REGULAR];
}

const plural = (n, one, few, many) => {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) {return many;}
  if (b > 1 && b < 5) {return few;}
  if (b === 1) {return one;}
  return many;
};

// Сезон по первому месяцу: декабрь — зимний, март — весенний и т.д.
const SEASON_BY_START = { 12: 'зимний', 3: 'весенний', 6: 'летний', 9: 'осенний' };

/** Три месяца подряд, начиная с первого месяца сезона, → «зимний» и т.п. */
function seasonOf(months) {
  const ms = (months || []).map((k) => String(k).split('-').map(Number)).filter((x) => x.length === 2 && x[0] && x[1]);
  if (ms.length !== 3) {return null;}
  const idx = ms.map(([y, m]) => y * 12 + (m - 1));
  if (idx[1] !== idx[0] + 1 || idx[2] !== idx[1] + 1) {return null;}
  return SEASON_BY_START[ms[0][1]] || null;
}

/**
 * «на ближайший месяц» + «этот месяц будет …» по тому, что открывает продукт.
 * Сезон (Гульнара 30.12): «на ближайшие три месяца» и «этот зимний сезон будет …».
 */
function periodOf(product) {
  const g = (product && product.grant) || {};
  if (g.type === 'year') {
    return { on: 'на целый год', will: 'этот год будет действительно полезным и интересным' };
  }
  const n = g.type === 'months' ? (g.months || []).length : 1;
  const season = g.type === 'months' ? seasonOf(g.months) : null;
  if (season) {
    return { on: 'на ближайшие три месяца', will: `этот ${season} сезон будет действительно полезным и интересным` };
  }
  if (n > 1) {
    return {
      on: `на ${n} ${plural(n, 'месяц', 'месяца', 'месяцев')} в клубе`,
      will: 'эти месяцы будут действительно полезными и интересными',
    };
  }
  return { on: 'на ближайший месяц', will: 'этот месяц будет действительно полезным и интересным' };
}

const ruDate = (date) => {
  const [y, m, d] = mskYmd(date).split('-');
  return `${d}.${m}.${y}`;
};

/**
 * Данные сертификата из заказа и продукта.
 * order.gift: { name, email, from, fromName, design, deliverAt }; wish — в письме.
 */
function certificateData(order, product, buyer) {
  const gift = order.gift || {};
  const design = TEMPLATES[gift.design] ? Number(gift.design) : 1;
  return {
    design,
    recipientName: (gift.name || '').trim(),
    relation: RELATIONS[gift.from] ? gift.from : 'friend',
    fromName: (gift.fromName || (buyer && buyer.name) || '').trim(),
    email: gift.email || '',
    period: periodOf(product),
    date: gift.deliverAt || order.updatedAt || new Date(),
  };
}

function registerFonts(doc) {
  doc.registerFont('title', path.join(FONTS, 'PlayfairDisplay-Regular.ttf'));
  doc.registerFont('body', path.join(FONTS, 'OpenSans-Regular.ttf'));
  doc.registerFont('bold', path.join(FONTS, 'OpenSans-Bold.ttf'));
}

/** Текст сертификата: абзацы из кусков { text, font }. */
function paragraphs(d) {
  const rel = RELATIONS[d.relation];
  const first = [];
  if (d.recipientName) {first.push({ text: `${d.recipientName}! `, font: 'bold' });}
  first.push({ text: `${rel.who} `, font: 'body' });
  if (d.fromName) {first.push({ text: `${d.fromName} `, font: 'bold' });}
  first.push({ text: `позаботилась о твоём интеллектуальном досуге ${d.period.on}.`, font: 'body' });
  const second = [{
    text: `Поздравляю, во-первых, с такой замечательной ${rel.with}, а, во-вторых, с тем, что ${d.period.will}.`,
    font: 'body',
  }];
  return [first, second];
}

/** Высота текста при размере size (px подложки). */
function layout(doc, d, size) {
  const width = (COL_RIGHT - COL_LEFT) * S;
  const gap = size * 0.5 * S;
  let h = 0;
  paragraphs(d).forEach((parts, i) => {
    const fs2 = size * S;
    doc.font(parts[0].font).fontSize(fs2);
    const text = parts.map((p) => p.text).join('');
    h += doc.heightOfString(text, { width, lineGap: fs2 * 0.06 });
    if (i > 0) {h += gap;}
  });
  return h;
}

/** Собрать PDF → Buffer. */
function renderPdf(d) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: [PAGE_W, PAGE_H], margin: 0, info: { Title: 'Сертификат на участие в Книжном клубе Анны Бусел', Author: 'Книжный клуб Анны Бусел' } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    const t = TEMPLATES[d.design] || TEMPLATES[1];
    registerFonts(doc);

    doc.image(path.join(ASSETS, 'certificates', `${d.design}.jpg`), 0, 0, { width: PAGE_W, height: PAGE_H });
    doc.fillColor(TEXT);

    // Заголовок — две строки по центру колонки, как в шаблоне (верх строк 336 и 432 px).
    const colW = (COL_RIGHT - COL_LEFT + 40) * S;
    const colX = (COL_LEFT - 20) * S;
    doc.font('title').fontSize(74 * S);
    doc.text('СЕРТИФИКАТ', colX, 318 * S, { width: colW, align: 'center', lineBreak: false });
    doc.text('НА УЧАСТИЕ В КЛУБЕ', colX, 414 * S, { width: colW, align: 'center', lineBreak: false });

    // Текст: от 584 px до подписи; не влезает — уменьшаем шрифт.
    const top = 584;
    const bottom = t.sigTop - 25;
    let size = 36;
    while (size > 24 && layout(doc, d, size) > (bottom - top) * S) {size -= 1;}
    const width = (COL_RIGHT - COL_LEFT) * S;
    let y = top * S;
    paragraphs(d).forEach((parts, i) => {
      const fs2 = size * S;
      if (i > 0) {y += size * 0.5 * S;}
      doc.x = COL_LEFT * S;
      doc.y = y;
      parts.forEach((p, j) => {
        const opts = { width, align: 'left', lineGap: fs2 * 0.06, continued: j < parts.length - 1 };
        doc.font(p.font).fontSize(fs2);
        if (j === 0) {doc.text(p.text, COL_LEFT * S, y, opts);} else {doc.text(p.text, opts);}
      });
      y = doc.y;
    });

    // Дата — справа в строке с Inst.
    doc.font('bold').fontSize(34 * S);
    doc.text(ruDate(d.date), COL_LEFT * S, (t.footTop - 4) * S, { width: (COL_RIGHT - COL_LEFT) * S, align: 'right', lineBreak: false });
    doc.end();
  });
}

/** PDF сертификата по заказу. */
async function pdfForOrder(order, product, buyer) {
  return renderPdf(certificateData(order, product, buyer));
}

module.exports = {
  RELATIONS,
  REGULAR,
  NEW_YEAR,
  TEMPLATES,
  designsFor,
  periodOf,
  certificateData,
  renderPdf,
  pdfForOrder,
};

/**
 * CRM E10 (30.12.2026): подарок с датой доставки и сертификатом.
 * Сертификат (PDF), поля подарка со страницы, ожидание даты доставки, письма.
 */
const CrmProduct = require('../src/crm/models/CrmProduct');
const cert = require('../src/crm/services/certificate.service');
const { giftDetails } = require('../src/crm/services/pay.service');
const access = require('../src/crm/services/access.service');
const mail = require('../src/crm/services/crm-mail.service');

const MONTH = { _id: 'p1', name: 'Клуб · Тариф 1 · 1 месяц', cat: 'club', grant: { type: 'month' }, tgLink: null };

afterEach(() => jest.restoreAllMocks());

describe('сертификат', () => {
  test('новогодние дизайны — с 1 декабря по 10 января (по Москве)', () => {
    expect(cert.designsFor(new Date('2026-12-01T00:30:00+03:00'))).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(cert.designsFor(new Date('2027-01-10T23:00:00+03:00'))).toHaveLength(8);
    expect(cert.designsFor(new Date('2027-01-11T00:10:00+03:00'))).toEqual([1, 2, 3, 4]);
    expect(cert.designsFor(new Date('2027-06-15T12:00:00Z'))).toEqual([1, 2, 3, 4]);
  });

  test('срок в тексте по тому, что открывает продукт', () => {
    expect(cert.periodOf({ grant: { type: 'month' } }).on).toBe('на ближайший месяц');
    expect(cert.periodOf({ grant: { type: 'months', months: ['2026-12', '2027-1', '2027-2'] } })).toEqual({
      on: 'на ближайшие три месяца', will: 'этот зимний сезон будет действительно полезным и интересным' });
    expect(cert.periodOf({ grant: { type: 'months', months: ['2027-3', '2027-4', '2027-5'] } }).will).toMatch('этот весенний сезон');
    expect(cert.periodOf({ grant: { type: 'months', months: ['2027-1', '2027-2'] } }).on).toBe('на 2 месяца в клубе');
    expect(cert.periodOf({ grant: { type: 'months', months: ['2027-1', '2027-2', '2027-3'] } }).will).toMatch('эти месяцы будут');
    expect(cert.periodOf({ grant: { type: 'year' } }).on).toBe('на целый год');
  });

  test('PDF собирается, пожелание на сертификат не попадает', async () => {
    const base = { design: 2, recipientName: 'Анастасия', relation: 'friend', fromName: 'Алина', email: 'a@mail.ru', period: cert.periodOf(MONTH), date: new Date('2027-01-15T09:00:00Z') };
    const plain = await cert.renderPdf(base);
    expect(plain.slice(0, 4).toString()).toBe('%PDF');
    const ny = await cert.renderPdf({ ...base, design: 7, fromName: 'Алина-Александра Константиновна' });
    expect(ny.slice(0, 4).toString()).toBe('%PDF');
    expect(ny.length).toBeGreaterThan(50000);
    expect(cert.certificateData({ gift: { name: 'Оля', wish: 'Читай!' } }, MONTH, null).wish).toBeUndefined();
  });

  test('данные сертификата из заказа: неизвестный дизайн — первый, имя дарительницы — из покупательницы', () => {
    const d = cert.certificateData({ gift: { name: 'Оля', email: 'o@mail.ru', design: 42, from: 'x' } }, MONTH, { name: 'Маша' });
    expect(d).toMatchObject({ design: 1, recipientName: 'Оля', relation: 'friend', fromName: 'Маша' });
  });
});

describe('поля подарка со страницы', () => {
  const now = new Date('2027-03-01T10:00:00Z');

  test('имя получательницы и дарительницы обязательны', () => {
    expect(() => giftDetails({ email: 'o@mail.ru' }, 'Маша', now)).toThrow('имя получательницы');
    expect(() => giftDetails({ name: 'Оля' }, '', now)).toThrow('ваше имя');
    expect(giftDetails({ name: 'Оля' }, 'Маша', now).fromName).toBe('Маша');
  });

  test('дизайн вне сезона и неизвестное «кто дарит» — по умолчанию', () => {
    const g = giftDetails({ name: 'Оля', fromName: 'Маша', design: 6, from: 'boss' }, '', now);
    expect(g).toMatchObject({ design: 1, from: 'friend' });
    expect(giftDetails({ name: 'Оля', fromName: 'Маша', design: 3, from: 'mom' }, '', now)).toMatchObject({ design: 3, from: 'mom' });
  });

  test('дата доставки: прошлое и «через минуту» — сразу; дальше года — нельзя', () => {
    expect(giftDetails({ name: 'Оля', fromName: 'М', deliverAt: '2027-02-01T10:00:00Z' }, '', now).deliverAt).toBeNull();
    expect(giftDetails({ name: 'Оля', fromName: 'М', deliverAt: '2027-03-01T10:01:00Z' }, '', now).deliverAt).toBeNull();
    expect(giftDetails({ name: 'Оля', fromName: 'М', deliverAt: '2027-03-08T07:00:00Z' }, '', now).deliverAt).toEqual(new Date('2027-03-08T07:00:00Z'));
    expect(() => giftDetails({ name: 'Оля', fromName: 'М', deliverAt: '2028-06-01T10:00:00Z' }, '', now)).toThrow('через год');
    expect(() => giftDetails({ name: 'Оля', fromName: 'М', deliverAt: 'завтра' }, '', now)).toThrow('дату');
  });
});

describe('доступ по дате доставки', () => {
  const paid = (gift) => ({
    _id: 'o1', num: 600, status: 'paid', productId: 'p1', gift, granted: {}, payments: [{ amount: 100, at: new Date(), pending: false }], history: [],
    save: jest.fn(async () => {}),
  });

  test('до даты доставки доступ не открывается', async () => {
    jest.spyOn(CrmProduct, 'findById').mockReturnValue({ lean: () => Promise.resolve(MONTH) });
    const order = paid({ email: 'o@mail.ru', name: 'Оля', design: 2, deliverAt: new Date(Date.now() + 864e5), deliveredAt: null });
    expect(access.giftWaiting(order)).toBe(true);
    expect(await access.applyOrder(order)).toEqual({ action: 'noop', reason: 'gift_scheduled' });
    expect(order.gift.deliveredAt).toBeNull();
  });

  test('дата наступила — подарок отмечен доставленным до выдачи', () => {
    const order = paid({ email: 'o@mail.ru', deliverAt: new Date(Date.now() - 1000), deliveredAt: null });
    expect(access.giftWaiting(order)).toBe(false);
    expect(access.giftWaiting(paid({ email: 'o@mail.ru', deliverAt: new Date(Date.now() + 1000), deliveredAt: new Date() }))).toBe(false);
    expect(access.giftWaiting(paid({ email: null, deliverAt: new Date(Date.now() + 864e5) }))).toBe(false);
  });
});

describe('письма', () => {
  const order = {
    _id: 'o1', num: 601, clientId: 'c1',
    gift: { email: 'olya@mail.ru', name: 'Оля', from: 'sister', fromName: 'Маша', wish: 'Читай с удовольствием!', design: 3, recipientClientId: 'c2', deliverAt: new Date('2027-03-08T07:00:00Z'), deliveredAt: null },
  };

  test('дарительнице: сертификат во вложении и когда его получит подруга', () => {
    const l = mail.buildGiverLetter({ order: { ...order, gift: { ...order.gift, deliverAt: new Date(Date.now() + 864e5) } }, product: MONTH, buyer: { name: 'Маша' } });
    expect(l.subject).toBe('Сертификат в подарок: Клуб · Тариф 1 · 1 месяц');
    expect(l.text).toMatch('Сертификат во вложении');
    expect(l.text).toMatch('мы отправим его и инструкцию для входа в приложение ЧИТАТЕЛЬ на почту Оля (olya@mail.ru)');
    const now = mail.buildGiverLetter({ order: { ...order, gift: { ...order.gift, deliverAt: null } }, product: MONTH, buyer: { name: 'Маша' } });
    expect(now.text).toMatch('Мы уже отправили');
  });

  test('получательнице: от кого, пожелание и вход в приложение под её почтой', async () => {
    const l = await mail.buildPaidLetter({ order, product: MONTH, recipient: { _id: 'c2', name: '', primaryEmail: 'olya@mail.ru' }, buyer: { _id: 'c1', name: 'Мария' } });
    expect(l.subject).toBe('Вам подарок: Клуб · Тариф 1 · 1 месяц');
    expect(l.text).toMatch('Здравствуйте, Оля!');
    expect(l.text).toMatch('Ваша сестра Маша дарит вам участие в Книжном клубе Анны Бусел');
    expect(l.text).toMatch('Пожелание: «Читай с удовольствием!»');
    expect(l.text).toMatch('войдите в приложение под почтой olya@mail.ru');
  });

  test('подарок с сертификатом — только клуб и только заказ со страницы (есть дизайн)', () => {
    expect(mail.isCertificateGift(order, MONTH)).toBe(true);
    expect(mail.isCertificateGift(order, { ...MONTH, cat: 'content' })).toBe(false);
    expect(mail.isCertificateGift({ gift: { email: 'x@mail.ru' } }, MONTH)).toBe(false);
  });
});

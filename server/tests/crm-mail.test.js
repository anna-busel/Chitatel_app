/**
 * CRM F2/F3: письмо после оплаты (каналы, строка про приложение, подарок),
 * отправка без подключённого сервиса, отписка по подписанной ссылке.
 */
const CrmSend = require('../src/crm/models/CrmSend');
const CrmClient = require('../src/crm/models/CrmClient');
const CrmProduct = require('../src/crm/models/CrmProduct');
const Package = require('../src/models/Package');
const Book = require('../src/models/Book');
const mail = require('../src/crm/services/crm-mail.service');

const chain = (v) => {
  const c = {};
  ['select', 'sort', 'limit'].forEach((m) => { c[m] = () => c; });
  c.lean = () => Promise.resolve(v);
  return c;
};

afterEach(() => {
  jest.restoreAllMocks();
  mail._resetForTests();
});

const BUYER = { _id: '64a0000000000000000000c1', name: 'Ольга', primaryEmail: 'olga@mail.ru', appUserId: null };

describe('письмо после оплаты', () => {
  test('разбор: ссылка на канал, строка про приложение, регистрация с этой почтой', async () => {
    const product = { name: 'Разбор «Игрок»', tgLink: 'https://t.me/+igrok', grant: { type: 'book', bookSlugs: ['igrok'] } };
    const l = await mail.buildPaidLetter({ order: { num: 15100 }, product, recipient: BUYER, buyer: BUYER });
    expect(l.subject).toBe('Доступ открыт: Разбор «Игрок»');
    expect(l.text).toContain('Здравствуйте, Ольга!');
    expect(l.text).toContain('Заказ №15100');
    expect(l.text).toContain('Ссылка на Telegram-канал: https://t.me/+igrok');
    expect(l.text).toContain(mail.APP_LINE);
    expect(l.text).toContain('зарегистрируйтесь с этой почтой');
  });

  test('факультатив: каналы всех разборов пакета', async () => {
    jest.spyOn(Package, 'findOne').mockReturnValue(chain({ bookSlugs: ['faust', 'protsess'] }));
    jest.spyOn(Book, 'find').mockReturnValue(chain([{ bookSlug: 'faust', title: 'Фауст' }, { bookSlug: 'protsess', title: 'Процесс' }]));
    jest.spyOn(CrmProduct, 'find').mockReturnValue(chain([
      { grant: { bookSlugs: ['faust'] }, tgLink: 'https://t.me/+faust' },
      { grant: { bookSlugs: ['protsess'] }, tgLink: 'https://t.me/+protsess' },
    ]));
    const product = { name: 'Факультатив «Зарубежная классика»', tgLink: null, grant: { type: 'pack', packageSlug: 'facultativ_foreign' } };
    const l = await mail.buildPaidLetter({ order: { num: 1 }, product, recipient: { ...BUYER, appUserId: 'u1' }, buyer: BUYER });
    expect(l.text).toContain('Ссылки на Telegram-каналы:\nФауст: https://t.me/+faust\nПроцесс: https://t.me/+protsess');
    expect(l.text).not.toContain('зарегистрируйтесь');
  });

  test('подарок: тема и обращение для получательницы', async () => {
    const recipient = { _id: '64a0000000000000000000c2', name: 'Ира', primaryEmail: 'ira@mail.ru' };
    const product = { name: 'Клуб · Тариф 1 · 1 месяц', grant: { type: 'month' } };
    const l = await mail.buildPaidLetter({ order: { num: 2, gift: { recipientClientId: recipient._id } }, product, recipient, buyer: BUYER });
    expect(l.subject).toBe('Вам подарок: Клуб · Тариф 1 · 1 месяц');
    expect(l.text).toContain('Ольга дарит вам');
    expect(l.text).toContain('Клуб также доступен в приложении');
  });

  test('сервис не подключён — запись «skipped», письмо не уходит', async () => {
    jest.spyOn(CrmSend, 'create').mockResolvedValue({ _id: 's1' });
    const upd = jest.spyOn(CrmSend, 'updateOne').mockResolvedValue({});
    const r = await mail.send({ to: 'olga@mail.ru', subject: 'x', text: 'y', clientId: BUYER._id, autoKey: 'paid' });
    expect(r).toEqual({ status: 'skipped', sendId: 's1' });
    expect(upd.mock.calls[0][1].$set.status).toBe('skipped');
  });

  test('рассылка отписавшейся не уходит', async () => {
    jest.spyOn(CrmClient, 'findById').mockReturnValue(chain({ marketingOptOut: new Date() }));
    const create = jest.spyOn(CrmSend, 'create');
    const r = await mail.send({ to: 'a@b.c', subject: 'Акция', text: 't', clientId: BUYER._id, marketing: true });
    expect(r.status).toBe('optout');
    expect(create).not.toHaveBeenCalled();
  });

  test('заказы из стора и импорта писем не получают', async () => {
    expect((await mail.notifyPaid({ source: 'import' })).status).toBe('not_needed');
    expect((await mail.notifyPaid({ source: 'app_store', purchaseId: 'p' })).status).toBe('not_needed');
  });
});

describe('заголовок Unisender Go (24.12.2026)', () => {
  const config = require('../src/config');
  const saved = { ...config.crmMail };
  afterEach(() => { Object.assign(config.crmMail, saved); });

  test('Unisender: строка отписки сервиса по-русски', () => {
    Object.assign(config.crmMail, { host: 'smtp.go2.unisender.ru', skipProviderUnsubscribe: false });
    expect(JSON.parse(mail.providerHeaders()['X-UNISENDER-GO'])).toEqual({ global_language: 'ru' });
  });

  test('после разрешения поддержки строку сервиса убираем', () => {
    Object.assign(config.crmMail, { host: 'smtp.go2.unisender.ru', skipProviderUnsubscribe: true });
    expect(JSON.parse(mail.providerHeaders()['X-UNISENDER-GO'])).toEqual({ global_language: 'ru', skip_unsubscribe: 1 });
  });

  test('другой сервис — без заголовка', () => {
    Object.assign(config.crmMail, { host: 'email-smtp.eu-west-1.amazonaws.com' });
    expect(mail.providerHeaders()).toEqual({});
  });
});

describe('отписка', () => {
  test('подпись проверяется, подделка не проходит', () => {
    const t = mail.unsubToken(BUYER._id);
    expect(mail.verifyUnsub(t)).toBe(BUYER._id);
    expect(mail.verifyUnsub(`${BUYER._id}.AAAAAAAAAAAAAAAAAAAAAA`)).toBeNull();
    expect(mail.verifyUnsub('64a0000000000000000000c9.' + t.split('.')[1])).toBeNull();
    expect(mail.unsubUrl(BUYER._id)).toBe(`https://pay.chitatel.app/unsubscribe/${t}`);
  });

  test('ставит marketingOptOut один раз', async () => {
    const client = { marketingOptOut: null, save: jest.fn(async () => {}) };
    jest.spyOn(CrmClient, 'findById').mockResolvedValue(client);
    expect(await mail.unsubscribe(mail.unsubToken(BUYER._id))).toEqual({ ok: true });
    expect(client.marketingOptOut).toBeInstanceOf(Date);
    await mail.unsubscribe(mail.unsubToken(BUYER._id));
    expect(client.save).toHaveBeenCalledTimes(1);
  });

  test('HTML-версия экранирует текст и делает ссылки кликабельными', () => {
    const h = mail.textToHtml('Привет <b>\nhttps://t.me/+x');
    expect(h).toContain('&lt;b&gt;');
    expect(h).toContain('<a href="https://t.me/+x">');
  });
});

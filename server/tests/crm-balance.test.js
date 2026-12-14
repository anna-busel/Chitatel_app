/**
 * Баланс на странице оплаты — только после кода из письма (CRM-PLAN E5, L7),
 * 10.12.2026. Код: 6 цифр, 15 минут, 5 попыток, повтор не чаще раза в минуту;
 * ответ одинаковый, есть клиентка или нет; код одноразовый; токен баланса
 * (scope 'crm-pay-balance') не подходит ни приложению, ни CRM.
 *
 * Переписано 14.12.2026: прежняя версия файла пропала вместе с рабочей копией.
 * БД не нужна: CrmPayCode и CrmClient — хранилища в памяти ниже.
 */
jest.mock('../src/config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../src/crm/services/crm-mail.service', () => ({
  sendBalanceCode: jest.fn(async () => ({ status: 'sent' })),
}));

global.__BAL__ = { codes: new Map(), clients: [] };
const mockQuery = (v) => {
  const q = {};
  q.select = () => q;
  q.lean = () => Promise.resolve(v == null ? v : JSON.parse(JSON.stringify(v)));
  q.then = (res, rej) => q.lean().then(res, rej);
  return q;
};
jest.mock('../src/crm/models/CrmPayCode', () => ({
  findOne: jest.fn(({ email }) => mockQuery(global.__BAL__.codes.get(email) || null)),
  findOneAndUpdate: jest.fn(({ email }, { $set }) => {
    const doc = { email, attempts: 0, ...(global.__BAL__.codes.get(email) || {}), ...$set };
    global.__BAL__.codes.set(email, doc);
    return mockQuery(doc);
  }),
  updateOne: jest.fn(async ({ email, codeHash }, { $inc }) => {
    const d = global.__BAL__.codes.get(email);
    if (d && d.codeHash === codeHash) {d.attempts = (d.attempts || 0) + $inc.attempts;}
  }),
  deleteOne: jest.fn(async ({ email, codeHash }) => {
    const d = global.__BAL__.codes.get(email);
    if (d && d.codeHash === codeHash) {global.__BAL__.codes.delete(email);}
  }),
}));
jest.mock('../src/crm/models/CrmClient', () => ({
  findOne: jest.fn((filter) => {
    const email = filter.$or[1].primaryEmail;
    return mockQuery(global.__BAL__.clients.find((c) => !c.mergedInto
      && (c.primaryEmail === email || (c.emails || []).some((e) => e.email === email))) || null);
  }),
}));

const jwt = require('jsonwebtoken');
const svc = require('../src/crm/services/pay-balance.service');
const mail = require('../src/crm/services/crm-mail.service');
const { crmJwt } = require('../src/crm/services/token.service');

const NOW = new Date('2026-12-15T10:00:00Z');
const later = (ms) => new Date(NOW.getTime() + ms);
const OLGA = { _id: 'c1', primaryEmail: 'olga@mail.ru', emails: [{ email: 'olga@mail.ru' }], balance: 80.456, mergedInto: null };

beforeEach(() => {
  global.__BAL__.codes.clear();
  global.__BAL__.clients = [OLGA];
  jest.clearAllMocks();
});

describe('запрос кода', () => {
  test('клиентка есть — письмо с кодом, ответ с маской почты; код хранится только хешем', async () => {
    const r = await svc.requestCode('  Olga@Mail.RU ', NOW);
    expect(r).toMatchObject({ sent: true, to: 'o***@mail.ru', ttlMin: 15 });
    expect(r.devCode).toMatch(/^\d{6}$/);
    expect(mail.sendBalanceCode).toHaveBeenCalledWith({ to: 'olga@mail.ru', code: r.devCode, clientId: 'c1', ttlMin: 15 });
    const stored = global.__BAL__.codes.get('olga@mail.ru');
    expect(stored.codeHash).toBe(svc._hashCode('olga@mail.ru', r.devCode));
    expect(JSON.stringify(stored)).not.toContain(`"${r.devCode}"`);
    expect(new Date(stored.expiresAt).getTime()).toBe(later(svc.CODE_TTL_MS).getTime());
  });

  test('клиентки нет — тот же ответ, письмо не уходит', async () => {
    const r = await svc.requestCode('nobody@mail.ru', NOW);
    expect(r).toMatchObject({ sent: true, to: 'n***@mail.ru', ttlMin: 15 });
    expect(mail.sendBalanceCode).not.toHaveBeenCalled();
  });

  test('повтор раньше чем через минуту — 429, через минуту — новый код', async () => {
    const first = await svc.requestCode('olga@mail.ru', NOW);
    await expect(svc.requestCode('olga@mail.ru', later(30 * 1000))).rejects.toMatchObject({ statusCode: 429, code: 'TOO_SOON' });
    const second = await svc.requestCode('olga@mail.ru', later(61 * 1000));
    expect(global.__BAL__.codes.get('olga@mail.ru').codeHash).toBe(svc._hashCode('olga@mail.ru', second.devCode));
    expect(global.__BAL__.codes.get('olga@mail.ru').attempts).toBe(0);
    expect(typeof first.devCode).toBe('string');
  });

  test('почта не ушла — код всё равно выдан, ошибка только в журнал', async () => {
    mail.sendBalanceCode.mockRejectedValueOnce(new Error('smtp down'));
    await expect(svc.requestCode('olga@mail.ru', NOW)).resolves.toMatchObject({ sent: true });
  });

  test('маска почты', () => {
    expect(svc.maskEmail('olga@mail.ru')).toBe('o***@mail.ru');
    expect(svc.maskEmail('bad')).toBe('');
  });
});

describe('проверка кода', () => {
  test('верный код — токен баланса и остаток, код одноразовый', async () => {
    const { devCode } = await svc.requestCode('olga@mail.ru', NOW);
    const r = await svc.verifyCode('OLGA@mail.ru', ` ${devCode} `, later(60 * 1000));
    expect(r.balance).toBe(80.46);
    expect(svc.emailFromToken(r.balanceToken)).toBe('olga@mail.ru');
    await expect(svc.verifyCode('olga@mail.ru', devCode, later(61 * 1000))).rejects.toMatchObject({ code: 'CODE_INVALID' });
  });

  test('клиентки нет — код работает, баланс 0', async () => {
    const { devCode } = await svc.requestCode('new@mail.ru', NOW);
    expect((await svc.verifyCode('new@mail.ru', devCode, NOW)).balance).toBe(0);
  });

  test('неверный код — попытки считаются, на пятой — «слишком много попыток»', async () => {
    const { devCode } = await svc.requestCode('olga@mail.ru', NOW);
    const wrong = devCode === '000000' ? '111111' : '000000';
    for (let i = 0; i < 4; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await expect(svc.verifyCode('olga@mail.ru', wrong, NOW)).rejects.toMatchObject({ code: 'CODE_INVALID' });
    }
    await expect(svc.verifyCode('olga@mail.ru', wrong, NOW)).rejects.toMatchObject({ code: 'TOO_MANY_ATTEMPTS' });
    // После пяти неверных и верный уже не принимается.
    await expect(svc.verifyCode('olga@mail.ru', devCode, NOW)).rejects.toMatchObject({ code: 'TOO_MANY_ATTEMPTS' });
  });

  test('истёк срок — «запросите новый»; не 6 цифр — неверный', async () => {
    const { devCode } = await svc.requestCode('olga@mail.ru', NOW);
    await expect(svc.verifyCode('olga@mail.ru', devCode, later(svc.CODE_TTL_MS + 1000))).rejects.toMatchObject({ code: 'CODE_EXPIRED' });
    global.__BAL__.codes.clear();
    await svc.requestCode('olga@mail.ru', NOW);
    await expect(svc.verifyCode('olga@mail.ru', '12ab56', NOW)).rejects.toMatchObject({ code: 'CODE_INVALID' });
    await expect(svc.verifyCode('other@mail.ru', '123456', NOW)).rejects.toMatchObject({ code: 'CODE_INVALID' });
  });
});

describe('токен баланса', () => {
  test('чужой scope, чужая подпись, истёкший или пустой — null', () => {
    expect(svc.emailFromToken(jwt.sign({ scope: 'crm', email: 'olga@mail.ru' }, crmJwt.secret))).toBeNull();
    expect(svc.emailFromToken(jwt.sign({ scope: svc.SCOPE, email: 'olga@mail.ru' }, 'other-secret'))).toBeNull();
    expect(svc.emailFromToken(jwt.sign({ scope: svc.SCOPE, email: 'olga@mail.ru' }, crmJwt.secret, { expiresIn: -10 }))).toBeNull();
    expect(svc.emailFromToken('')).toBeNull();
    expect(svc.emailFromToken(jwt.sign({ scope: svc.SCOPE, email: 'Olga@Mail.ru' }, crmJwt.secret))).toBe('olga@mail.ru');
  });
});

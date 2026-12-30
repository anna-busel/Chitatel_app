import { useEffect, useMemo, useState } from 'react';
import Drawer from './Drawer';
import { useToast } from './Toast';
import { useAuth } from '../auth/AuthContext';
import { archiveProduct, createProduct, getProduct, patchProduct, restoreProduct } from '../api/crm';
import { errText } from './OrderDrawer';

/**
 * Карточка продукта (CRM-PLAN E1) — шторка DP прототипа
 * (component.js, dr.type === 'product'). Все поля CrmProduct.
 * id === 'new' — новый продукт. Без права «products» — только просмотр.
 */

const GRANTS = [
  ['month', 'Клуб: месяц оплаты'],
  ['months', 'Клуб: фиксированные месяцы (сезон)'],
  ['year', 'Клуб: 12 месяцев'],
  ['book', 'Разборы (один или несколько)'],
  ['pack', 'Пакет разборов или факультатив'],
  ['tier2', 'Тариф 2: зум этого месяца'],
  ['deposit', 'Пополнение баланса'],
  ['none', 'Ничего в приложении (канал, консультация)'],
];
const TERMS = [['forever', 'Навсегда'], ['date', 'До конкретной даты'], ['months', 'N месяцев с даты оплаты']];
const MON = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
const parseNum = (v) => parseFloat(String(v || '').replace(/\s/g, '').replace(',', '.'));

const EMPTY = {
  name: '', slug: '', cat: 'content', price: '', cur: 'BYN', priceRub: '', priceUsd: '', desc: '', letter: '', tgLink: '', ask: '',
  grant: { type: 'book', months: [], bookSlugs: [], packageSlug: '', deposit: '' },
  term: { mode: 'forever', date: '', n: '3' },
  accessOnFirstPayment: false, materialsForever: false, chatForever: false, tier2: false, sellSeparately: false,
  appleProductId: '', googleProductId: '',
};

const toForm = (c) => ({
  ...EMPTY,
  ...c,
  price: c.price === null || c.price === undefined ? '' : String(c.price).replace('.', ','),
  priceRub: c.altPrices && c.altPrices.RUB ? String(c.altPrices.RUB).replace('.', ',') : '',
  priceUsd: c.altPrices && c.altPrices.USD ? String(c.altPrices.USD).replace('.', ',') : '',
  tgLink: c.tgLink || '',
  grant: {
    type: c.grant.type,
    months: c.grant.months || [],
    bookSlugs: c.grant.bookSlugs || [],
    packageSlug: c.grant.packageSlug || '',
    deposit: c.grant.deposit === null || c.grant.deposit === undefined ? '' : String(c.grant.deposit),
  },
  term: {
    mode: c.term.mode || 'forever',
    date: c.term.date ? String(c.term.date).slice(0, 10) : '',
    n: c.term.n ? String(c.term.n) : '3',
  },
});

function toBody(f) {
  const price = String(f.price).trim() === '' ? null : parseNum(f.price);
  const g = f.grant;
  const grant = { type: g.type };
  if (g.type === 'months') grant.months = g.months;
  if (g.type === 'book') grant.bookSlugs = g.bookSlugs;
  if (g.type === 'pack') grant.packageSlug = g.packageSlug || null;
  if (g.type === 'deposit') grant.deposit = String(g.deposit).trim() === '' ? null : parseNum(g.deposit);
  const term = { mode: f.term.mode };
  if (f.term.mode === 'date') term.date = f.term.date || null;
  if (f.term.mode === 'months') term.n = parseInt(f.term.n, 10) || null;
  return {
    name: f.name.trim(), slug: f.slug.trim(), cat: f.cat, price, cur: f.cur,
    altPrices: {
      RUB: String(f.priceRub).trim() === '' ? null : parseNum(f.priceRub),
      USD: String(f.priceUsd).trim() === '' ? null : parseNum(f.priceUsd),
    },
    desc: f.desc, letter: f.letter, tgLink: f.tgLink.trim() || null, ask: f.ask.trim(),
    grant, term,
    accessOnFirstPayment: f.accessOnFirstPayment, materialsForever: f.materialsForever,
    chatForever: f.chatForever, tier2: f.tier2, sellSeparately: f.sellSeparately,
    appleProductId: f.appleProductId.trim() || null, googleProductId: f.googleProductId.trim() || null,
  };
}

/** Месяцы для сезона: 3 прошедших и 12 вперёд. */
function monthOptions(selected) {
  const now = new Date();
  const out = [];
  for (let i = -3; i <= 12; i += 1) {
    const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
    out.push(`${d.getFullYear()}-${d.getMonth() + 1}`);
  }
  selected.forEach((k) => { if (!out.includes(k)) out.push(k); });
  return out;
}
const monthText = (k) => {
  const [y, m] = k.split('-').map(Number);
  return `${MON[m - 1]} ${y}`;
};

function Check({ label, hint, checked, onChange, disabled }) {
  return (
    <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', cursor: disabled ? 'default' : 'pointer' }}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} style={{ marginTop: 3 }} />
      <span style={{ display: 'flex', flexDirection: 'column' }}><span>{label}</span>{hint && <span className="small muted">{hint}</span>}</span>
    </label>
  );
}

export default function ProductDrawer({ id, meta, onClose, onChanged }) {
  const toast = useToast();
  const { can } = useAuth();
  const canEdit = can('products');
  const [card, setCard] = useState(null);
  const [f, setF] = useState(null);
  const [bq, setBq] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const isNew = id === 'new';

  useEffect(() => {
    if (!id) return undefined;
    let alive = true;
    setError('');
    setBq('');
    setCard(null);
    if (isNew) {
      setF({ ...EMPTY });
      return undefined;
    }
    setF(null);
    getProduct(id)
      .then((c) => { if (alive) { setCard(c); setF(toForm(c)); } })
      .catch((err) => { if (alive) setError(errText(err)); });
    return () => { alive = false; };
  }, [id, isNew]);

  const books = (meta && meta.books) || [];
  const packages = (meta && meta.packages) || [];
  const bookTitle = useMemo(() => new Map(books.map((b) => [b.slug, b])), [books]);
  const foundBooks = useMemo(() => {
    const n = bq.trim().toLowerCase();
    if (!n || !f) return [];
    return books.filter((b) => !f.grant.bookSlugs.includes(b.slug)
      && (b.title.toLowerCase().includes(n) || b.author.toLowerCase().includes(n))).slice(0, 8);
  }, [bq, books, f]);

  if (!id) return null;

  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  const setG = (k) => (v) => setF((x) => ({ ...x, grant: { ...x.grant, [k]: v } }));
  const setT = (k) => (v) => setF((x) => ({ ...x, term: { ...x.term, [k]: v } }));
  const dis = !canEdit || busy;
  const gt = f ? f.grant.type : 'none';
  const isClub = ['month', 'months', 'year'].includes(gt);

  const save = async () => {
    if (!f.name.trim()) { setError('Укажите название'); return; }
    if (!f.slug.trim()) { setError('Укажите адрес страницы'); return; }
    if (String(f.price).trim() !== '' && !(parseNum(f.price) >= 0)) { setError('Цена: число или пусто («по договорённости»)'); return; }
    const badAlt = [['priceRub', 'в рублях'], ['priceUsd', 'в долларах']].find(([k]) => String(f[k]).trim() !== '' && !(parseNum(f[k]) > 0));
    if (badAlt) { setError(`Цена ${badAlt[1]}: число больше нуля или пусто`); return; }
    setBusy(true);
    setError('');
    try {
      const body = toBody(f);
      const c = isNew ? await createProduct(body) : await patchProduct(id, body);
      setCard(c);
      setF(toForm(c));
      toast(isNew ? `Продукт создан. Страница оплаты: pay.chitatel.app/${c.slug}` : 'Продукт сохранён.');
      onChanged(c, isNew);
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  const toggleArchive = async () => {
    setBusy(true);
    setError('');
    try {
      const c = card.archived ? await restoreProduct(id) : await archiveProduct(id);
      setCard(c);
      setF(toForm(c));
      toast(c.archived ? 'Продукт в архиве: на странице оплаты его больше не купить.' : 'Продукт снова в продаже.');
      onChanged(c, false);
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  const title = isNew ? 'Новый продукт' : (card ? card.name : 'Продукт');
  const subtitle = card ? `${card.grantText} · ${card.termText}${card.archived ? ' · в архиве' : ''}` : (isNew ? 'Заполните и сохраните' : '');

  return (
    <Drawer open={!!id} onClose={onClose} title={title} subtitle={subtitle}
      actions={!isNew && card && canEdit ? (
        <button className="btn-s" type="button" disabled={busy} onClick={toggleArchive}>{card.archived ? 'Вернуть из архива' : 'В архив'}</button>
      ) : null}>
      {!f && !error && <div className="muted">Загрузка…</div>}
      {error && <div className="auth-err" role="alert">{error}</div>}
      {f && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {card && card.warnings.length > 0 && (
            <section className="sec" style={{ background: '#FDF6E9', borderColor: '#F0DDB4' }}>
              <span className="sech">Что уточнить или завести</span>
              {card.warnings.map((w) => <span key={w} className="small">{w}</span>)}
            </section>
          )}
          {!canEdit && <span className="small muted">Только просмотр: менять продукты могут владелица, администраторы и маркетинг.</span>}

          <section className="sec">
            <div><label className="lbl" htmlFor="pd-name">Название</label>
              <input id="pd-name" className="inp" value={f.name} disabled={dis} onChange={(e) => set('name')(e.target.value)} /></div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 120px 96px', gap: 10 }}>
              <div><label className="lbl" htmlFor="pd-cat">Раздел</label>
                <select id="pd-cat" className="inp" value={f.cat} disabled={dis} onChange={(e) => set('cat')(e.target.value)}>
                  {((meta && meta.cats) || []).map((c) => <option key={c.v} value={c.v}>{c.label}</option>)}
                </select></div>
              <div><label className="lbl" htmlFor="pd-price">Цена</label>
                <input id="pd-price" className="inp" inputMode="decimal" placeholder="договорная" value={f.price} disabled={dis} onChange={(e) => set('price')(e.target.value)} /></div>
              <div><label className="lbl" htmlFor="pd-cur">Валюта</label>
                <select id="pd-cur" className="inp" value={f.cur} disabled={dis} onChange={(e) => set('cur')(e.target.value)}>
                  {((meta && meta.currencies) || ['BYN']).map((c) => <option key={c} value={c}>{c}</option>)}
                </select></div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div><label className="lbl" htmlFor="pd-rub">Цена в рублях РФ, ₽</label>
                <input id="pd-rub" className="inp" inputMode="decimal" placeholder="нет" value={f.priceRub} disabled={dis} onChange={(e) => set('priceRub')(e.target.value)} /></div>
              <div><label className="lbl" htmlFor="pd-usd">Цена в долларах, $</label>
                <input id="pd-usd" className="inp" inputMode="decimal" placeholder="нет" value={f.priceUsd} disabled={dis} onChange={(e) => set('priceUsd')(e.target.value)} /></div>
            </div>
            <span className="small muted">Пустая цена — «по договорённости»: сумму вводит менеджер в заказе, на странице оплаты — клиентка (пополнение баланса). Цены в рублях и долларах — для оплаты через lava.top (карты РФ, СБП, карты других стран), как на сайте: «100 BYN / 34 доллара / 2800 руб». Пусто — этой валюты на странице нет.</span>
          </section>

          <section className="sec">
            <span className="sech">Что открывает в приложении</span>
            <select className="inp" aria-label="Что открывает" value={gt} disabled={dis} onChange={(e) => setG('type')(e.target.value)}>
              {GRANTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>

            {gt === 'months' && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {monthOptions(f.grant.months).map((k) => {
                  const on = f.grant.months.includes(k);
                  return (
                    <button key={k} type="button" className={`chip${on ? ' on' : ''}`} disabled={dis}
                      onClick={() => setG('months')(on ? f.grant.months.filter((x) => x !== k) : f.grant.months.concat(k))}>{monthText(k)}</button>
                  );
                })}
              </div>
            )}

            {gt === 'book' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {f.grant.bookSlugs.map((s) => {
                    const b = bookTitle.get(s);
                    return (
                      <span key={s} className="tag">{b ? b.title : s}{b && !b.inStore ? ' · нет в App Store' : ''}
                        {!dis && <button type="button" className="tag-x" aria-label="Убрать разбор" onClick={() => setG('bookSlugs')(f.grant.bookSlugs.filter((x) => x !== s))}>×</button>}
                      </span>
                    );
                  })}
                  {!f.grant.bookSlugs.length && <span className="small muted">Разбор не выбран</span>}
                </div>
                {!dis && (
                  <div style={{ position: 'relative' }}>
                    <input className="inp" type="search" placeholder="Найти разбор в приложении" aria-label="Найти разбор" value={bq} onChange={(e) => setBq(e.target.value)} />
                    {foundBooks.length > 0 && (
                      <div className="card" style={{ marginTop: 4, display: 'flex', flexDirection: 'column' }}>
                        {foundBooks.map((b) => (
                          <button key={b.slug} type="button" className="rowbtn" style={{ padding: '8px 12px', textAlign: 'left' }}
                            onClick={() => { setG('bookSlugs')(f.grant.bookSlugs.concat(b.slug)); setBq(''); }}>
                            {b.title}<span className="small muted">{b.author ? ` · ${b.author}` : ''}{b.inStore ? '' : ' · нет в App Store'}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {gt === 'pack' && (
              <select className="inp" aria-label="Пакет" value={f.grant.packageSlug} disabled={dis} onChange={(e) => setG('packageSlug')(e.target.value)}>
                <option value="">Выберите пакет</option>
                {packages.map((p) => <option key={p.slug} value={p.slug}>{p.title}{p.inStore ? '' : ' (нет в App Store)'}</option>)}
              </select>
            )}

            {gt === 'deposit' && (
              <div><label className="lbl" htmlFor="pd-dep">Зачислить на баланс, BYN</label>
                <input id="pd-dep" className="inp" inputMode="decimal" placeholder="пусто — сколько оплатила" value={f.grant.deposit} disabled={dis} onChange={(e) => setG('deposit')(e.target.value)} />
                <span className="small muted">Клубная карта: цена 200, на баланс 280. Пополнение баланса — оставьте пустым.</span></div>
            )}

            {['book', 'pack', 'none'].includes(gt) && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 160px', gap: 10 }}>
                <div><label className="lbl" htmlFor="pd-term">Срок доступа</label>
                  <select id="pd-term" className="inp" value={f.term.mode} disabled={dis} onChange={(e) => setT('mode')(e.target.value)}>
                    {TERMS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select></div>
                {f.term.mode === 'date' && <div><label className="lbl" htmlFor="pd-td">До</label>
                  <input id="pd-td" className="inp" type="date" value={f.term.date} disabled={dis} onChange={(e) => setT('date')(e.target.value)} /></div>}
                {f.term.mode === 'months' && <div><label className="lbl" htmlFor="pd-tn">Месяцев</label>
                  <input id="pd-tn" className="inp" inputMode="numeric" value={f.term.n} disabled={dis} onChange={(e) => setT('n')(e.target.value)} /></div>}
              </div>
            )}

            {isClub && (
              <>
                <Check label="Разборы оплаченных месяцев остаются навсегда" hint="Тариф 3 и годовые" checked={f.materialsForever} disabled={dis} onChange={set('materialsForever')} />
                <Check label="Чат месяцев остаётся навсегда" checked={f.chatForever} disabled={dis} onChange={set('chatForever')} />
              </>
            )}
            {gt !== 'tier2' && gt !== 'deposit' && (
              <Check label="Тариф 2: с зум-встречами" hint="Попадает в сегмент «Тариф 2 в этом месяце», ссылку на зум присылает менеджер" checked={f.tier2} disabled={dis} onChange={set('tier2')} />
            )}
            <Check label="Рассрочка: доступ после первого платежа" checked={f.accessOnFirstPayment} disabled={dis} onChange={set('accessOnFirstPayment')} />
          </section>

          <section className="sec">
            <div><label className="lbl" htmlFor="pd-tg">Ссылка на Telegram-канал</label>
              <input id="pd-tg" className="inp" placeholder="t.me/+…" value={f.tgLink} disabled={dis} onChange={(e) => set('tgLink')(e.target.value)} />
              <span className="small muted">Уходит в письме после оплаты. У пакета и факультатива — ссылки каналов его разборов, отдельно не нужна.</span></div>
            <div><label className="lbl" htmlFor="pd-desc">Что входит (каждый пункт с новой строки)</label>
              <textarea id="pd-desc" className="inp" rows={4} value={f.desc} disabled={dis} onChange={(e) => set('desc')(e.target.value)} /></div>
            <div><label className="lbl" htmlFor="pd-letter">Своё письмо после оплаты</label>
              <textarea id="pd-letter" className="inp" rows={4} placeholder="Пусто — стандартное письмо: что открыто, ссылка на канал, вход в приложение под этой почтой" value={f.letter} disabled={dis} onChange={(e) => set('letter')(e.target.value)} /></div>
          </section>

          <section className="sec">
            <div><label className="lbl" htmlFor="pd-slug">Адрес страницы оплаты</label>
              <input id="pd-slug" className="inp" placeholder="razbor-igrok" value={f.slug} disabled={dis} onChange={(e) => set('slug')(e.target.value.toLowerCase())} />
              <span className="small muted">pay.chitatel.app/{f.slug || '…'}</span></div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div><label className="lbl" htmlFor="pd-asc">ID в App Store</label>
                <input id="pd-asc" className="inp" placeholder="book.igrok" value={f.appleProductId} disabled={dis} onChange={(e) => set('appleProductId')(e.target.value)} /></div>
              <div><label className="lbl" htmlFor="pd-gp">ID в Google Play</label>
                <input id="pd-gp" className="inp" placeholder="как в App Store" value={f.googleProductId} disabled={dis} onChange={(e) => set('googleProductId')(e.target.value)} /></div>
            </div>
            <span className="small muted">Нужны, чтобы покупки из приложения попадали в CRM этим продуктом. Разбор или пакет, который откроется в приложении, должен продаваться и в App Store.</span>
            <div><label className="lbl" htmlFor="pd-ask">Что уточнить (заметка для команды)</label>
              <input id="pd-ask" className="inp" value={f.ask} disabled={dis} onChange={(e) => set('ask')(e.target.value)} /></div>
          </section>

          {canEdit && (
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn-p" type="button" disabled={busy} onClick={save}>{isNew ? 'Создать продукт' : 'Сохранить'}</button>
              <button className="btn" type="button" disabled={busy} onClick={onClose}>Закрыть</button>
            </div>
          )}
        </div>
      )}
    </Drawer>
  );
}

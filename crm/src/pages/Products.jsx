import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import DataTable from '../components/DataTable';
import ProductDrawer from '../components/ProductDrawer';
import { useToast } from '../components/Toast';
import { useAuth } from '../auth/AuthContext';
import { listProducts, productsMeta, sellClubMonth } from '../api/crm';
import { errText } from '../components/OrderDrawer';
import { money, pill } from '../utils';
import Promos from './Promos';
import PayPages from './PayPages';

/**
 * «Продукты и оплата» (CRM-PLAN E1–E3) — экран PR прототипа (markup.html):
 * вкладки «Продукты», «Промокоды и акции», «Страницы оплаты».
 * /products?open=<id> открывает карточку продукта.
 */

const CHIPS = [
  ['all', 'Все'], ['club', 'Клуб'], ['content', 'Разборы и пакеты'], ['card', 'Баланс'],
  ['other', 'Вне клуба'], ['ask', 'Нужно уточнить'], ['off', 'Архив'],
];
const TABS = [['products', 'Продукты'], ['promos', 'Промокоды и акции'], ['pages', 'Страницы оплаты']];

const COLUMNS = [
  {
    key: 'name', label: 'Позиция', width: 'minmax(220px,2fr)', min: 220, sortable: true,
    render: (p) => (
      <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        <span className="cell" style={{ fontWeight: 600 }}>{p.name}</span>
        {p.ask && <span className="cell small" style={{ color: '#7A4A0B' }}>? {p.ask}</span>}
      </span>
    ),
  },
  {
    key: 'price', label: 'Цена', width: '104px', min: 104, sortable: true,
    render: (p) => <span style={{ whiteSpace: 'nowrap', fontWeight: 600 }}>{p.price === null ? 'договорная' : money(p.price, p.cur)}</span>,
  },
  { key: 'term', label: 'Срок', width: '110px', min: 110, render: (p) => <span className="muted">{p.term}</span> },
  {
    key: 'grant', label: 'Открывает в приложении', width: 'minmax(180px,1.4fr)', min: 180,
    render: (p) => <span className="cell">{p.grant}{p.hasTg ? <span className="small muted"> · канал</span> : null}</span>,
  },
  { key: 'stores', label: 'Сторы', width: 'minmax(120px,1fr)', min: 120, hideable: true, render: (p) => <span className="cell small muted">{p.stores}</span> },
  {
    key: 'active', label: 'Статус', width: '104px', min: 104,
    sortValue: (p) => (p.active ? 1 : 0),
    render: (p) => <span style={pill(p.active ? 'ok' : 'mute')}>{p.active ? 'В продаже' : 'Архив'}</span>,
  },
  { key: 'sold', label: 'Продаж', width: '72px', min: 72, sortable: true, defaultDir: 'desc', render: (p) => <span className="muted">{p.sold}</span> },
];

function ClubMonths({ meta, canEdit, onSold, onOpen }) {
  const toast = useToast();
  const [busy, setBusy] = useState('');
  const months = (meta && meta.clubMonths) || [];
  if (!months.length) return null;
  const sell = async (m) => {
    setBusy(m.id);
    try {
      const c = await sellClubMonth(m.id);
      toast(`Разбор «${m.book}» продаётся отдельно: pay.chitatel.app/${c.slug}`);
      onSold(c);
    } catch (err) {
      toast(errText(err));
    } finally {
      setBusy('');
    }
  };
  return (
    <section className="card" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div>
        <h2 style={{ fontSize: 16, fontWeight: 700 }}>Разборы месяцев клуба</h2>
        <p className="small muted">Разбор прошедшего месяца можно продавать отдельно одной кнопкой. Цена по умолчанию 140 BYN, потом её можно поменять в карточке.</p>
      </div>
      {months.map((m) => (
        <div key={m.id} style={{ display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <span><span className="muted">{m.month}</span> · <span style={{ fontWeight: 600 }}>{m.book}</span></span>
          <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            {m.selling && (
              <>
                <span style={pill(m.selling.active ? 'ok' : 'mute')}>Продаётся{m.selling.price !== null ? ` · ${money(m.selling.price, m.selling.cur)}` : ''}</span>
                <button className="btn-s" type="button" onClick={() => onOpen(m.selling.id)}>Открыть</button>
              </>
            )}
            {m.canSell && canEdit && <button className="btn-s" type="button" disabled={busy === m.id} onClick={() => sell(m)}>Продавать отдельно</button>}
            {m.current && <span className="small muted">Идёт сейчас: можно будет после окончания месяца</span>}
          </span>
        </div>
      ))}
    </section>
  );
}

export default function Products() {
  const { can } = useAuth();
  const canEdit = can('products');
  const [searchParams, setSearchParams] = useSearchParams();
  const openId = searchParams.get('open');
  const tab = searchParams.get('tab') || 'products';
  const [chip, setChip] = useState('all');
  const [qInput, setQInput] = useState('');
  const [q, setQ] = useState('');
  const [data, setData] = useState(null);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const reqId = useRef(0);

  useEffect(() => { document.title = 'Продукты и оплата · CRM Читатель'; }, []);
  useEffect(() => {
    const t = setTimeout(() => setQ(qInput.trim()), 300);
    return () => clearTimeout(t);
  }, [qInput]);

  const loadMeta = useCallback(() => productsMeta().then(setMeta).catch((err) => setError(errText(err))), []);
  useEffect(() => { loadMeta(); }, [loadMeta]);

  const load = useCallback(async () => {
    const id = ++reqId.current;
    setLoading(true);
    try {
      const d = await listProducts({ chip, q });
      if (id !== reqId.current) return;
      setData(d);
      setError('');
    } catch (err) {
      if (id === reqId.current) setError(errText(err));
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }, [chip, q]);
  useEffect(() => { if (tab === 'products') load(); }, [load, tab]);

  const setParam = useCallback((k, v) => {
    setSearchParams((prev) => {
      const sp = new URLSearchParams(prev);
      if (v) sp.set(k, v); else sp.delete(k);
      return sp;
    }, { replace: k !== 'open' });
  }, [setSearchParams]);
  const open = useCallback((id) => setParam('open', id), [setParam]);
  const close = useCallback(() => setParam('open', null), [setParam]);
  const onChanged = useCallback((c, created) => {
    load();
    if (created) setParam('open', c.id);
  }, [load, setParam]);
  const onSold = useCallback((c) => { load(); loadMeta(); open(c.id); }, [load, loadMeta, open]);

  const counts = (data && data.counts) || {};

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="pagehead-row">
        <div className="pagehead">
          <h1 className="h1">Продукты и оплата</h1>
          <p className="muted">Каждая позиция знает, что она открывает в приложении. Отсюда же промокоды и страницы оплаты для Тильды.</p>
        </div>
        <div className="row-actions">
          {canEdit && tab === 'products' && <button className="btn-p" type="button" onClick={() => open('new')}>+ Новый продукт</button>}
        </div>
      </div>

      <div role="tablist" className="dtabs" aria-label="Разделы">
        {TABS.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={`dtab${tab === k ? ' on' : ''}`}
            onClick={() => setParam('tab', k === 'products' ? null : k)}>{label}</button>
        ))}
      </div>

      {tab === 'products' && (
        <>
          <ClubMonths meta={meta} canEdit={canEdit} onSold={onSold} onOpen={open} />
          <div className="chips" role="tablist" aria-label="Раздел продуктов">
            {CHIPS.map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={chip === k} className={`chip${chip === k ? ' on' : ''}`} onClick={() => setChip(k)}>
                {label}{counts[k] !== undefined ? ` · ${counts[k]}` : ''}
              </button>
            ))}
          </div>
          <div className="filters">
            <div style={{ flex: '1 1 260px', maxWidth: 380 }}>
              <input className="inp" type="search" aria-label="Поиск продукта" placeholder="Название или адрес страницы"
                value={qInput} onChange={(e) => setQInput(e.target.value)} />
            </div>
          </div>
          {error && <div className="auth-err" role="alert">{error} <button className="lnk" type="button" onClick={load}>Повторить</button></div>}
          <DataTable
            columns={COLUMNS}
            rows={data ? data.items : []}
            rowKey="id"
            pageSize={20}
            storageKey="products"
            loading={loading}
            onRowClick={(p) => open(p.id)}
            empty="В этом разделе продуктов нет."
          />
        </>
      )}

      {tab === 'promos' && <Promos />}
      {tab === 'pages' && <PayPages />}

      <ProductDrawer id={tab === 'products' ? openId : null} meta={meta} onClose={close} onChanged={onChanged} />
    </div>
  );
}

import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useToast } from '../components/Toast';
import { getSettings, patchSettings } from '../api/crm';
import { errText } from '../components/OrderDrawer';
import { fmtD } from '../utils';

/**
 * «Настройки» (CRM-PLAN E7, E8) — вкладки SE.isPay и SE.isRates прототипа:
 * «Переводы на карту» (подтверждение Анны, карты с реквизитами) и «Курсы валют».
 * Команда, интеграции и журнал — блок M. Экран — только с правом «settings».
 */
const TABS = [['pay', 'Переводы на карту'], ['rates', 'Курсы валют']];
const CURS = ['BYN', 'USD', 'RUB', 'EUR', 'GEL'];
const RATE_CURS = ['USD', 'RUB', 'EUR', 'GEL'];
const EMPTY_CARD = { name: '', cur: 'BYN', details: '', active: false };

const rateText = (v) => (v === null || v === undefined ? '' : String(v).replace('.', ','));

function TransferTab({ data, onSaved }) {
  const toast = useToast();
  const [cards, setCards] = useState(data.transferCards);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setCards(data.transferCards); }, [data]);

  const save = async (body, okText) => {
    setBusy(true);
    try {
      const d = await patchSettings(body);
      onSaved(d);
      toast(okText);
    } catch (err) {
      toast(errText(err));
    } finally {
      setBusy(false);
    }
  };

  const toggleConfirm = () => save(
    { requireTransferConfirm: !data.requireTransferConfirm },
    !data.requireTransferConfirm
      ? 'Переводы на карту теперь подтверждает Анна в CRM.'
      : 'Переводы проводит менеджер, с пометкой, куда пришли деньги.'
  );

  const setCard = (i, k, v) => setCards((list) => list.map((c, j) => (j === i ? { ...c, [k]: v } : c)));
  const removeCard = (i) => setCards((list) => list.filter((_, j) => j !== i));
  const addCard = () => setCards((list) => [...list, { ...EMPTY_CARD }]);
  const saveCards = () => {
    if (cards.some((c) => !c.name.trim())) { toast('У каждой карты должно быть название'); return; }
    save({ transferCards: cards.map(({ name, cur, details, active }) => ({ name: name.trim(), cur, details, active })) }, 'Карты сохранены.');
  };
  const dirty = JSON.stringify(cards) !== JSON.stringify(data.transferCards);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <section className="card" style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', cursor: 'pointer' }}>
          <input type="checkbox" checked={data.requireTransferConfirm} disabled={busy} onChange={toggleConfirm}
            style={{ width: 16, height: 16, accentColor: '#2453A6', marginTop: 3 }} />
          <span>
            <b>Анна подтверждает переводы в CRM</b><br />
            <span className="small muted">Выключено: как сейчас — Анна подтверждает в чате, менеджер проводит оплату и отмечает, на какую карту пришли деньги. Включено: доступ открывается только после подтверждения Анны в CRM.</span>
          </span>
        </label>
      </section>

      <section className="card" style={{ overflow: 'hidden' }}>
        <div className="cardh">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <h2 style={{ fontSize: 15, fontWeight: 600 }}>Карты для переводов</h2>
            <p className="small muted">Реквизиты включённых карт клиентка видит на странице оплаты (способ «Перевод на карту») и получает письмом. Показывается карта в валюте заказа; если такой нет — все включённые. По названию менеджер отмечает, куда пришёл перевод.</p>
          </div>
          <button className="btn" type="button" onClick={addCard} disabled={busy}>+ Карта</button>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {!cards.length && <p className="small muted" style={{ padding: '14px 18px' }}>Карт пока нет.</p>}
          {cards.map((c, i) => (
            <div key={c.id || `new-${i}`} className="trow" style={{ padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(200px,1fr) 110px', gap: 10 }}>
                <div>
                  <label className="lbl" htmlFor={`cn${i}`}>Название</label>
                  <input id={`cn${i}`} className="inp" value={c.name} maxLength={120} onChange={(e) => setCard(i, 'name', e.target.value)} />
                </div>
                <div>
                  <label className="lbl" htmlFor={`cc${i}`}>Валюта</label>
                  <select id={`cc${i}`} className="inp" value={c.cur} onChange={(e) => setCard(i, 'cur', e.target.value)}>
                    {CURS.map((x) => <option key={x} value={x}>{x}</option>)}
                  </select>
                </div>
              </div>
              <div>
                <label className="lbl" htmlFor={`cd${i}`}>Реквизиты (так их увидит клиентка)</label>
                <textarea id={`cd${i}`} className="inp" rows={4} value={c.details} maxLength={2000}
                  onChange={(e) => setCard(i, 'details', e.target.value)} style={{ fontFamily: 'ui-monospace,Menlo,Consolas,monospace', resize: 'vertical' }} />
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer' }}>
                  <input type="checkbox" checked={c.active} onChange={(e) => setCard(i, 'active', e.target.checked)} />
                  <span>Показывать на странице оплаты</span>
                </label>
                <button className="btn-d" type="button" onClick={() => removeCard(i)}>Удалить</button>
              </div>
            </div>
          ))}
        </div>
        <div className="cardh" style={{ borderTop: '1px solid var(--border-soft)', borderBottom: 0, justifyContent: 'flex-end' }}>
          {dirty && <button className="btn" type="button" onClick={() => setCards(data.transferCards)} disabled={busy}>Отменить</button>}
          <button className="btn-p" type="button" onClick={saveCards} disabled={busy || !dirty}>Сохранить карты</button>
        </div>
      </section>
    </div>
  );
}

function RatesTab({ data, onSaved }) {
  const toast = useToast();
  const init = () => RATE_CURS.reduce((a, k) => ({ ...a, [k]: rateText(data.rates[k]) }), {});
  const [rates, setRates] = useState(init);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setRates(init()); }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    const body = {};
    for (const k of RATE_CURS) {
      const s = String(rates[k] || '').trim().replace(',', '.');
      if (s === '') { body[k] = null; continue; }
      const n = Number(s);
      if (!(n > 0)) { toast(`Курс ${k} — положительное число`); return; }
      body[k] = n;
    }
    setBusy(true);
    try {
      const d = await patchSettings({ rates: body });
      onSaved(d);
      toast('Курсы сохранены. Выручка пересчитывается по ним.');
    } catch (err) {
      toast(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 560 }}>
      <p className="small muted">Курсы для пересчёта выручки в BYN в CRM. Задаёте вы — например, раз в месяц по курсу банка. Пока курс не задан, оплаты в этой валюте в суммы в BYN не входят.</p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 10 }}>
        {RATE_CURS.map((k) => (
          <div key={k}>
            <label className="lbl" htmlFor={`r${k}`}>1 {k}, BYN</label>
            <input id={`r${k}`} className="inp" inputMode="decimal" value={rates[k]} placeholder="не задан"
              onChange={(e) => setRates((r) => ({ ...r, [k]: e.target.value }))} />
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <button className="btn-p" type="button" onClick={save} disabled={busy}>Сохранить курсы</button>
        {data.ratesUpdatedAt && <span className="small muted">Изменены {fmtD(data.ratesUpdatedAt, true)}</span>}
      </div>
    </section>
  );
}

export default function Settings() {
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = TABS.some(([k]) => k === searchParams.get('tab')) ? searchParams.get('tab') : 'pay';
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => { document.title = 'Настройки · CRM Читатель'; }, []);
  const load = useCallback(() => getSettings().then((d) => { setData(d); setError(''); }).catch((err) => setError(errText(err))), []);
  useEffect(() => { load(); }, [load]);

  const pick = (k) => setSearchParams(k === 'pay' ? {} : { tab: k }, { replace: true });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="pagehead">
        <h1 className="h1">Настройки</h1>
      </div>
      <div role="tablist" className="dtabs" aria-label="Разделы настроек">
        {TABS.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={`dtab${tab === k ? ' on' : ''}`}
            onClick={() => pick(k)}>{label}</button>
        ))}
      </div>
      {error && <section className="card" style={{ padding: 16 }}><span>{error}</span> <button className="btn-s" type="button" onClick={load}>Повторить</button></section>}
      {!data && !error && <p className="muted">Загрузка…</p>}
      {data && tab === 'pay' && <TransferTab data={data} onSaved={setData} />}
      {data && tab === 'rates' && <RatesTab data={data} onSaved={setData} />}
    </div>
  );
}

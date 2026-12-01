import { useCallback, useEffect, useState } from 'react';
import DataTable from '../components/DataTable';
import { useToast } from '../components/Toast';
import { useAuth } from '../auth/AuthContext';
import { createPromo, deletePromo, listPromos, patchPromo } from '../api/crm';
import { errText } from '../components/OrderDrawer';
import { fmtD, pill } from '../utils';

/**
 * Вкладка «Промокоды и акции» (CRM-PLAN E2) — PR.isPromos прототипа.
 * Создают владелица, администраторы и маркетинг; менеджер видит список.
 */
const parseNum = (v) => parseFloat(String(v || '').replace(/\s/g, '').replace(',', '.'));
const TONE = { on: 'ok', off: 'mute', expired: 'warn', exhausted: 'wait' };
const EMPTY = { code: '', type: '%', value: '', scope: 'all', limit: '', until: '' };

export default function Promos() {
  const toast = useToast();
  const { can } = useAuth();
  const canPromo = can('promo');
  const [items, setItems] = useState(null);
  const [np, setNp] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(() => listPromos().then((d) => { setItems(d.items); setError(''); }).catch((err) => setError(errText(err))), []);
  useEffect(() => { load(); }, [load]);

  const set = (k) => (e) => setNp((x) => ({ ...x, [k]: e.target.value }));

  const create = async () => {
    const value = parseNum(np.value);
    if (!np.code.trim()) { toast('Введите код'); return; }
    if (!(value > 0)) { toast('Укажите размер скидки'); return; }
    const limit = String(np.limit).trim() === '' ? null : parseInt(np.limit, 10);
    setBusy(true);
    try {
      const r = await createPromo({ code: np.code.trim(), type: np.type, value, scope: np.scope, limit, until: np.until || null });
      toast(`Промокод ${r.code} создан.`);
      setNp(EMPTY);
      load();
    } catch (err) {
      toast(errText(err));
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (p) => {
    try {
      const r = await patchPromo(p.id, { active: !p.active });
      toast(r.active ? `${r.code} включён.` : `${r.code} выключен.`);
      load();
    } catch (err) {
      toast(errText(err));
    }
  };
  const remove = async (p) => {
    try {
      await deletePromo(p.id);
      toast(`${p.code} удалён.`);
      load();
    } catch (err) {
      toast(errText(err));
    }
  };

  const columns = [
    { key: 'code', label: 'Код', width: 'minmax(120px,1fr)', min: 120, sortable: true, render: (p) => <span style={{ fontWeight: 700, letterSpacing: '.02em' }}>{p.code}</span> },
    { key: 'disc', label: 'Скидка', width: '96px', min: 96, render: (p) => <span style={{ fontWeight: 600 }}>{p.disc}</span> },
    { key: 'scopeLabel', label: 'На что', width: 'minmax(130px,1fr)', min: 130 },
    { key: 'used', label: 'Использован', width: '110px', min: 110, sortable: true, render: (p) => p.usedText },
    { key: 'until', label: 'До', width: '100px', min: 100, sortable: true, render: (p) => <span className="muted">{p.until ? fmtD(p.until) : 'без срока'}</span> },
    { key: 'state', label: 'Статус', width: '130px', min: 130, render: (p) => <span style={pill(TONE[p.state])}>{p.stateLabel}</span> },
    {
      key: 'act', label: '', width: '170px', min: 170,
      render: (p) => (canPromo ? (
        <span style={{ display: 'flex', gap: 6 }} onClick={(e) => e.stopPropagation()} role="presentation">
          <button className="btn-s" type="button" onClick={() => toggle(p)}>{p.active ? 'Выключить' : 'Включить'}</button>
          {p.used === 0 && <button className="btn-s" type="button" onClick={() => remove(p)}>Удалить</button>}
        </span>
      ) : null),
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {canPromo && (
        <section className="card" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
          <h2 style={{ fontSize: 16, fontWeight: 700 }}>Новый промокод</h2>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(130px,1fr))', gap: 10, alignItems: 'end' }}>
            <div><label className="lbl" htmlFor="pc">Код</label><input id="pc" className="inp" placeholder="WINTER15" value={np.code} onChange={set('code')} /></div>
            <div><label className="lbl" htmlFor="pt">Тип скидки</label>
              <select id="pt" className="inp" value={np.type} onChange={set('type')}><option value="%">Процент</option><option value="fixed">Сумма, BYN</option></select></div>
            <div><label className="lbl" htmlFor="pv">Размер</label><input id="pv" className="inp" inputMode="decimal" placeholder="15" value={np.value} onChange={set('value')} /></div>
            <div><label className="lbl" htmlFor="ps">На что</label>
              <select id="ps" className="inp" value={np.scope} onChange={set('scope')}><option value="all">Все продукты</option><option value="club">Клуб</option><option value="content">Разборы и пакеты</option></select></div>
            <div><label className="lbl" htmlFor="pl">Лимит</label><input id="pl" className="inp" inputMode="numeric" placeholder="без лимита" value={np.limit} onChange={set('limit')} /></div>
            <div><label className="lbl" htmlFor="pu">Действует до</label><input id="pu" className="inp" type="date" value={np.until} onChange={set('until')} /></div>
            <div><button className="btn-p" type="button" disabled={busy} onClick={create} style={{ width: '100%' }}>Создать</button></div>
          </div>
        </section>
      )}
      {error && <div className="auth-err" role="alert">{error}</div>}
      <DataTable columns={columns} rows={items || []} rowKey="id" pageSize={20} loading={items === null} empty="Промокодов пока нет." />
    </div>
  );
}

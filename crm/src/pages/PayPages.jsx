import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useToast } from '../components/Toast';
import { listProducts } from '../api/crm';
import { errText } from '../components/OrderDrawer';
import { money } from '../utils';

/**
 * Вкладка «Страницы оплаты» (CRM-PLAN E3) — PR.isPages прототипа.
 * Страница = продукт: название, «что входит», цена и адрес правятся в карточке
 * продукта. Здесь — список адресов для кнопок «Купить» на Тильде и превью.
 */
const PAY = 'https://pay.chitatel.app/';

export default function PayPages() {
  const toast = useToast();
  const [, setSearchParams] = useSearchParams();
  const [items, setItems] = useState(null);
  const [sel, setSel] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    listProducts({ chip: 'all' })
      .then((d) => {
        const list = d.items.filter((p) => p.active && (p.price !== null || p.grantType === 'deposit'));
        setItems(list);
        if (list[0]) setSel(list[0].slug);
      })
      .catch((err) => setError(errText(err)));
  }, []);

  const copy = async (slug) => {
    try {
      await navigator.clipboard.writeText(PAY + slug);
      toast('Ссылка скопирована.');
    } catch (_e) {
      window.prompt('Ссылка на страницу оплаты', PAY + slug);
    }
  };
  const edit = (id) => setSearchParams((prev) => {
    const sp = new URLSearchParams(prev);
    sp.delete('tab');
    sp.set('open', id);
    return sp;
  });

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1.3fr) minmax(300px,1fr)', gap: 16, alignItems: 'start' }}>
      <section className="card" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div>
          <h2 style={{ fontSize: 16, fontWeight: 700 }}>Страницы оплаты</h2>
          <p className="small muted">Ссылку ставят на кнопку «Купить» в Тильде вместо формы ГетКурса. Название, «что входит», цену и адрес меняют в карточке продукта. Продукты с ценой по договорённости здесь не показываются: для них менеджер копирует ссылку из заказа.</p>
        </div>
        {error && <div className="auth-err" role="alert">{error}</div>}
        {items === null && !error && <span className="muted">Загрузка…</span>}
        {items && !items.length && <span className="muted">Продуктов в продаже пока нет.</span>}
        {(items || []).map((p) => (
          <div key={p.id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '6px 8px', borderRadius: 8, background: sel === p.slug ? '#F2F6FD' : 'transparent' }}>
            <button type="button" className="rowbtn" style={{ flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', textAlign: 'left' }} onClick={() => setSel(p.slug)}>
              <span className="cell" style={{ fontWeight: 600 }}>{p.name}</span>
              <span className="cell small muted">pay.chitatel.app/{p.slug} · {p.price === null ? 'любая сумма' : money(p.price, p.cur)}</span>
            </button>
            <button className="btn-s" type="button" onClick={() => copy(p.slug)}>Копировать</button>
            <button className="btn-s" type="button" onClick={() => edit(p.id)}>Изменить</button>
          </div>
        ))}
      </section>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, position: 'sticky', top: 12 }}>
        <span className="small muted">Так её видит клиентка (телефон)</span>
        {sel ? (
          <iframe title="Превью страницы оплаты" src={PAY + sel} style={{ width: '100%', maxWidth: 400, height: 720, border: '1px solid var(--border)', borderRadius: 16, background: '#F7F5F2' }} />
        ) : <span className="muted">Выберите страницу</span>}
        {sel && <a className="lnk small" href={PAY + sel} target="_blank" rel="noopener noreferrer">Открыть в новой вкладке</a>}
      </div>
    </div>
  );
}

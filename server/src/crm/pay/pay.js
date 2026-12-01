/* Страница оплаты pay.chitatel.app (CRM-PLAN E3). Без сборки и зависимостей.
 * /<slug> — продукт; /o/<num>?k=<ключ> — счёт менеджера. Тексты — через textContent. */
(function () {
  'use strict';
  const $ = function (id) { return document.getElementById(id); };
  const show = function (el, on) { el.classList.toggle('hidden', !on); };
  const path = location.pathname.replace(/\/+$/, '');
  const inv = /^\/o\/(\d+)$/.exec(path);
  const slug = inv ? null : path.replace(/^\//, '');
  const key = new URLSearchParams(location.search).get('k') || '';
  const state = { data: null, method: null, promo: null, quote: null, busy: false };

  function money(n, cur) {
    const v = Math.round((Number(n) || 0) * 100) / 100;
    return v.toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' ' + (cur || 'BYN');
  }
  function num(v) { const n = parseFloat(String(v || '').replace(/\s/g, '').replace(',', '.')); return isNaN(n) ? null : n; }

  function api(url, body) {
    const opts = body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {};
    return fetch(url, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok || !j.success) {
          const e = j && j.error ? j.error : {};
          const d = e.details ? Object.values(e.details).filter(Boolean)[0] : null;
          throw new Error(d || e.message || 'Не получилось, попробуйте ещё раз');
        }
        return j.data;
      });
    });
  }

  function fatal(text) {
    show($('loading'), false);
    show($('form'), false);
    $('fatal').textContent = text;
    show($('fatal'), true);
  }
  function err(text) { $('err').textContent = text || ''; show($('err'), Boolean(text)); }

  function legal(l) {
    $('offer').href = l.offerUrl;
    $('privacy').href = l.privacyUrl;
    $('managerBtn').href = l.managerUrl;
    $('seller').textContent = l.seller;
    $('contacts').textContent = 'Тел.: ' + l.phone + ' · ' + l.email;
  }

  function renderSum() {
    const d = state.data;
    const price = inv ? d.left : (d.topup ? num($('amount').value) : d.price);
    const cur = d.cur || 'BYN';
    const q = state.quote;
    $('price').textContent = price === null || price === undefined ? '—' : money(price, cur);
    const hasDisc = Boolean(q && q.discount > 0);
    document.querySelectorAll('.discRow').forEach(function (el) { show(el, hasDisc); });
    if (hasDisc) { $('disc').textContent = '−' + money(q.discount, cur); }
    const total = hasDisc ? q.total : price;
    $('total').textContent = total === null || total === undefined ? '—' : money(total, cur);
    $('pay').textContent = total ? 'Оплатить ' + money(total, cur) : 'Оплатить';
  }

  function renderMethods(methods) {
    const box = $('methods');
    box.textContent = '';
    show($('methodsBox'), methods.length > 0);
    show($('noMethods'), methods.length === 0);
    $('pay').disabled = methods.length === 0;
    state.method = methods.length ? methods[0].id : null;
    methods.forEach(function (m) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'method';
      b.setAttribute('aria-pressed', String(m.id === state.method));
      const t = document.createElement('span'); t.textContent = m.label; t.style.fontWeight = '600';
      const v = document.createElement('span'); v.className = 'small muted'; v.textContent = m.via;
      b.appendChild(t); b.appendChild(v);
      b.addEventListener('click', function () {
        state.method = m.id;
        box.querySelectorAll('.method').forEach(function (x) { x.setAttribute('aria-pressed', 'false'); });
        b.setAttribute('aria-pressed', 'true');
      });
      box.appendChild(b);
    });
  }

  function renderProduct(d) {
    document.title = d.name + ' · Оплата';
    $('name').textContent = d.name;
    $('grant').textContent = d.inApp ? 'Откроется в приложении ЧИТАТЕЛЬ: ' + d.grant : d.grant;
    const ul = $('desc');
    ul.textContent = '';
    (d.desc || []).forEach(function (line) { const li = document.createElement('li'); li.textContent = line; ul.appendChild(li); });
    show(ul, (d.desc || []).length > 0);
    show($('topupBox'), Boolean(d.topup));
    show($('promoBox'), !d.topup && !inv);
    show($('giftBox'), Boolean(d.giftAllowed) && !inv);
    if (!d.inApp) { $('emailHint').textContent = 'На эту почту придёт письмо с доступом.'; }
    if (inv) {
      ['email', 'cname'].forEach(function (id) { show($(id).parentNode, false); });
      show($('consent').parentNode, false);
    }
    legal(d.legal);
    renderMethods(d.methods || []);
    renderSum();
    show($('loading'), false);
    show($('form'), true);
  }

  function applyPromo() {
    const code = $('promo').value.trim();
    const msg = $('promoMsg');
    if (!code) { state.quote = null; state.promo = null; show(msg, false); renderSum(); return; }
    api('/api/pay/quote', { slug: slug, code: code, amount: state.data.topup ? $('amount').value : null })
      .then(function (q) {
        state.quote = q; state.promo = q.code;
        msg.textContent = 'Промокод применён: −' + money(q.discount, q.cur);
        msg.style.color = '#1D5A35';
        show(msg, true); renderSum();
      })
      .catch(function (e) {
        state.quote = null; state.promo = null;
        msg.textContent = e.message; msg.style.color = '#8A2E1C';
        show(msg, true); renderSum();
      });
  }

  function done(r) {
    const n = r.next || {};
    if (n.type === 'redirect' && n.url) { location.href = n.url; return; }
    const box = $('done');
    box.textContent = '';
    const h = document.createElement('h1'); h.textContent = 'Заказ №' + r.orderNum + ' создан';
    const p = document.createElement('p'); p.textContent = n.text || 'Инструкция по оплате придёт письмом.';
    p.style.whiteSpace = 'pre-line';
    box.appendChild(h); box.appendChild(p);
    show($('form'), false);
    show(box, true);
  }

  function submit(e) {
    e.preventDefault();
    if (state.busy) {return;}
    err('');
    let body;
    let url;
    if (inv) {
      url = '/api/pay/o/' + inv[1];
      body = { k: key, method: state.method };
    } else {
      const email = $('email').value.trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { err('Проверьте почту'); $('email').focus(); return; }
      const gift = $('gift').checked ? { email: $('giftEmail').value.trim() } : null;
      if (gift && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(gift.email)) { err('Проверьте почту получательницы'); return; }
      url = '/api/pay/checkout';
      body = {
        slug: slug, email: email, name: $('cname').value.trim(), method: state.method,
        promoCode: state.promo, gift: gift, consent: $('consent').checked,
        amount: state.data.topup ? $('amount').value : null,
      };
    }
    state.busy = true;
    $('pay').disabled = true;
    api(url, body).then(done).catch(function (x) { err(x.message); })
      .then(function () { state.busy = false; $('pay').disabled = !state.method; });
  }

  $('applyPromo').addEventListener('click', applyPromo);
  $('amount').addEventListener('input', function () { state.quote = null; renderSum(); });
  $('gift').addEventListener('change', function () { show($('giftFields'), $('gift').checked); });
  $('form').addEventListener('submit', submit);

  if (!inv && !/^[a-z0-9-]{1,80}$/.test(slug || '')) { fatal('Страница не найдена. Проверьте ссылку или напишите менеджеру.'); return; }
  const load = inv ? api('/api/pay/o/' + inv[1] + '?k=' + encodeURIComponent(key)) : api('/api/pay/' + slug);
  load.then(function (d) {
    state.data = d;
    if (inv) {
      if (d.state !== 'open') { legal(d.legal); fatal(d.state === 'paid' ? 'Этот счёт уже оплачен. Спасибо!' : 'Этот счёт закрыт. Напишите менеджеру, если нужен новый.'); return; }
      d.inApp = Boolean(d.grant);
      d.name = d.name + ' · счёт №' + d.num;
    } else if (!d.sellable) {
      legal(d.legal);
      fatal('Стоимость этого продукта обсуждается с менеджером. Напишите ей, и она пришлёт ссылку на оплату.');
      return;
    }
    renderProduct(d);
  }).catch(function (x) { fatal(x.message); });
}());

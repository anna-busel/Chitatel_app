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
  // E6 (30.12): cur — валюта, в которой платим (у lava — рубли или доллары по цене продукта).
  const state = { data: null, method: null, cur: null, promo: null, quote: null, busy: false, design: 1,
    // E5: баланс — только после кода из письма (L7).
    bal: { token: null, amount: 0, email: null } };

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

  function balanceOk() { return Boolean(state.data && state.data.balanceAllowed) && (state.cur || 'BYN') === 'BYN'; }
  function useBalance() { return balanceOk() && Boolean(state.bal.token) && state.bal.amount > 0 && $('balUse').checked; }
  function methodOf(id) { return ((state.data && state.data.methods) || []).filter(function (m) { return m.id === id; })[0] || null; }
  function priceIn(cur) {
    const m = methodOf(state.method);
    const p = m && (m.prices || []).filter(function (x) { return x.cur === cur; })[0];
    return p ? p.price : null;
  }

  function renderSum() {
    const d = state.data;
    const cur = state.cur || d.cur || 'BYN';
    const alt = !inv && !d.topup && cur !== (d.cur || 'BYN');
    const price = inv ? d.left : (d.topup ? num($('amount').value) : (alt ? priceIn(cur) : d.price));
    show($('balBox'), balanceOk());
    const q = state.quote;
    $('price').textContent = price === null || price === undefined ? '—' : money(price, cur);
    const hasDisc = Boolean(q && q.discount > 0);
    document.querySelectorAll('.discRow').forEach(function (el) { show(el, hasDisc); });
    if (hasDisc) { $('disc').textContent = '−' + money(q.discount, cur); }
    const total = hasDisc ? q.total : price;
    const fromBal = useBalance() && total ? Math.min(state.bal.amount, total) : 0;
    const rest = total ? Math.round((total - fromBal) * 100) / 100 : total;
    document.querySelectorAll('.balRow').forEach(function (el) { show(el, fromBal > 0); });
    if (fromBal > 0) { $('balSum').textContent = '−' + money(fromBal, 'BYN'); }
    $('total').textContent = rest === null || rest === undefined ? '—' : money(rest, cur);
    if (state.bal.token) {
      $('balUseText').textContent = 'Списать с баланса ' + money(Math.min(state.bal.amount, total || 0), 'BYN');
    }
    const methods = d.methods || [];
    const paidByBalance = fromBal > 0 && rest === 0;
    show($('methodsBox'), methods.length > 0 && !paidByBalance);
    show($('noMethods'), methods.length === 0 && !paidByBalance);
    $('pay').disabled = state.busy || !(paidByBalance || (methods.length > 0 && state.method));
    $('pay').textContent = paidByBalance ? 'Оплатить с баланса ' + money(fromBal, 'BYN')
      : rest ? 'Оплатить ' + money(rest, cur) : 'Оплатить';
  }

  function renderMethods(methods) {
    const box = $('methods');
    box.textContent = '';
    state.method = methods.length ? methods[0].id : null;
    pickCur();
    const curBox = document.createElement('div');
    curBox.className = 'curs hidden';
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
        pickCur();
        renderCurs(curBox);
        curChanged();
      });
      box.appendChild(b);
    });
    box.appendChild(curBox);
    renderCurs(curBox);
  }

  /* E6: валюта способа — остаётся прежней, если способ её берёт, иначе первая из его цен. */
  function pickCur() {
    const m = methodOf(state.method);
    const prices = (m && m.prices) || [];
    if (!prices.some(function (x) { return x.cur === state.cur; })) {
      state.cur = prices.length ? prices[0].cur : (state.data && state.data.cur) || 'BYN';
    }
  }
  function renderCurs(curBox) {
    const m = methodOf(state.method);
    const prices = (m && m.prices) || [];
    curBox.textContent = '';
    show(curBox, prices.length > 1);
    if (prices.length < 2) {return;}
    const t = document.createElement('span'); t.className = 'small muted'; t.textContent = 'Валюта оплаты';
    curBox.appendChild(t);
    prices.forEach(function (x) {
      const c = document.createElement('button');
      c.type = 'button';
      c.className = 'cur';
      c.setAttribute('aria-pressed', String(x.cur === state.cur));
      c.textContent = money(x.price, x.cur);
      c.addEventListener('click', function () {
        state.cur = x.cur;
        curBox.querySelectorAll('.cur').forEach(function (y) { y.setAttribute('aria-pressed', 'false'); });
        c.setAttribute('aria-pressed', 'true');
        curChanged();
      });
      curBox.appendChild(c);
    });
  }
  /* Другая валюта — другая цена: промокод пересчитать. */
  function curChanged() {
    if (state.promo || $('promo').value.trim()) { state.quote = null; applyPromo(); } else { renderSum(); }
  }

  /* ---------- Подарок с сертификатом (E10) ---------- */
  function giftWhen() { const r = document.querySelector('input[name="giftWhen"]:checked'); return r ? r.value : 'now'; }
  function giftBody() {
    let deliverAt = null;
    if (giftWhen() === 'date') {
      const v = $('giftDate').value;
      const t = v ? new Date(v) : null;
      deliverAt = t && !isNaN(t.getTime()) && t.getTime() > Date.now() ? t.toISOString() : 'bad';
    }
    return {
      email: $('giftEmail').value.trim(),
      name: $('giftName').value.trim(),
      from: $('giftFrom').value,
      fromName: $('giftFromName').value.trim(),
      wish: $('giftWish').value.trim() || null,
      design: state.design,
      deliverAt: deliverAt,
    };
  }
  function renderDesigns(g) {
    const box = $('giftDesigns');
    box.textContent = '';
    const list = (g && g.designs) || [1];
    state.design = list[0];
    list.forEach(function (n) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'design';
      b.setAttribute('aria-pressed', String(n === state.design));
      b.setAttribute('aria-label', 'Дизайн ' + n);
      const img = document.createElement('img');
      img.src = '/_pay/cert/' + n + '.jpg';
      img.alt = 'Дизайн сертификата ' + n;
      img.loading = 'lazy';
      b.appendChild(img);
      b.addEventListener('click', function () {
        state.design = n;
        box.querySelectorAll('.design').forEach(function (x) { x.setAttribute('aria-pressed', 'false'); });
        b.setAttribute('aria-pressed', 'true');
      });
      box.appendChild(b);
    });
    // Ближайшая дата по умолчанию — завтра в 10:00 по времени клиентки.
    const t = new Date(Date.now() + 864e5);
    t.setHours(10, 0, 0, 0);
    const pad = function (x) { return String(x).padStart(2, '0'); };
    $('giftDate').min = new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
    $('giftDate').value = t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate()) + 'T10:00';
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
    if (d.giftAllowed && !inv) { renderDesigns(d.gift); }
    show($('balBox'), balanceOk());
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
    api('/api/pay/quote', { slug: slug, code: code, amount: state.data.topup ? $('amount').value : null, cur: state.cur })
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

  /* ---------- Баланс: код из письма (E5, L7) ---------- */
  function balMsg(text) { $('balMsg').textContent = text || ''; show($('balMsg'), Boolean(text)); }
  function balTarget() {
    if (inv) { return { num: inv[1], k: key }; }
    const email = $('email').value.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { return null; }
    return { email: email };
  }
  function balReset() {
    state.bal = { token: null, amount: 0, email: null };
    show($('balAsk'), true); show($('balCodeBox'), false); show($('balOk'), false);
    $('balCode').value = ''; balMsg('');
    renderSum();
  }
  function balSend() {
    const t = balTarget();
    if (!t) { balMsg('Сначала впишите почту выше'); $('email').focus(); return; }
    balMsg('');
    $('balSend').disabled = true; $('balResend').disabled = true;
    api('/api/pay/balance/code', t).then(function (r) {
      $('balTo').textContent = 'Отправили код на ' + r.to + '. Он действует ' + r.ttlMin + ' минут.';
      show($('balAsk'), false); show($('balCodeBox'), true);
      $('balCode').focus();
    }).catch(function (x) { balMsg(x.message); })
      .then(function () { $('balSend').disabled = false; $('balResend').disabled = false; });
  }
  function balCheck() {
    const t = balTarget();
    const code = $('balCode').value.trim();
    if (!t) { balMsg('Сначала впишите почту выше'); return; }
    if (!/^\d{6}$/.test(code)) { balMsg('Код — 6 цифр из письма'); return; }
    balMsg('');
    $('balCheck').disabled = true;
    api('/api/pay/balance/verify', Object.assign({ code: code }, t)).then(function (r) {
      state.bal = { token: r.balanceToken, amount: Number(r.balance) || 0, email: t.email || null };
      show($('balCodeBox'), false); show($('balOk'), true);
      $('balText').textContent = 'На вашем балансе ' + money(state.bal.amount, 'BYN') + '.';
      show($('balUse').parentNode, state.bal.amount > 0);
      renderSum();
    }).catch(function (x) { balMsg(x.message); })
      .then(function () { $('balCheck').disabled = false; });
  }

  function done(r) {
    const n = r.next || {};
    if (n.type === 'redirect' && n.url) { location.href = n.url; return; }
    const box = $('done');
    box.textContent = '';
    const h = document.createElement('h1');
    h.textContent = n.type === 'paid' ? 'Заказ №' + r.orderNum + ' оплачен' : 'Заказ №' + r.orderNum + ' создан';
    const p = document.createElement('p'); p.textContent = n.text || 'Инструкция по оплате придёт письмом.';
    p.style.whiteSpace = 'pre-line';
    box.appendChild(h); box.appendChild(p);
    // E7: перевод на карту — реквизиты и кнопка «Написать менеджеру» для скрина.
    if (n.type === 'transfer') {
      (n.cards || []).forEach(function (c) {
        const d = document.createElement('div'); d.className = 'requisites';
        const t = document.createElement('span'); t.className = 'lbl'; t.textContent = c.name;
        const v = document.createElement('span'); v.className = 'req-text'; v.textContent = c.details;
        d.appendChild(t); d.appendChild(v);
        box.appendChild(d);
      });
      if (n.managerUrl) {
        const a = document.createElement('a'); a.className = 'btn'; a.target = '_blank'; a.rel = 'noopener';
        a.href = n.managerUrl; a.textContent = 'Отправить скрин менеджеру';
        box.appendChild(a);
      }
    }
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
      if (useBalance()) { body.useBalance = true; body.balanceToken = state.bal.token; }
    } else {
      const email = $('email').value.trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { err('Проверьте почту'); $('email').focus(); return; }
      const gift = $('gift').checked ? giftBody() : null;
      if (gift && !gift.name) { err('Впишите имя получательницы'); $('giftName').focus(); return; }
      if (gift && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(gift.email)) { err('Проверьте почту получательницы'); return; }
      if (gift && !gift.fromName) { err('Впишите ваше имя для сертификата'); $('giftFromName').focus(); return; }
      if (gift && gift.deliverAt === 'bad') { err('Выберите день и время, когда вручить подарок'); $('giftDate').focus(); return; }
      url = '/api/pay/checkout';
      body = {
        slug: slug, email: email, name: $('cname').value.trim(), method: state.method, cur: state.cur,
        promoCode: state.promo, gift: gift, consent: $('consent').checked,
        amount: state.data.topup ? $('amount').value : null,
      };
      if (useBalance()) { body.useBalance = true; body.balanceToken = state.bal.token; }
    }
    state.busy = true;
    $('pay').disabled = true;
    api(url, body).then(done).catch(function (x) { err(x.message); })
      .then(function () { state.busy = false; renderSum(); });
  }

  $('applyPromo').addEventListener('click', applyPromo);
  $('amount').addEventListener('input', function () { state.quote = null; renderSum(); });
  $('gift').addEventListener('change', function () {
    show($('giftFields'), $('gift').checked);
    if ($('gift').checked && !$('giftFromName').value.trim()) { $('giftFromName').value = $('cname').value.trim(); }
  });
  document.querySelectorAll('input[name="giftWhen"]').forEach(function (r) {
    r.addEventListener('change', function () { show($('giftDate'), giftWhen() === 'date'); });
  });
  $('balSend').addEventListener('click', balSend);
  $('balResend').addEventListener('click', balSend);
  $('balCheck').addEventListener('click', balCheck);
  $('balUse').addEventListener('change', renderSum);
  // Другая почта — баланс другой клиентки: подтверждать заново.
  $('email').addEventListener('input', function () {
    if (state.bal.token || !$('balCodeBox').classList.contains('hidden')) { balReset(); }
  });
  $('form').addEventListener('submit', submit);

  if (!inv && !/^[a-z0-9-]{1,80}$/.test(slug || '')) { fatal('Страница не найдена. Проверьте ссылку или напишите менеджеру.'); return; }
  const load = inv ? api('/api/pay/o/' + inv[1] + '?k=' + encodeURIComponent(key)) : api('/api/pay/' + slug);
  load.then(function (d) {
    state.data = d;
    if (inv) {
      // E4 (30.12): bePaid возвращает на счёт с ?status=successful, lava.top (E6) —
      // с ?status=success; уведомление об оплате может прийти на пару секунд позже.
      const back = new URLSearchParams(location.search).get('status');
      if (d.state === 'open' && (back === 'successful' || back === 'success')) {
        legal(d.legal);
        fatal('Оплата прошла, проверяем её. Доступ откроется в течение минуты, письмо придёт на почту.');
        let tries = 0;
        const poll = function () {
          tries += 1;
          api('/api/pay/o/' + inv[1] + '?k=' + encodeURIComponent(key)).then(function (n) {
            if (n.state === 'paid') { fatal('Счёт оплачен. Спасибо! Доступ открыт, письмо придёт на почту.'); return; }
            if (tries < 20) { setTimeout(poll, 3000); }
          }).catch(function () { if (tries < 20) { setTimeout(poll, 3000); } });
        };
        setTimeout(poll, 2000);
        return;
      }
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

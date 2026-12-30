/* Личный кабинет pay.chitatel.app/me (CRM-PLAN E5a). Без сборки и зависимостей.
 * Вход по ссылке из письма (?t=…) → токен сессии в sessionStorage. Тексты — через textContent. */
(function () {
  'use strict';
  const $ = function (id) { return document.getElementById(id); };
  const show = function (el, on) { el.classList.toggle('hidden', !on); };
  const KEY = 'chitatel.me';

  function money(n, cur) {
    const v = Math.round((Number(n) || 0) * 100) / 100;
    return v.toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' ' + (cur || 'BYN');
  }
  function date(d) {
    if (!d) { return ''; }
    const x = new Date(d);
    return isNaN(x.getTime()) ? '' : x.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
  }
  function getToken() { try { return sessionStorage.getItem(KEY); } catch (e) { return null; } }
  function setToken(t) { try { if (t) { sessionStorage.setItem(KEY, t); } else { sessionStorage.removeItem(KEY); } } catch (e) { /* приватный режим */ } }

  function api(url, body, token) {
    const headers = {};
    if (body) { headers['Content-Type'] = 'application/json'; }
    if (token) { headers.Authorization = 'Bearer ' + token; }
    return fetch(url, { method: body ? 'POST' : 'GET', headers: headers, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (!r.ok || !j.success) {
            const e = j && j.error ? j.error : {};
            const err = new Error(e.message || 'Не получилось, попробуйте ещё раз');
            err.status = r.status;
            throw err;
          }
          return j.data;
        });
      });
  }

  function msg(el, text, ok) {
    el.textContent = text || '';
    el.style.color = ok ? '#1D5A35' : '#8A2E1C';
    show(el, Boolean(text));
  }

  function askForm(note) {
    show($('loading'), false);
    show($('cab'), false);
    show($('ask'), true);
    if (note) { msg($('askMsg'), note, false); }
  }

  function renderOps(ops) {
    const box = $('ops');
    box.textContent = '';
    (ops || []).forEach(function (op) {
      const row = document.createElement('div');
      row.className = 'requisites';
      const top = document.createElement('span');
      top.className = 'lbl';
      top.textContent = (op.amount > 0 ? '+' : '') + money(op.amount, 'BYN');
      const sub = document.createElement('span');
      sub.className = 'small muted';
      sub.textContent = [date(op.at), op.reason].filter(Boolean).join(' · ');
      row.appendChild(top); row.appendChild(sub);
      box.appendChild(row);
    });
    show($('opsBox'), (ops || []).length > 0);
  }

  function renderOrders(orders, token) {
    const box = $('orders');
    box.textContent = '';
    show($('noOrders'), !(orders || []).length);
    (orders || []).forEach(function (o) {
      const row = document.createElement('div');
      row.className = 'requisites';
      const title = document.createElement('span');
      title.className = 'lbl';
      title.textContent = o.name;
      row.appendChild(title);
      const meta = document.createElement('span');
      meta.className = 'small muted';
      const parts = ['Заказ №' + o.num, date(o.at), o.store ? 'покупка в ' + o.store : null, money(o.total, o.cur), o.statusText];
      if (o.status === 'partial') { parts.push('внесено ' + money(o.paid, o.cur)); }
      meta.textContent = parts.filter(Boolean).join(' · ');
      row.appendChild(meta);
      if (o.opens) {
        const op = document.createElement('span');
        op.className = 'small';
        op.textContent = 'Открывает: ' + o.opens;
        row.appendChild(op);
      }
      if (o.gift) {
        const g = document.createElement('span');
        g.className = 'small';
        g.textContent = o.gift.from ? 'Это подарок вам' : 'Подарок для ' + o.gift.to;
        row.appendChild(g);
      }
      if (o.payUrl) {
        const a = document.createElement('a');
        a.className = 'btn';
        a.href = o.payUrl;
        a.textContent = 'Оплатить';
        row.appendChild(a);
      }
      if (o.canResend) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn';
        b.textContent = 'Отправить ссылки на каналы ещё раз';
        b.addEventListener('click', function () {
          b.disabled = true;
          api('/api/pay/me/orders/' + o.num + '/resend', {}, token).then(function (r) {
            msg($('orderMsg'), 'Письмо со ссылками отправили на ' + r.to + '. Если его нет, проверьте папку «Спам».', true);
            b.textContent = 'Письмо отправлено';
          }).catch(function (x) {
            msg($('orderMsg'), x.message, false);
            b.disabled = false;
          });
        });
        row.appendChild(b);
      }
      box.appendChild(row);
    });
  }

  function renderCab(d, token) {
    $('hello').textContent = d.name ? 'Здравствуйте, ' + d.name + '!' : 'Здравствуйте!';
    $('emails').textContent = (d.emails && d.emails.length > 1 ? 'Ваши почты: ' : 'Ваша почта: ') + (d.emails || [d.email]).join(', ');
    $('balance').textContent = money(d.balance, 'BYN');
    $('topup').href = d.balanceUrl || '/balance';
    if (d.managerUrl) { $('manager').href = d.managerUrl; }
    renderOps(d.ops);
    renderOrders(d.orders, token);
    show($('loading'), false);
    show($('ask'), false);
    show($('cab'), true);
  }

  function load(token) {
    return api('/api/pay/me', null, token).then(function (d) { renderCab(d, token); }).catch(function (x) {
      setToken(null);
      askForm(x.status === 401 ? 'Вход устарел. Пришлём новую ссылку на почту.' : x.message);
    });
  }

  $('ask').addEventListener('submit', function (e) {
    e.preventDefault();
    const email = $('email').value.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { msg($('askMsg'), 'Проверьте почту', false); $('email').focus(); return; }
    $('send').disabled = true;
    api('/api/pay/me/link', { email: email }).then(function () {
      msg($('askMsg'), 'Если такая почта есть в клубе, мы отправили на неё ссылку для входа. Она действует 30 минут. Если письма нет, проверьте папку «Спам».', true);
    }).catch(function (x) { msg($('askMsg'), x.message, false); })
      .then(function () { $('send').disabled = false; });
  });
  $('logout').addEventListener('click', function () { setToken(null); askForm(); });

  const params = new URLSearchParams(location.search);
  const linkToken = params.get('t');
  if (linkToken) {
    // Убрать токен из адреса, чтобы он не остался в истории и закладках.
    history.replaceState(null, '', location.pathname);
    api('/api/pay/me/login', { t: linkToken }).then(function (r) {
      setToken(r.token);
      return load(r.token);
    }).catch(function (x) {
      const t = getToken();
      if (t) { return load(t); }
      askForm(x.message);
      return null;
    });
  } else if (getToken()) {
    load(getToken());
  } else {
    askForm();
  }
}());

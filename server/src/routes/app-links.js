/**
 * Ссылки на сообщения чата клуба (CH2, просьба Анны 15.12.2026).
 *
 * https://api.chitatel.app/m/<id сообщения> — кнопка «Скопировать ссылку».
 * - Установлено приложение и включены Universal Links (iOS) / App Links
 *   (Android) — система открывает приложение, сюда запрос не приходит.
 * - Иначе — эта страница: сама пробует открыть приложение (chitatel:// или
 *   intent://), не вышло — магазин (см. messagePage).
 *   Никаких данных о сообщении страница не показывает (чат закрытый).
 *
 * Файлы проверки домена:
 * - /.well-known/apple-app-site-association — Team ID 669ZY8S56N, bundle
 *   app.chitatel.ios. Работает, когда у App ID включены Associated Domains
 *   и в сборке есть applinks:api.chitatel.app (Runner.entitlements).
 * - /.well-known/assetlinks.json — пакет app.chitatel, отпечатки SHA-256 ключа
 *   подписи из Play Console → ANDROID_CERT_SHA256 (через запятую).
 *
 * Ссылки на магазины: APP_STORE_URL, PLAY_STORE_URL в .env (по умолчанию —
 * Apple ID 6779357856 и applicationId).
 */

const crypto = require('crypto');
const { Router } = require('express');

const IOS_APP_ID = '669ZY8S56N.app.chitatel.ios';
const ANDROID_PACKAGE = 'app.chitatel';

const router = Router();

router.get('/.well-known/apple-app-site-association', (_req, res) => {
  res.set('Cache-Control', 'public, max-age=3600');
  res.type('application/json').send(
    JSON.stringify({
      applinks: {
        apps: [],
        details: [
          {
            appID: IOS_APP_ID,
            appIDs: [IOS_APP_ID],
            paths: ['/m/*'],
            components: [{ '/': '/m/*' }],
          },
        ],
      },
    })
  );
});

router.get('/.well-known/assetlinks.json', (_req, res) => {
  const prints = (process.env.ANDROID_CERT_SHA256 || '')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  res.set('Cache-Control', 'public, max-age=3600');
  res.json(
    prints.length
      ? [
          {
            relation: ['delegate_permission/common.handle_all_urls'],
            target: {
              namespace: 'android_app',
              package_name: ANDROID_PACKAGE,
              sha256_cert_fingerprints: prints,
            },
          },
        ]
      : []
  );
});

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[c]);
}

const APP_SCHEME = 'chitatel';
// Apple ID приложения в App Store (тот же, что APP_STORE_APPLE_ID в codemagic.yaml).
const DEFAULT_APP_STORE_URL = 'https://apps.apple.com/app/id6779357856';

/** iPhone / iPad / Android / прочее — по User-Agent. */
function platformOf(ua) {
  const s = String(ua || '');
  if (/Android/i.test(s)) return 'android';
  if (/iPhone|iPad|iPod/i.test(s)) return 'ios';
  return 'other';
}

/**
 * Страница ссылки на сообщение (24.12.2026). Сюда попадают, когда система не
 * открыла приложение сама: встроенный браузер Telegram и других мессенджеров,
 * адрес, вставленный в Safari, телефон без приложения.
 * - Android: intent:// — Chrome открывает приложение, а если его нет, сам
 *   уходит на S.browser_fallback_url (Google Play).
 * - iPhone: переход на chitatel://app/m/<id> (схема из Info.plist). Если через
 *   2,5 с страница всё ещё на экране и в фокусе (приложение не открылось и
 *   iOS не показывает свой вопрос «Открыть в ЧИТАТЕЛЬ?») — App Store.
 * - Кнопки на странице повторяют то же руками.
 * Скрипт инлайновый, с nonce: общий CSP helmet инлайн запрещает.
 */
function messagePage(messageId, platform, nonce) {
  const appStore = process.env.APP_STORE_URL || DEFAULT_APP_STORE_URL;
  const play =
    process.env.PLAY_STORE_URL ||
    `https://play.google.com/store/apps/details?id=${ANDROID_PACKAGE}`;
  const schemeUrl = `${APP_SCHEME}://app/m/${messageId}`;
  const intentUrl =
    `intent://app/m/${messageId}#Intent;scheme=${APP_SCHEME};` +
    `package=${ANDROID_PACKAGE};` +
    `S.browser_fallback_url=${encodeURIComponent(play)};end`;
  const openUrl = platform === 'android' ? intentUrl : schemeUrl;
  const btn = (href, text, cls = 'btn') =>
    `<a class="${cls}" href="${escapeHtml(href)}">${escapeHtml(text)}</a>`;

  let buttons;
  if (platform === 'ios') {
    buttons = btn(openUrl, 'Открыть в приложении') + btn(appStore, 'Скачать в App Store', 'btn alt');
  } else if (platform === 'android') {
    buttons = btn(openUrl, 'Открыть в приложении') + btn(play, 'Скачать в Google Play', 'btn alt');
  } else {
    buttons = btn(appStore, 'App Store') + btn(play, 'Google Play');
  }

  // Данные для скрипта — JSON без «<», чтобы не закрыть тег.
  const data = JSON.stringify({ platform, open: openUrl, store: appStore }).replace(/</g, '\\u003c');
  const script =
    platform === 'other'
      ? ''
      : `<script nonce="${nonce}">(function(){var d=${data};var t=null;` +
        `function stop(){if(t){clearTimeout(t);t=null;}}` +
        `document.addEventListener('visibilitychange',function(){if(document.hidden)stop();});` +
        `window.addEventListener('pagehide',stop);window.addEventListener('blur',stop);` +
        `if(d.platform==='ios'){t=setTimeout(function(){t=null;` +
        `if(!document.hidden&&document.hasFocus()){window.location.href=d.store;}},2500);}` +
        `window.location.href=d.open;})();</script>`;

  return `<!doctype html>
<html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Сообщение в чате клуба — ЧИТАТЕЛЬ</title>
<style>
body{margin:0;font-family:-apple-system,system-ui,sans-serif;background:#FAFAF7;color:#1A1A1A;display:flex;min-height:100vh;align-items:center;justify-content:center}
main{max-width:360px;padding:32px 24px;text-align:center}
h1{font-family:Georgia,serif;font-size:24px;margin:0 0 12px}
p{font-size:15px;line-height:1.5;color:#666;margin:0 0 24px}
.btn{display:block;background:#750009;color:#fff;text-decoration:none;border-radius:12px;padding:14px;font-weight:600;margin-bottom:12px}
.btn.alt{background:#fff;color:#750009;border:1px solid #750009}
</style></head>
<body><main>
<h1>Сообщение в чате клуба</h1>
<p>Сообщение откроется в приложении ЧИТАТЕЛЬ. Если приложения нет — скачайте его и откройте ссылку ещё раз.</p>
${buttons}
</main>
${script}
</body></html>`;
}

router.get(/^\/m\/([0-9a-fA-F]{24})\/?$/, (req, res) => {
  const nonce = crypto.randomBytes(16).toString('base64');
  res.set('Cache-Control', 'no-store');
  res.set(
    'Content-Security-Policy',
    `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; ` +
      "base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  );
  res
    .type('html')
    .send(messagePage(req.params[0].toLowerCase(), platformOf(req.get('user-agent')), nonce));
});

module.exports = router;

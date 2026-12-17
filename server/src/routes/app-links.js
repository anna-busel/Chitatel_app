/**
 * Ссылки на сообщения чата клуба (CH2, просьба Анны 15.12.2026).
 *
 * https://api.chitatel.app/m/<id сообщения> — кнопка «Скопировать ссылку».
 * - Установлено приложение и включены Universal Links (iOS) / App Links
 *   (Android) — система открывает приложение, сюда запрос не приходит.
 * - Иначе — эта страница: «Откройте в приложении ЧИТАТЕЛЬ» + магазины.
 *   Никаких данных о сообщении страница не показывает (чат закрытый).
 *
 * Файлы проверки домена:
 * - /.well-known/apple-app-site-association — Team ID 669ZY8S56N, bundle
 *   app.chitatel.ios. Работает, когда у App ID включены Associated Domains
 *   и в сборке есть applinks:api.chitatel.app (Runner.entitlements).
 * - /.well-known/assetlinks.json — пакет app.chitatel, отпечатки SHA-256 ключа
 *   подписи из Play Console → ANDROID_CERT_SHA256 (через запятую).
 *
 * Ссылки на магазины: APP_STORE_URL, PLAY_STORE_URL в .env (Play — по
 * умолчанию по applicationId).
 */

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

function messagePage() {
  const appStore = process.env.APP_STORE_URL || '';
  const play =
    process.env.PLAY_STORE_URL ||
    `https://play.google.com/store/apps/details?id=${ANDROID_PACKAGE}`;
  const btn = (href, text) =>
    `<a class="btn" href="${escapeHtml(href)}">${escapeHtml(text)}</a>`;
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
</style></head>
<body><main>
<h1>Сообщение в чате клуба</h1>
<p>Откройте ссылку на телефоне, где установлено приложение ЧИТАТЕЛЬ, — оно откроется прямо на этом сообщении.</p>
${appStore ? btn(appStore, 'App Store') : '<p>В App Store: найдите «ЧИТАТЕЛЬ».</p>'}
${btn(play, 'Google Play')}
</main></body></html>`;
}

router.get(/^\/m\/[0-9a-fA-F]{24}\/?$/, (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.type('html').send(messagePage());
});

module.exports = router;

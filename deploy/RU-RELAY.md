# Запасной адрес ru.chitatel.app для участниц из России (30.11.2026)

Часть российских провайдеров режет соединения с зарубежными хостингами,
поэтому у участниц без VPN не открывается api.chitatel.app (Contabo, Германия).
Запасной путь: телефон → посредник в Москве → наш сервер. Посредник ничего не
расшифровывает (передаёт TCP как есть), сертификат и расшифровка только на
основном сервере.

## Схема

| Что | Где | Доступ |
|---|---|---|
| Посредник `chitatel-relay` | Selectel, Москва, зона ru-2c, IP 185.75.189.94, Ubuntu 24.04, Shared 1 vCPU 10% / 1 ГБ / HDD 5 ГБ, ~645 ₽/мес | `ssh root@185.75.189.94` (только ключ Гиорги, пароль отключён); панель my.selectel.ru, аккаунт 782067 (Анна), доп. пользователь g.ahmeteli@gmail.com |
| DNS | Namecheap, A `ru` → 185.75.189.94 | |
| Основной сервер | Contabo 161.97.102.73 | порт 8443 открыт только для 185.75.189.94 (ufw) |

Поток: `:443` посредника → `161.97.102.73:8443` с PROXY protocol (настоящий
адрес участницы); `:80` посредника → `161.97.102.73:80` (только для продления
сертификата Let's Encrypt на основном сервере).

## Посредник (Selectel)

`apt install nginx libnginx-mod-stream ufw fail2ban`; ufw: 22, 80, 443.
`/etc/nginx/nginx.conf` в конце: `include /etc/nginx/stream.d/*.conf;`

`/etc/nginx/stream.d/ru-relay.conf`:

```
stream {
    server {
        listen 443;
        proxy_pass 161.97.102.73:8443;
        proxy_protocol on;
        proxy_timeout 1h;
    }
    server {
        listen 80;
        proxy_pass 161.97.102.73:80;
    }
}
```

## Основной сервер (Contabo)

`ufw allow from 185.75.189.94 to any port 8443 proto tcp`

`/etc/nginx/sites-available/ru.chitatel.app` — см. `deploy/nginx/ru.chitatel.app.conf`
(сертификат выпущен `certbot --nginx -d ru.chitatel.app`, продлевается сам;
Let's Encrypt проверяет домен через порт 80 посредника). В блок 443 добавлено:

```
listen 8443 ssl proxy_protocol;
set_real_ip_from 185.75.189.94;
real_ip_header proxy_protocol;
```

Express (`trust proxy = 1`) берёт адрес из X-Forwarded-For, который nginx
собирает уже из настоящего адреса — лимиты входа считаются по участнице.

## Приложение

`app/lib/core/network/host_switch.dart`: по умолчанию api.chitatel.app; при
сетевой ошибке запрос повторяется на другом адресе, удачный адрес
запоминается на сутки. На запасном адресе ссылки на аудио, картинки и
голосовые в ответах (и в сообщениях чата по WebSocket) переписываются с
api.chitatel.app на ru.chitatel.app (подписи ссылок не зависят от домена).
Первая версия — R3 (04.12.2026).

## Проверка

С основного сервера: `curl -s https://ru.chitatel.app/api/health` → `ok`,
в `/var/log/nginx/access.log` адрес 161.97.102.73 (а не 185.75.189.94).

Не помогает при «белых списках» мобильного интернета (там работают только
разрешённые российские сервисы).

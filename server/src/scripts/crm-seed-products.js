/**
 * Начальный каталог продуктов CRM (CRM-PLAN E1, 01.12.2026).
 *
 * Источник — data/crm-products.json: разборы из каталога Гульнары (цены —
 * колонка «Новая цена 10.10», сверено с annabusel.org/books; ссылки на
 * Telegram-каналы — столбец M), пакеты и факультативы приложения
 * (/api/packages, цены как в приложении), продукты клуба, баланс, менторство.
 *
 * Идемпотентный: продукт с таким адресом (slug) уже есть — пропускается, ничего
 * не меняет. Проверка та же, что в форме CRM (разбор/пакет должны быть в приложении).
 *
 *   cd server && node src/scripts/crm-seed-products.js           # сухой прогон
 *   cd server && node src/scripts/crm-seed-products.js --apply   # запись
 */
const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');
const config = require('../config');
const CrmProduct = require('../crm/models/CrmProduct');
const svc = require('../crm/services/products.service');

const DATA = path.join(__dirname, 'data', 'crm-products.json');

async function seedProducts({ apply, data, log = console.log }) {
  const ctx = await svc.catalogCtx();
  const existing = new Set((await CrmProduct.find({}).select('slug').lean()).map((p) => p.slug));
  const r = { created: 0, exists: 0, errors: [] };
  for (const p of data.products) {
    if (existing.has(p.slug)) {
      r.exists += 1;
      continue;
    }
    try {
      // Та же проверка, что в форме: бросит, если разбора/пакета нет в приложении.
      svc.checkConsistency({ ...p, ...svc.normalizeInput(p, ctx) });
      if (apply) {await svc.createProduct(p);}
      r.created += 1;
    } catch (err) {
      r.errors.push(`${p.slug}: ${err.message}`);
    }
  }
  log(`${apply ? 'Создано' : 'Будет создано'}: ${r.created}; уже есть: ${r.exists}; ошибок: ${r.errors.length}`);
  r.errors.forEach((e) => log(`  ✗ ${e}`));
  return r;
}

async function run() {
  const apply = process.argv.includes('--apply');
  const data = JSON.parse(fs.readFileSync(DATA, 'utf8'));
  await mongoose.connect(config.mongoUri);
  console.log(`=== Каталог продуктов CRM (${apply ? 'ЗАПИСЬ' : 'сухой прогон, запись — с --apply'}) ===`);
  console.log(`В файле: ${data.products.length}`);
  await seedProducts({ apply, data });
  await mongoose.disconnect();
}

if (require.main === module) {
  run().catch(async (err) => {
    console.error('Ошибка:', err);
    await mongoose.disconnect().catch(() => {});
    process.exit(1);
  });
}

module.exports = { seedProducts };

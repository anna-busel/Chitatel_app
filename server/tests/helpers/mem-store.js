/**
 * Хранилище в памяти вместо модели mongoose для тестов (19.12.2026):
 * find/findOne/findById с select/sort/limit/lean, countDocuments, create
 * (с уникальностью по полям), deleteOne, deleteMany; фильтры: равенство,
 * $or, $in, $ne, $gt, $lt. Подключать в фабрике jest.mock через require.
 */
module.exports = function memStore(unique = null) {
  const S = (v) => (v == null ? v : String(v));
  const iso = (v) => (v instanceof Date ? v.toISOString() : v);
  const test1 = (v, c) => {
    if (c && typeof c === 'object' && !Array.isArray(c) && !(c instanceof Date)) {
      return Object.entries(c).every(([op, a]) => {
        if (op === '$in') {return a.map(S).includes(S(v));}
        if (op === '$ne') {return S(v) !== S(a);}
        if (op === '$gt') {return iso(v) > iso(a);}
        if (op === '$lt') {return iso(v) < iso(a);}
        throw new Error(`op ${op}`);
      });
    }
    return S(v) === S(c);
  };
  const match = (d, f) => Object.entries(f || {}).every(([k, c]) => (
    k === '$or' ? c.some((x) => match(d, x)) : test1(d[k], c)));
  const store = [];
  let seq = 0;
  const q = (get) => {
    const st = {};
    const run = () => {
      let rows = get();
      if (Array.isArray(rows) && st.sort) {
        const [[k, dir]] = Object.entries(st.sort);
        rows = rows.slice().sort((a, b) => (iso(a[k]) < iso(b[k]) ? -dir : iso(a[k]) > iso(b[k]) ? dir : 0));
      }
      if (Array.isArray(rows) && st.limit != null) {rows = rows.slice(0, st.limit);}
      return rows && JSON.parse(JSON.stringify(rows));
    };
    const o = {
      select: () => o,
      sort: (s) => { st.sort = s; return o; },
      limit: (n) => { st.limit = n; return o; },
      lean: () => Promise.resolve(run()),
      then: (res, rej) => Promise.resolve(run()).then(res, rej),
    };
    return o;
  };
  return {
    __store: store,
    find: jest.fn((f) => q(() => store.filter((d) => match(d, f)))),
    findOne: jest.fn((f) => q(() => store.find((d) => match(d, f)) || null)),
    findById: jest.fn((id) => q(() => store.find((d) => S(d._id) === S(id)) || null)),
    countDocuments: jest.fn(async (f) => store.filter((d) => match(d, f)).length),
    create: jest.fn(async (data) => {
      if (unique && store.some((d) => unique.every((k) => S(d[k]) === S(data[k])))) {
        const e = new Error('dup'); e.code = 11000; throw e;
      }
      seq += 1;
      const doc = { _id: `70${String(seq).padStart(22, '0')}`, createdAt: new Date(Date.now() + seq).toISOString(), ...data };
      store.push(doc);
      return { ...doc };
    }),
    deleteOne: jest.fn(async (f) => {
      const i = store.findIndex((d) => match(d, f));
      if (i >= 0) {store.splice(i, 1);}
      return { deletedCount: i >= 0 ? 1 : 0 };
    }),
    deleteMany: jest.fn(async (f) => {
      let n = 0;
      for (let i = store.length - 1; i >= 0; i -= 1) {if (match(store[i], f)) {store.splice(i, 1); n += 1;}}
      return { deletedCount: n };
    }),
  };
};

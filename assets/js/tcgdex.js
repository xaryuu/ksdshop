/* TCGdex (https://tcgdex.dev) client, shared by the shop and the admin: search cards, read details, map them to shop fields.
 * Card data and images © The Pokémon Company, provided by TCGdex. */
window.TCGdex = (() => {
  'use strict';
  const BASE = 'https://api.tcgdex.net/v2/en';
  const cache = new Map();
  const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’']/g, "'").trim();
  const numKey = n => String(n || '').toLowerCase().replace(/^0+(?=[0-9a-z])/, '');

  function get(path) {
    if (cache.has(path)) return cache.get(path);
    const p = fetch(BASE + path).then(r => {
      if (r.status === 404) throw new Error('Not found on TCGdex.');
      if (!r.ok) throw new Error('TCGdex is not responding. Check your internet connection.');
      return r.json();
    });
    cache.set(path, p);
    p.catch(() => cache.delete(path));
    return p;
  }

  // Physical TCG sets only (TCG Pocket is a phone game), newest first.
  let setsPromise = null;
  function sets() {
    if (!setsPromise) {
      setsPromise = Promise.all([get('/sets'), get('/series/tcgp').catch(() => ({ sets: [] }))])
        .then(([all, pocket]) => {
          const skip = new Set((pocket.sets || []).map(s => s.id));
          return all.filter(s => !skip.has(s.id)).reverse();
        });
      setsPromise.catch(() => { setsPromise = null; });
    }
    return setsPromise;
  }
  const setIdOf = c => c.set?.id || c.id.slice(0, c.id.lastIndexOf('-'));
  const image = (base, size = 'high') => (base ? `${base}/${size}.webp` : null);

  /** Search by name (optionally inside one set) or by exact TCGdex id like "sv08-238". */
  async function search(q, setId = '') {
    q = q.trim();
    const list = await sets();
    const order = new Map(list.map((s, i) => [s.id, i]));
    const names = new Map(list.map(s => [s.id, s.name]));
    let cards = [];
    if (/^[a-z0-9.]+-[a-z0-9]+$/i.test(q) && !setId) {
      try { cards = [await get('/cards/' + encodeURIComponent(q))]; } catch { cards = []; }
    }
    if (!cards.length) {
      if (setId) {
        const s = await get('/sets/' + encodeURIComponent(setId));
        cards = (s.cards || []).map(c => ({ ...c, set: { id: s.id, name: s.name } })).filter(c => !q || norm(c.name).includes(norm(q)) || numKey(c.localId) === numKey(q));
      } else {
        if (q.length < 2) return [];
        cards = await get('/cards?name=' + encodeURIComponent(q));
      }
    }
    return cards
      .map(c => ({ id: c.id, name: c.name, localId: c.localId, image: c.image || null, setId: setIdOf(c), setName: c.set?.name || names.get(setIdOf(c)) || setIdOf(c) }))
      .filter(c => order.has(c.setId))
      .sort((a, b) => order.get(a.setId) - order.get(b.setId) || String(a.localId).localeCompare(String(b.localId), undefined, { numeric: true }));
  }

  const card = id => get('/cards/' + encodeURIComponent(id));
  const set = id => get('/sets/' + encodeURIComponent(id));

  // ---------- mapping to KSD Shop fields ----------
  const RARITY = {
    'common': 'Common', 'uncommon': 'Uncommon', 'rare': 'Rare', 'rare holo': 'Holo Rare', 'holo rare': 'Holo Rare',
    'double rare': 'Double Rare', 'ace spec rare': 'ACE SPEC Rare', 'shiny rare': 'Shiny Rare', 'shiny ultra rare': 'Shiny Rare',
    'ultra rare': 'Ultra Rare', 'illustration rare': 'Illustration Rare', 'special illustration rare': 'Special Illustration Rare',
    'hyper rare': 'Hyper Rare', 'secret rare': 'Hyper Rare', 'rare secret': 'Hyper Rare', 'rare rainbow': 'Hyper Rare', 'promo': 'Promo',
  };
  function rarity(c) {
    if (/promo/i.test(c.set?.name || '')) return 'Promo';
    const k = norm(c.rarity);
    if (RARITY[k]) return RARITY[k];
    if (/special illustration/.test(k)) return 'Special Illustration Rare';
    if (/illustration/.test(k)) return 'Illustration Rare';
    if (/secret|rainbow|gold|hyper/.test(k)) return 'Hyper Rare';
    if (/shiny/.test(k)) return 'Shiny Rare';
    if (/ultra| v$| vmax| vstar| gx| ex$|break|prime|legend/.test(k)) return 'Ultra Rare';
    if (/holo/.test(k)) return 'Holo Rare';
    if (/uncommon/.test(k)) return 'Uncommon';
    if (/common/.test(k)) return 'Common';
    return 'Rare';
  }
  function cardType(c) {
    if (c.category === 'Trainer') {
      return { Supporter: 'Trainer – Supporter', Item: 'Trainer – Item', Tool: 'Trainer – Pokémon Tool', 'Pokémon Tool': 'Trainer – Pokémon Tool', Stadium: 'Trainer – Stadium' }[c.trainerType] || 'Trainer – Item';
    }
    if (c.category === 'Energy') return c.energyType === 'Special' ? 'Special Energy' : 'Basic Energy';
    return 'Pokémon';
  }
  const TYPES = ['Grass', 'Fire', 'Water', 'Lightning', 'Psychic', 'Fighting', 'Darkness', 'Metal', 'Dragon', 'Colorless'];
  function energy(c) {
    if (c.category === 'Trainer') return 'Trainer';
    if (c.category === 'Energy') return TYPES.find(t => c.name.includes(t)) || 'Colorless';
    let t = (c.types || [])[0];
    if (t === 'Fairy') t = 'Psychic';
    return TYPES.includes(t) ? t : 'Colorless';
  }
  function printings(c) {
    const v = c.variants || {};
    if (v.firstEdition) return ['1st Edition', 'Unlimited'];
    const out = [];
    if (v.holo) out.push('Holofoil');
    if (v.normal) out.push('Normal');
    if (v.reverse) out.push('Reverse Holofoil');
    if (/promo/i.test(c.set?.name || '') && !out.length) out.push('Holofoil');
    return out;
  }
  /** Market reference prices (USD / EUR) when TCGdex has them. */
  function prices(c) {
    const out = [], seen = new Set();
    const add = (src, label, value, unit) => {
      const key = `${src}|${label}`;
      if (value > 0 && !seen.has(key)) { seen.add(key); out.push({ src, label, value, unit }); }
    };
    const read = p => {
      if (!p) return;
      for (const [k, v] of Object.entries(p.tcgplayer || {})) if (v && typeof v === 'object' && v.marketPrice) add('TCGplayer', k.replace(/([A-Z])/g, ' $1').toLowerCase(), v.marketPrice, 'USD');
      if (p.cardmarket?.trend) add('Cardmarket', 'trend', p.cardmarket.trend, 'EUR');
    };
    (c.variants_detailed || []).forEach(v => read(v.pricing));
    read(c.pricing);
    return out;
  }
  function toProduct(c) {
    return {
      name: c.name, number: c.localId, rarity: rarity(c), cardType: cardType(c), energy: energy(c),
      printings: printings(c), imageUrl: image(c.image, 'high'), prices: prices(c), illustrator: c.illustrator || '',
    };
  }

  /** Find the shop's own set for a TCGdex set: by id, name or official code. */
  function matchLocalSet(localSets, tcgSet) {
    const code = norm(tcgSet.abbreviation?.official || '');
    return localSets.find(s => s.id === tcgSet.id)
      || localSets.find(s => norm(s.name) === norm(tcgSet.name))
      || (code ? localSets.find(s => norm(s.code) === code) : null)
      || null;
  }
  function setForShop(s) {
    return {
      id: s.id.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 20),
      name: s.name,
      code: (s.abbreviation?.official || s.id).toUpperCase().slice(0, 12),
      date: s.releaseDate || '',
      total: s.cardCount?.official || 0,
      series: s.serie?.name || 'Other',
    };
  }

  return { sets, search, card, set, image, toProduct, matchLocalSet, setForShop, norm, numKey };
})();

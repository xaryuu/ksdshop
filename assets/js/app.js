/* KSD Shop — storefront app (vanilla JS). Catalog, accounts and orders come from api/*.php */
(() => {
  'use strict';
  const D = window.KSD;        // reference values (rarities, printings, …) from data.js
  const API = 'api/';
  const PAGE = 24;
  let FREE_SHIP = 3000;
  let SHIP_FEE = 150;

  // ---------- helpers ----------
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const norm = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const peso = n => '₱' + Number(n).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const pesoShort = n => '₱' + Number(n).toLocaleString('en-PH');
  const icon = (id, cls = 'ic') => `<svg class="${cls}" aria-hidden="true"><use href="#i-${id}"/></svg>`;
  const ts = s => new Date(String(s).replace(' ', 'T') + '+08:00');
  const store = {
    get(k, d) { try { const v = JSON.parse(localStorage.getItem('ksd.' + k)); return v ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem('ksd.' + k, JSON.stringify(v)); } catch { /* storage full/blocked */ } },
  };
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

  // ---------- server ----------
  let csrf = '';
  async function api(path, body) {
    if (window.KSDBackend) return window.KSDBackend.call(path, body); // Supabase (see assets/js/config.js)
    const opts = { credentials: 'same-origin', headers: {} };
    if (body) {
      opts.method = 'POST';
      opts.headers['Content-Type'] = 'application/json';
      opts.headers['X-CSRF-Token'] = csrf;
      opts.body = JSON.stringify(body);
    }
    const r = await fetch(API + path, opts);
    let data;
    try { data = await r.json(); } catch { throw new Error('The shop server is not responding. Please try again.'); }
    if (!r.ok || data.error) throw new Error(data.error || 'Something went wrong. Please try again.');
    return data;
  }

  // ---------- catalog (loaded from the server) ----------
  let LISTINGS = [], bySku = {}, SETS = [], setById = {};
  const cardKey = p => norm(`${p.name}|${p.set}|${p.number}`);
  function ingest(cat) {
    FREE_SHIP = cat.freeShip ?? FREE_SHIP;
    SHIP_FEE = cat.shipFee ?? SHIP_FEE;
    SETS = cat.sets;
    setById = Object.fromEntries(SETS.map(s => [s.id, s]));
    LISTINGS = cat.products.map(p => {
      const l = { ...p, sku: String(p.id), cardId: cardKey(p), sealed: p.cardType === 'Sealed Product' };
      l.illustrator = l.illustrator || '';
      l._hay = norm([l.name, l.setName, l.setCode, l.number, l.rarity, l.printing, l.condition, l.cardType, l.illustrator, l.sealed ? 'sealed' : ''].join(' '));
      return l;
    });
    bySku = Object.fromEntries(LISTINGS.map(l => [l.sku, l]));
    // Drop anything that's no longer sold
    for (const sku of Object.keys(cart)) if (!bySku[sku]) delete cart[sku];
    for (const sku of [...wish]) if (!bySku[sku]) wish.delete(sku);
  }
  const rarityRank = r => D.RARITY_ORDER.indexOf(r);

  // ---------- persistent state ----------
  let cart = store.get('cart', {});              // productId -> qty
  let wish = new Set(store.get('wishlist', [])); // productIds
  let requested = new Set(store.get('requested', [])); // productIds the shopper asked us to find
  let user = null;
  let visitor = store.get('visitor', null);
  if (!/^[a-f0-9]{32}$/.test(visitor || '')) {
    visitor = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
    store.set('visitor', visitor);
  }

  const stockOf = l => Math.max(0, l.stock);
  // Carts & wishlists are mirrored to the server so the admin can see what shoppers want.
  const syncNow = () => api('cart.php?action=sync', { visitor, cart, wish: [...wish].map(Number) }).catch(() => {});
  const syncSoon = debounce(syncNow, 700);
  const saveCart = () => { store.set('cart', cart); syncSoon(); };
  const saveWish = () => { store.set('wishlist', [...wish]); syncSoon(); };

  // ---------- UI state ----------
  const state = {
    q: '', cat: 'all',
    set: new Set(), rarity: new Set(), condition: new Set(), printing: new Set(), type: new Set(), illustrator: new Set(),
    inStock: false, min: null, max: null,
    sort: store.get('sort', 'set-new'), view: store.get('view', 'grid'),
    shown: PAGE, setQuery: '', setsExpanded: false, artistQuery: '', artistsExpanded: false,
  };

  const CATS = [
    { id: 'all', label: 'All cards', glyph: '★', t: 'Sealed' },
    { id: 'sealed', label: 'Sealed', glyph: 'S', t: 'Sealed' },
    { id: 'promo', label: 'Promo', glyph: 'P', t: 'Psychic' },
    { id: 'illustrator', label: 'Illustrator', glyph: '✎', t: 'Water', action: 'open-illustrators' }, // opens the illustrator browser
    { id: 'vintage', label: 'Vintage', glyph: 'V', t: 'Fighting' },
  ];
  // "Vintage" = cards from sets released before this date (WOTC, EX, Diamond & Pearl, HeartGold SoulSilver eras).
  const VINTAGE_BEFORE = '2011-01-01';
  const VINTAGE_SERIES = /^(original|base|gym|neo|legendary|e-?card|ex|pop|diamond|platinum|heartgold|call of legends|wizards)/i;
  const catById = Object.fromEntries(CATS.map(c => [c.id, c]));

  const FACETS = [
    { key: 'set', label: 'Set', field: 'set' },
    { key: 'rarity', label: 'Rarity', field: 'rarity' },
    { key: 'condition', label: 'Condition', field: 'condition' },
    { key: 'printing', label: 'Printing', field: 'printing' },
    { key: 'type', label: 'Card Type', field: 'cardType' },
    { key: 'illustrator', label: 'Illustrator', field: 'illustrator' },
  ];
  const PRICE_PRESETS = [[null, 100, 'Under ₱100'], [100, 500, '₱100–500'], [500, 2000, '₱500–2K'], [2000, 10000, '₱2K–10K'], [10000, null, '₱10K+']];

  // ---------- filtering ----------
  function catMatch(l, cat) {
    switch (cat) {
      case 'all': return true;
      case 'sealed': return l.sealed;
      case 'promo': return l.rarity === 'Promo' || /promo/i.test(l.setName) || /promo/i.test(setById[l.set]?.series || '');
      case 'vintage': {
        if (l.date) return l.date < VINTAGE_BEFORE;
        return VINTAGE_SERIES.test(setById[l.set]?.series || '');
      }
      default: return true;
    }
  }

  function matches(l, skip) {
    if (state.q) {
      for (const tok of norm(state.q).split(/\s+/)) if (tok && !l._hay.includes(tok)) return false;
    }
    if (!catMatch(l, state.cat)) return false;
    for (const f of FACETS) {
      if (f.key === skip) continue;
      const sel = state[f.key];
      if (sel.size && !sel.has(l[f.field])) return false;
    }
    if (state.inStock && stockOf(l) <= 0) return false;
    if (skip !== 'price') {
      if (state.min != null && l.price < state.min) return false;
      if (state.max != null && l.price > state.max) return false;
    }
    return true;
  }

  const byNum = (a, b) => String(a.number).localeCompare(String(b.number), undefined, { numeric: true });
  const SORTS = {
    'name-asc': (a, b) => a.name.localeCompare(b.name) || b.date.localeCompare(a.date) || a.price - b.price,
    'name-desc': (a, b) => b.name.localeCompare(a.name) || b.date.localeCompare(a.date) || a.price - b.price,
    'price-asc': (a, b) => a.price - b.price || a.name.localeCompare(b.name),
    'price-desc': (a, b) => b.price - a.price || a.name.localeCompare(b.name),
    'set-new': (a, b) => b.date.localeCompare(a.date) || byNum(a, b),
    'set-old': (a, b) => a.date.localeCompare(b.date) || byNum(a, b),
    'rarity': (a, b) => rarityRank(b.rarity) - rarityRank(a.rarity) || b.price - a.price,
    'stock': (a, b) => stockOf(b) - stockOf(a) || a.name.localeCompare(b.name),
  };

  // ---------- rendering: shared bits ----------
  function numLabel(l) {
    if (l.sealed) return '';
    return /^\d+$/.test(l.number) && l.total ? `${l.number}/${String(l.total).padStart(3, '0')}` : l.number;
  }

  function art(l, { big = false } = {}) {
    if (l.image) {
      // TCGdex pictures come in high/low sizes: small thumbnails in lists, full size in the detail view.
      const src = big ? l.image : l.image.replace(/^(https:\/\/assets\.tcgdex\.net\/.+)\/high\.(webp|png|jpg)$/, '$1/low.$2');
      return `<div class="card-photo ${l.sealed ? 'sealed' : ''} ${big ? 'big' : ''}"><img src="${esc(src)}" alt="${big ? esc(l.name) : ''}" loading="lazy"></div>`;
    }
    const cls = ['card-art', 't-' + l.energy];
    if (l.sealed) cls.push('sealed');
    if (big) cls.push('big');
    const fx = {
      'Holofoil': 'holo', 'Reverse Holofoil': 'rev', 'Cosmos Holofoil': 'holo cosmos', 'Poké Ball': 'pokeball',
      '1st Edition': 'holo', 'Unlimited': l.rarity === 'Holo Rare' ? 'holo' : '',
    }[l.printing];
    if (fx) cls.push(fx);
    const glyph = l.sealed ? esc(l.setCode) : esc(l.name.replace(/^(Team Rocket's|Lillie's|Basic) /, '').charAt(0));
    return `<div class="${cls.join(' ')}" aria-hidden="true">
      <div class="art-name">${esc(l.sealed ? l.number || 'SEALED' : l.name)}</div>
      <div class="art-window">${glyph}</div>
      ${l.printing === '1st Edition' ? '<span class="first-ed">1</span>' : ''}
      <div class="art-foot"><span>${esc(l.setCode)}</span><span>${esc(l.sealed ? 'SEALED' : l.number)}</span></div>
    </div>`;
  }

  function stockBadge(n) {
    if (n <= 0) return '<span class="stock out">Out of stock</span>';
    if (n <= 2) return `<span class="stock low">Only ${n} left</span>`;
    return `<span class="stock in">${n} in stock</span>`;
  }

  function tagsFor(l) {
    const t = [];
    t.push(`<span class="tag ${l.rarity === 'ACE SPEC Rare' ? 'ace' : 'rar'}" title="Rarity">${esc(l.rarity)}</span>`);
    if (l.sealed) t.push('<span class="tag cond-NM">Factory Sealed</span>');
    else {
      const c = D.CONDITIONS.find(c => c.id === l.condition);
      t.push(`<span class="tag cond-${esc(l.condition)}" title="${esc(c?.label || l.condition)}">${esc(l.condition)}</span>`);
      t.push(`<span class="tag print" title="Printing">${esc(l.printing)}</span>`);
    }
    return t.join('');
  }

  function buyButton(l, cls = 'sm') {
    const n = stockOf(l), inCart = cart[l.sku] || 0;
    if (n <= 0) return requested.has(l.sku)
      ? `<button class="btn ghost look-btn done ${cls}" data-action="request-card" data-sku="${l.sku}" title="We’ll contact you when we find it">${icon('check')}Requested</button>`
      : `<button class="btn look-btn ${cls}" data-action="request-card" data-sku="${l.sku}" aria-label="I’m looking for ${esc(l.name)}">${icon('search')}Looking for this</button>`;
    return `<button class="btn ${inCart ? 'ghost' : 'primary'} ${cls}" data-action="add" data-sku="${l.sku}" ${inCart >= n ? 'disabled' : ''} aria-label="Add ${esc(l.name)} to cart">${icon('cart')}${inCart >= n ? 'All in cart' : inCart ? `Add another (${inCart})` : 'Add to Cart'}</button>`;
  }

  function itemHTML(l) {
    const wished = wish.has(l.sku);
    return `<article class="item" data-sku="${l.sku}">
      <button class="item-media" data-action="view-item" data-sku="${l.sku}" aria-label="View details: ${esc(l.name)}">${art(l)}</button>
      <div class="item-info">
        <div class="item-title">
          <h3 class="item-name"><a href="#" data-action="view-item" data-sku="${l.sku}">${esc(l.name)}</a></h3>
          <div class="item-meta"><b>${esc(l.setName)}</b> · ${l.sealed ? 'Sealed product' : `${esc(l.setCode)} ${esc(numLabel(l))}`}</div>
          ${l.illustrator ? `<button class="artist-link" data-action="pick-illustrator" data-name="${esc(l.illustrator)}" title="See all cards by ${esc(l.illustrator)}">${icon('brush')}${esc(l.illustrator)}</button>` : ''}
        </div>
        <div class="tags">${tagsFor(l)}</div>
        ${stockBadge(stockOf(l))}
      </div>
      <div class="item-buy">
        <span class="price">${peso(l.price)}</span>
        ${buyButton(l)}
      </div>
      <div class="item-tools">
        <button class="tool-btn ${wished ? 'on' : ''}" data-action="wish" data-sku="${l.sku}" aria-pressed="${wished}" aria-label="${wished ? 'Remove from' : 'Add to'} wishlist: ${esc(l.name)}" title="Wishlist">${icon('heart')}</button>
      </div>
    </article>`;
  }

  // ---------- rendering: catalog ----------
  const el = {
    results: $('#results'), count: $('#resultsCount'), title: $('#resultsTitle'), active: $('#activeFilters'),
    loadMore: $('#loadMore'), showing: $('#showingText'), filtersBody: $('#filtersBody'), cats: $('#categoryBar'),
    search: $('#searchInput'), sort: $('#sortSelect'), filterCount: $('#filterCount'), showResults: $('#showResultsBtn'),
  };

  // The Illustrator chip lights up while an illustrator filter is active; the others follow the chosen category.
  const chipOn = c => c.action ? state.illustrator.size > 0 : state.cat === c.id && !(c.id === 'all' && state.illustrator.size);
  function renderCats() {
    el.cats.innerHTML = CATS.map(c => `<button class="chip" data-action="${c.action || 'cat'}" data-cat="${c.id}" aria-pressed="${chipOn(c)}">
      <span class="chip-dot t-${c.t}">${c.glyph}</span>${esc(c.label)}</button>`).join('');
  }

  function renderFiltersShell() {
    const facet = (f, extra = '') => `<details class="facet" data-facet="${f.key}" open>
      <summary>${f.label}<span class="facet-sel" data-sel="${f.key}"></span>${icon('chev')}</summary>
      <div class="facet-body">${extra}<div class="facet-opts" data-opts="${f.key}"></div></div>
    </details>`;
    el.filtersBody.innerHTML = `
      <label class="toggle facet"><span>In-stock only</span>
        <span class="switch"><input type="checkbox" id="fInStock" ${state.inStock ? 'checked' : ''}><span></span></span>
      </label>
      ${FACETS.map(f => facet(f,
        f.key === 'set' ? '<input class="facet-search" id="setSearch" type="search" placeholder="Find a set…" aria-label="Find a set">'
        : f.key === 'illustrator' ? '<input class="facet-search" id="artistSearch" type="search" placeholder="Find an illustrator…" aria-label="Find an illustrator">' : '')).join('')}
      <details class="facet" data-facet="price" open>
        <summary>Price range (₱)<span class="facet-sel" data-sel="price"></span>${icon('chev')}</summary>
        <div class="facet-body">
          <div class="price-inputs">
            <label class="price-field"><span>₱</span><input type="number" id="priceMin" min="0" step="1" inputmode="numeric" placeholder="Min" aria-label="Minimum price"></label>
            <span class="muted">–</span>
            <label class="price-field"><span>₱</span><input type="number" id="priceMax" min="0" step="1" inputmode="numeric" placeholder="Max" aria-label="Maximum price"></label>
          </div>
          <div class="price-presets" id="pricePresets"></div>
        </div>
      </details>`;
  }

  function optHTML(key, value, label, count, checked, prefix = '') {
    return `<label class="opt ${count === 0 && !checked ? 'zero' : ''}">
      <input type="checkbox" data-facet="${key}" value="${esc(value)}" ${checked ? 'checked' : ''}>
      <span class="opt-label">${prefix}${esc(label)}</span><span class="opt-count">${count}</span>
    </label>`;
  }

  function countBy(key, field, inStockOnly) {
    const counts = {};
    for (const l of LISTINGS) {
      if (!matches(l, key)) continue;
      if (inStockOnly && stockOf(l) <= 0) continue;
      const v = l[field];
      if (v != null && v !== '') counts[v] = (counts[v] || 0) + 1;
    }
    return counts;
  }

  function renderFacetOptions() {
    const setCounts = countBy('set', 'set', true);
    const q = norm(state.setQuery);
    const usedSets = new Set(LISTINGS.map(l => l.set));
    const sets = SETS.filter(s => usedSets.has(s.id) && (!q || norm(s.name + ' ' + s.code).includes(q)));
    const limit = 8;
    const showAll = state.setsExpanded || q;
    const visible = showAll ? sets : sets.filter((s, i) => i < limit || state.set.has(s.id));
    $('[data-opts="set"]').innerHTML = '<p class="muted" style="font-size:12px;margin:0 0 4px">Counts show cards in stock</p>'
      + visible.map(s => optHTML('set', s.id, s.name, setCounts[s.id] || 0, state.set.has(s.id), `<span class="opt-code">${esc(s.code)}</span>`)).join('')
      + (sets.length === 0 ? '<p class="muted" style="font-size:13px;margin:4px 0">No matching sets</p>' : '')
      + (!q && sets.length > limit ? `<button class="link-btn more-btn" data-action="set-more">${state.setsExpanded ? 'Show fewer sets' : `Show all ${sets.length} sets`}</button>` : '');

    const rc = countBy('rarity', 'rarity');
    $('[data-opts="rarity"]').innerHTML = D.RARITY_ORDER.filter(r => LISTINGS.some(l => l.rarity === r))
      .map(r => optHTML('rarity', r, r, rc[r] || 0, state.rarity.has(r))).join('');

    const cc = countBy('condition', 'condition');
    $('[data-opts="condition"]').innerHTML = D.CONDITIONS.map(c => optHTML('condition', c.id, c.label, cc[c.id] || 0, state.condition.has(c.id))).join('');

    const pc = countBy('printing', 'printing');
    $('[data-opts="printing"]').innerHTML = D.PRINTINGS.map(p => optHTML('printing', p, p, pc[p] || 0, state.printing.has(p))).join('');

    const tc = countBy('type', 'cardType');
    $('[data-opts="type"]').innerHTML = D.CARD_TYPES.map(t => optHTML('type', t, t, tc[t] || 0, state.type.has(t))).join('');

    renderArtistOptions();

    for (const f of FACETS) $(`[data-sel="${f.key}"]`).textContent = state[f.key].size ? `${state[f.key].size} selected` : '';
    $('[data-sel="price"]').textContent = state.min != null || state.max != null ? 'Set' : '';

    $('#pricePresets').innerHTML = PRICE_PRESETS.map(([a, b, lbl]) =>
      `<button type="button" data-action="price-preset" data-min="${a ?? ''}" data-max="${b ?? ''}" aria-pressed="${state.min === a && state.max === b}">${lbl}</button>`).join('');
    const pMin = $('#priceMin'), pMax = $('#priceMax');
    if (document.activeElement !== pMin) pMin.value = state.min ?? '';
    if (document.activeElement !== pMax) pMax.value = state.max ?? '';
    $('#fInStock').checked = state.inStock;
  }

  function renderArtistOptions() {
    const facetEl = $('details[data-facet="illustrator"]');
    const all = new Set(LISTINGS.map(l => l.illustrator).filter(Boolean));
    facetEl.hidden = !all.size;
    if (!all.size) return;
    const counts = countBy('illustrator', 'illustrator');
    const q = norm(state.artistQuery);
    const names = [...all].filter(n => !q || norm(n).includes(q))
      .sort((a, b) => (counts[b] || 0) - (counts[a] || 0) || a.localeCompare(b));
    const limit = 8;
    const visible = state.artistsExpanded || q ? names : names.filter((n, i) => i < limit || state.illustrator.has(n));
    $('[data-opts="illustrator"]').innerHTML = visible.map(n => optHTML('illustrator', n, n, counts[n] || 0, state.illustrator.has(n))).join('')
      + (!names.length ? '<p class="muted" style="font-size:13px;margin:4px 0">No matching illustrators</p>' : '')
      + (!q && names.length > limit ? `<button class="link-btn more-btn" data-action="artist-more">${state.artistsExpanded ? 'Show fewer' : `Show all ${names.length} illustrators`}</button>` : '')
      + '<button class="link-btn more-btn" data-action="open-illustrators" style="display:block">Browse illustrators with artwork</button>';
  }

  function activeFilterList() {
    const a = [];
    if (state.q) a.push(['q', '', `“${state.q}”`]);
    if (state.cat !== 'all') a.push(['cat', '', catById[state.cat].label]);
    for (const s of state.set) a.push(['set', s, setById[s]?.name || s]);
    for (const k of ['rarity', 'condition', 'printing', 'type']) for (const v of state[k]) a.push([k, v, v]);
    for (const v of state.illustrator) a.push(['illustrator', v, `Art: ${v}`]);
    if (state.inStock) a.push(['inStock', '', 'In stock']);
    if (state.min != null || state.max != null) {
      a.push(['price', '', state.max == null ? `${pesoShort(state.min)}+` : state.min == null ? `Up to ${pesoShort(state.max)}` : `${pesoShort(state.min)} – ${pesoShort(state.max)}`]);
    }
    return a;
  }

  let catalogStatus = 'loading'; // loading | ready | error
  function renderResults() {
    if (catalogStatus !== 'ready') {
      el.results.className = 'results-grid view-grid';
      el.results.innerHTML = catalogStatus === 'loading'
        ? '<div class="empty"><h3>Loading cards…</h3></div>'
        : `<div class="empty"><h3>We couldn’t load the shop</h3><p>${esc(catalogError)}</p><button class="btn primary" data-action="retry-load">Try again</button></div>`;
      el.loadMore.hidden = true;
      return;
    }
    const list = LISTINGS.filter(l => matches(l)).sort(SORTS[state.sort] || SORTS['set-new']);
    const inStock = list.filter(l => stockOf(l) > 0).length;
    const page = list.slice(0, state.shown);

    let title = catById[state.cat].label;
    if (state.set.size === 1 && state.cat === 'all') title = setById[[...state.set][0]]?.name || title;
    if (state.illustrator.size === 1) title = `Art by ${[...state.illustrator][0]}`;
    if (state.q) title = `Results for “${state.q}”`;
    el.title.textContent = title;
    el.count.textContent = `${list.length.toLocaleString()} listing${list.length === 1 ? '' : 's'} · ${inStock.toLocaleString()} in stock`;

    el.results.className = `results-grid view-${state.view}`;
    el.results.innerHTML = page.length ? page.map(itemHTML).join('') : !LISTINGS.length
      ? `<div class="empty"><h3>New stock is on the way</h3><p>We’re adding cards to the shop. Looking for something specific? Tell us and we’ll try to find it.</p>
        <button class="btn primary" data-action="request-card">${icon('search')}Request a card</button></div>`
      : `<div class="empty"><h3>No cards match ${state.q ? `“${esc(state.q)}”` : 'those filters'}</h3>
        <p>Try removing a filter or searching for something else. Can’t find the card you want? Tell us and we’ll look for it.</p>
        <div class="empty-actions"><button class="btn primary" data-action="request-card">${icon('search')}Request this card</button>
        <button class="btn ghost" data-action="clear-all">Clear all filters</button></div></div>`;

    el.loadMore.hidden = list.length <= state.shown;
    el.showing.textContent = list.length ? `Showing ${page.length} of ${list.length}` : '';

    const af = activeFilterList();
    el.active.innerHTML = af.map(([k, v, lbl]) =>
      `<button class="af" data-action="af-remove" data-kind="${k}" data-value="${esc(v)}" aria-label="Remove filter ${esc(lbl)}">${esc(lbl)}${icon('x')}</button>`).join('')
      + (af.length > 1 ? '<button class="link-btn" data-action="clear-all" style="font-size:13px">Clear all</button>' : '');
    const nFilters = af.filter(([k]) => k !== 'q' && k !== 'cat').length;
    el.filterCount.hidden = !nFilters;
    el.filterCount.textContent = nFilters;
    el.showResults.textContent = `Show ${list.length} result${list.length === 1 ? '' : 's'}`;

    $$('.view-toggle button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.view === state.view)));
    $$('#categoryBar .chip').forEach(b => b.setAttribute('aria-pressed', String(chipOn(catById[b.dataset.cat]))));
  }

  function refresh({ resetPage = true } = {}) {
    if (resetPage) state.shown = PAGE;
    if (catalogStatus === 'ready') renderFacetOptions();
    renderResults();
  }

  function clearAll() {
    state.q = ''; el.search.value = ''; state.cat = 'all';
    FACETS.forEach(f => state[f.key].clear());
    state.inStock = false; state.min = state.max = null; state.setQuery = ''; state.artistQuery = '';
    const ss = $('#setSearch'); if (ss) ss.value = '';
    const as = $('#artistSearch'); if (as) as.value = '';
    refresh();
  }

  // ---------- header counters ----------
  function cartLines() {
    return Object.entries(cart).map(([sku, qty]) => ({ l: bySku[sku], qty })).filter(x => x.l);
  }
  function cartTotals() {
    const lines = cartLines();
    const subtotal = lines.reduce((s, x) => s + x.l.price * x.qty, 0);
    const singles = lines.filter(x => !x.l.sealed).reduce((s, x) => s + x.l.price * x.qty, 0);
    const items = lines.reduce((s, x) => s + x.qty, 0);
    const shipping = !items ? 0 : singles >= FREE_SHIP ? 0 : SHIP_FEE;
    return { lines, subtotal, singles, items, shipping, total: subtotal + shipping };
  }

  function renderCounters() {
    const t = cartTotals();
    const cc = $('#cartCount'); cc.hidden = !t.items; cc.textContent = t.items > 99 ? '99+' : t.items;
    $('#cartTotalHdr').textContent = peso(t.subtotal);
    const wc = $('#wishCount'); wc.hidden = !wish.size; wc.textContent = wish.size;
    $('#accountLabel').textContent = user ? `Hi, ${user.name.split(' ')[0]}` : 'Login';
  }

  // ---------- cart ----------
  function addToCart(sku, qty = 1, { quiet = false } = {}) {
    const l = bySku[sku]; if (!l) return 0;
    const avail = stockOf(l);
    const cur = cart[sku] || 0;
    const next = Math.min(avail, cur + qty);
    if (next <= cur) { if (!quiet) toast(`Only ${avail} ${l.name} available in that condition/printing.`, { err: true }); return 0; }
    cart[sku] = next; saveCart();
    if (!quiet) toast(`Added ${l.name} (${l.sealed ? 'Sealed' : l.condition + ', ' + l.printing})`, { action: { label: 'View cart', fn: () => openDrawer('cartDrawer') } });
    syncAll();
    return next - cur;
  }
  function setQty(sku, qty) {
    const l = bySku[sku]; if (!l) return;
    if (qty <= 0) delete cart[sku]; else cart[sku] = Math.min(qty, stockOf(l));
    saveCart(); syncAll();
  }

  function shipMeterHTML(t) {
    if (!t.items) return '';
    const pct = Math.min(100, (t.singles / FREE_SHIP) * 100);
    const done = t.singles >= FREE_SHIP;
    return `<div class="${done ? 'done' : ''}">
      <div class="row">${icon('truck')}<span>${done
        ? '<strong>You’ve unlocked FREE LBC shipping!</strong>'
        : `Add <strong>${peso(FREE_SHIP - t.singles)}</strong> more in singles for <strong>FREE LBC shipping</strong>`}</span></div>
      <div class="meter" role="progressbar" aria-valuemin="0" aria-valuemax="${FREE_SHIP}" aria-valuenow="${Math.round(t.singles)}" aria-label="Progress to free shipping"><i style="width:${pct}%"></i></div>
    </div>`;
  }

  function qtyHTML(key, qty, max, inc = 'qty-inc', dec = 'qty-dec', attr = 'sku') {
    return `<div class="qty" role="group" aria-label="Quantity">
      <button data-action="${dec}" data-${attr}="${esc(key)}" aria-label="Decrease">${icon('minus')}</button>
      <output>${qty}</output>
      <button data-action="${inc}" data-${attr}="${esc(key)}" aria-label="Increase" ${qty >= max ? 'disabled' : ''}>${icon('plus')}</button>
    </div>`;
  }

  function lineMeta(l) {
    return l.sealed ? `${esc(l.setName)} · Sealed` : `${esc(l.setCode)} ${esc(numLabel(l))} · ${esc(l.condition)} · ${esc(l.printing)}`;
  }

  function renderCartDrawer() {
    const t = cartTotals();
    $('#cartHeadCount').textContent = t.items ? `(${t.items})` : '';
    const meter = $('#shipMeter');
    meter.innerHTML = shipMeterHTML(t);
    meter.classList.toggle('done', t.singles >= FREE_SHIP);
    $('#cartBody').innerHTML = t.lines.length ? t.lines.map(({ l, qty }) => `
      <div class="line">
        <div class="mini">${art(l)}</div>
        <div>
          <div class="line-name">${esc(l.name)}</div>
          <div class="line-meta">${lineMeta(l)}</div>
          ${qtyHTML(l.sku, qty, stockOf(l))}
        </div>
        <div class="line-right">
          <span class="line-price">${peso(l.price * qty)}</span>
          ${qty > 1 ? `<span class="line-unit">${peso(l.price)} each</span>` : ''}
          <button class="rm" data-action="remove" data-sku="${l.sku}">${icon('trash')}Remove</button>
        </div>
      </div>`).join('') : `<div class="empty-drawer">${icon('cart')}<h3>Your cart is empty</h3>
        <p>Browse singles and add a few to get started.</p>
        <button class="btn primary" data-action="go-shop">Start shopping</button></div>`;
    $('#cartFoot').innerHTML = t.lines.length ? `
      <div class="foot-row"><span>Subtotal</span><strong>${peso(t.subtotal)}</strong></div>
      <div class="foot-row"><span>LBC shipping</span><span>${t.shipping ? peso(t.shipping) : '<strong style="color:var(--green)">FREE</strong>'}</span></div>
      <p class="form-note">Free LBC shipping applies to single card orders of ${pesoShort(FREE_SHIP)}+. Sealed products don’t count toward the threshold.</p>
      <div class="btn-pair">
        <button class="btn ghost" data-action="view-cart">View Cart</button>
        <button class="btn primary" data-action="checkout">Checkout</button>
      </div>` : '';
  }

  // ---------- wishlist ----------
  function toggleWish(sku) {
    const l = bySku[sku]; if (!l) return;
    if (wish.has(sku)) { wish.delete(sku); toast(`Removed ${l.name} from wishlist`); }
    else { wish.add(sku); toast(stockOf(l) ? `Saved ${l.name} to wishlist` : `We’ll keep ${l.name} on your wishlist until it’s back`, { action: { label: 'View', fn: () => openDrawer('wishDrawer') } }); }
    saveWish(); syncAll();
  }
  function renderWishDrawer() {
    $('#wishHeadCount').textContent = wish.size ? `(${wish.size})` : '';
    const items = [...wish].map(s => bySku[s]).filter(Boolean);
    $('#wishBody').innerHTML = items.length ? items.map(l => {
      const n = stockOf(l);
      return `<div class="line">
        <div class="mini">${art(l)}</div>
        <div>
          <div class="line-name">${esc(l.name)}</div>
          <div class="line-meta">${lineMeta(l)}</div>
          ${stockBadge(n)}
        </div>
        <div class="line-right">
          <span class="line-price">${peso(l.price)}</span>
          <button class="btn primary sm" data-action="add" data-sku="${l.sku}" ${n && (cart[l.sku] || 0) < n ? '' : 'disabled'}>${n ? 'Add to Cart' : 'Sold out'}</button>
          <button class="rm" data-action="wish" data-sku="${l.sku}">${icon('trash')}Remove</button>
        </div>
      </div>`;
    }).join('') : `<div class="empty-drawer">${icon('heart')}<h3>No saved cards yet</h3>
      <p>Tap the heart on any card to save it here.</p></div>`;
  }

  // ---------- layers (drawers / modal) ----------
  const overlay = $('#overlay');
  const modal = $('#modal');
  let openEl = null, lastFocus = null, modalView = null;

  function openLayer(node) {
    if (openEl && openEl !== node) closeLayer({ restore: false });
    lastFocus = lastFocus || document.activeElement;
    openEl = node;
    node.classList.add('open');
    node.setAttribute('aria-hidden', 'false');
    overlay.hidden = false;
    document.body.classList.add('locked');
    closeMenu();
    setTimeout(() => (node.querySelector('[autofocus]') || node).focus({ preventScroll: true }), 30);
  }
  function closeLayer({ restore = true } = {}) {
    if (!openEl) return;
    openEl.classList.remove('open');
    if (openEl.id === 'filters') openEl.removeAttribute('aria-hidden'); // sidebar stays visible on desktop
    else openEl.setAttribute('aria-hidden', 'true');
    if (openEl === modal) { modalView = null; modal.classList.remove('narrow'); }
    openEl = null;
    overlay.hidden = true;
    document.body.classList.remove('locked');
    if (restore && lastFocus && document.contains(lastFocus)) lastFocus.focus({ preventScroll: true });
    if (restore) lastFocus = null;
  }
  function openDrawer(id) {
    if (id === 'cartDrawer') renderCartDrawer();
    if (id === 'wishDrawer') renderWishDrawer();
    openLayer($('#' + id));
  }
  function openModal(view, title, html, { narrow = false } = {}) {
    const rerender = openEl === modal && modalView === view;
    modalView = view;
    $('#modalTitle').textContent = title;
    $('#modalBody').innerHTML = html;
    modal.classList.toggle('narrow', narrow);
    if (openEl !== modal) openLayer(modal);
    else if (!rerender) setTimeout(() => (modal.querySelector('[autofocus]') || modal).focus({ preventScroll: true }), 30);
    if (!rerender) $('#modalBody').scrollTop = 0;
  }

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && openEl) { e.preventDefault(); closeLayer(); return; }
    if (e.key === 'Tab' && openEl) {
      const f = $$('a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])', openEl).filter(x => x.offsetParent !== null);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    if (e.key === '/' && !openEl && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); el.search.focus(); }
  });
  overlay.addEventListener('click', () => closeLayer());
  modal.addEventListener('click', e => { if (e.target === modal) closeLayer(); });

  function closeMenu() {
    $('#mainNav').classList.remove('open');
    $('.menu-toggle').setAttribute('aria-expanded', 'false');
  }

  // ---------- modals: card details ----------
  function showItem(sku) {
    const l = bySku[sku]; if (!l) return;
    const variants = LISTINGS.filter(x => x.cardId === l.cardId).sort((a, b) => a.price - b.price);
    const wished = wish.has(l.sku);
    openModal('item', l.name, `<div class="detail">
      <div class="detail-media">${art(l, { big: true })}</div>
      <div class="detail-info">
        <p class="item-meta"><b>${esc(l.setName)}</b> · ${l.sealed ? 'Sealed product' : `${esc(l.setCode)} ${esc(numLabel(l))}`}</p>
        <div class="tags">${tagsFor(l)}</div>
        ${l.illustrator ? `<p class="detail-artist">Illustrated by <button class="artist-link big" data-action="pick-illustrator" data-name="${esc(l.illustrator)}">${icon('brush')}${esc(l.illustrator)}</button></p>` : ''}
        <div class="detail-price">${peso(l.price)}</div>
        ${stockBadge(stockOf(l))}
        ${l.description ? `<p class="detail-desc">${esc(l.description)}</p>` : ''}
        <div class="detail-actions">${buyButton(l, '')}
          <button class="btn ghost" data-action="wish" data-sku="${l.sku}">${icon('heart')}${wished ? 'Saved' : 'Wishlist'}</button></div>
        ${stockOf(l) > 0 ? `<p class="look-line">${icon('search')}<span>Need another condition or more copies than we have?
          <button class="link-btn" data-action="request-card" data-sku="${l.sku}">Tell us you’re looking for this card</button></span></p>` : ''}
        ${variants.length > 1 ? `<h3 class="detail-h">Other copies of this card</h3>
          <div class="variants">${variants.map(v => `<button class="variant ${v.sku === l.sku ? 'on' : ''}" data-action="view-item" data-sku="${v.sku}">
            <span>${v.sealed ? 'Sealed' : `<b>${esc(v.condition)}</b> · ${esc(v.printing)}`}</span>
            <span>${stockOf(v) ? `${stockOf(v)} left` : '<span class="muted">sold out</span>'}</span><strong>${peso(v.price)}</strong></button>`).join('')}</div>` : ''}
      </div></div>`);
  }

  // ---------- modals: illustrators ----------
  function showIllustrators() {
    const byArtist = new Map();
    for (const l of LISTINGS) {
      if (!l.illustrator) continue;
      const a = byArtist.get(l.illustrator) || { name: l.illustrator, listings: 0, inStock: 0, cards: new Map() };
      a.listings++;
      if (stockOf(l) > 0) a.inStock++;
      if (!a.cards.has(l.cardId) || (!a.cards.get(l.cardId).image && l.image)) a.cards.set(l.cardId, l);
      byArtist.set(l.illustrator, a);
    }
    const artists = [...byArtist.values()].sort((a, b) => b.cards.size - a.cards.size || a.name.localeCompare(b.name));
    openModal('illustrators', 'Browse by illustrator', artists.length ? `
      <div class="artist-tools">
        <label class="artist-search">${icon('search')}<input id="illusSearch" type="search" placeholder="Search ${artists.length} illustrators…" autofocus></label>
        <select id="illusSort" aria-label="Sort illustrators"><option value="count">Most cards</option><option value="name">Name A–Z</option></select>
      </div>
      <div class="artist-grid" id="artistGrid">${artists.map(a => {
        const thumbs = [...a.cards.values()].sort((x, y) => (y.image ? 1 : 0) - (x.image ? 1 : 0) || y.price - x.price).slice(0, 3);
        return `<button class="artist-tile" data-action="pick-illustrator" data-name="${esc(a.name)}" data-count="${a.cards.size}" data-search="${esc(norm(a.name))}">
          <span class="artist-thumbs">${thumbs.map(t => `<span class="mini">${art(t)}</span>`).join('')}</span>
          <strong>${esc(a.name)}</strong>
          <small>${a.cards.size} card${a.cards.size === 1 ? '' : 's'} · ${a.inStock ? `<span class="stk">${a.inStock} in stock</span>` : 'sold out'}</small>
        </button>`;
      }).join('')}</div>
      <p class="muted" id="artistEmpty" hidden>No illustrators match your search.</p>`
      : '<p class="muted">Illustrator details haven’t been added to our cards yet.</p>');
  }
  function filterIllustratorGrid() {
    const q = norm($('#illusSearch')?.value || '');
    const grid = $('#artistGrid'); if (!grid) return;
    const tiles = [...grid.children];
    if ($('#illusSort').value === 'name') tiles.sort((a, b) => a.dataset.name.localeCompare(b.dataset.name));
    else tiles.sort((a, b) => b.dataset.count - a.dataset.count || a.dataset.name.localeCompare(b.dataset.name));
    let shown = 0;
    tiles.forEach(t => { t.hidden = !!q && !t.dataset.search.includes(q); if (!t.hidden) shown++; grid.appendChild(t); });
    $('#artistEmpty').hidden = shown > 0;
  }

  // ---------- modals: sets ----------
  function showSets() {
    const stockBySet = {}, listBySet = {};
    for (const l of LISTINGS) { listBySet[l.set] = (listBySet[l.set] || 0) + 1; if (stockOf(l) > 0) stockBySet[l.set] = (stockBySet[l.set] || 0) + 1; }
    const sets = SETS.filter(s => listBySet[s.id]);
    const series = [...new Set(sets.map(s => s.series))];
    const fmt = d => new Date(d + 'T00:00:00').toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' });
    openModal('sets', 'Browse by set', sets.length ? series.map(sr => `<section class="set-group"><h3>${esc(sr)}</h3><div class="set-grid">
      ${sets.filter(s => s.series === sr).map(s => `<button class="set-tile" data-action="pick-set" data-set="${esc(s.id)}">
        <span class="opt-code">${esc(s.code)}</span><strong>${esc(s.name)}</strong>
        <small>${s.date ? `Released ${fmt(s.date)}` : 'Ongoing'}${s.total ? ` · ${s.total} cards` : ''}</small>
        <span class="stk">${stockBySet[s.id] || 0} in stock</span><small>${listBySet[s.id] || 0} listings</small>
      </button>`).join('')}</div></section>`).join('') : '<p class="muted">No sets in stock yet.</p>');
  }

  // ---------- modals: cart page ----------
  function showCartPage() {
    const t = cartTotals();
    if (!t.lines.length) {
      openModal('cart', 'Your Cart', `<div class="empty-drawer">${icon('cart')}<h3>Your cart is empty</h3><button class="btn primary" data-action="go-shop">Start shopping</button></div>`);
      return;
    }
    openModal('cart', `Your Cart (${t.items})`, `
      <div class="ship-meter ${t.singles >= FREE_SHIP ? 'done' : ''}" style="border:0;border-radius:10px;margin-bottom:16px">${shipMeterHTML(t)}</div>
      <div class="cart-page">
        <table class="cart-table">
          <thead><tr><th>Item</th><th class="num unit">Price</th><th>Qty</th><th class="num">Total</th></tr></thead>
          <tbody>${t.lines.map(({ l, qty }) => `<tr>
            <td><div class="cell-item"><div class="mini">${art(l)}</div><div><div class="line-name">${esc(l.name)}</div><div class="line-meta">${lineMeta(l)}</div>
              <button class="rm" data-action="remove" data-sku="${l.sku}">${icon('trash')}Remove</button></div></div></td>
            <td class="num unit">${peso(l.price)}</td>
            <td>${qtyHTML(l.sku, qty, stockOf(l))}</td>
            <td class="num"><strong>${peso(l.price * qty)}</strong></td></tr>`).join('')}</tbody>
        </table>
        ${summaryHTML(t, false)}
      </div>`);
  }

  function summaryHTML(t, withLines = true) {
    return `<aside class="summary">
      <h3>Order summary</h3>
      ${withLines ? `<div class="summary-lines">${t.lines.map(({ l, qty }) => `<div><span>${qty} × ${esc(l.name)} <span class="muted">${l.sealed ? '' : `(${esc(l.condition)})`}</span></span><span>${peso(l.price * qty)}</span></div>`).join('')}</div><hr>` : ''}
      <div class="foot-row"><span>Subtotal</span><span>${peso(t.subtotal)}</span></div>
      <div class="foot-row"><span>LBC shipping</span><span>${t.shipping ? peso(t.shipping) : '<strong style="color:var(--green)">FREE</strong>'}</span></div>
      ${t.shipping && t.singles < FREE_SHIP ? `<p class="form-note">Add ${peso(FREE_SHIP - t.singles)} more in singles for free shipping.</p>` : ''}
      <hr>
      <div class="foot-row total"><span>Total</span><span>${peso(t.total)}</span></div>
      ${withLines ? '' : '<button class="btn primary block" data-action="checkout">Proceed to Checkout</button><button class="btn ghost block" data-action="close-layer">Continue shopping</button>'}
    </aside>`;
  }

  // ---------- modals: checkout ----------
  function showCheckout() {
    const t = cartTotals();
    if (!t.lines.length) { showCartPage(); return; }
    const u = user || {};
    openModal('checkout', 'Checkout', `
      <div class="checkout-grid">
        <form class="form" id="checkoutForm" novalidate>
          ${user ? '' : '<p class="form-note">Have an account? <button type="button" class="link-btn" data-action="open-account">Sign in</button> to track your order online — or continue as guest and create an account later with the same email to track it.</p>'}
          <div class="form-grid">
            <label class="field full">Full name<input name="name" required autocomplete="name" value="${esc(u.name || '')}" autofocus></label>
            <label class="field">Email<input name="email" type="email" required autocomplete="email" value="${esc(u.email || '')}"></label>
            <label class="field">Mobile number<input name="phone" type="tel" required autocomplete="tel" placeholder="09XX XXX XXXX" value="${esc(u.phone || '')}"></label>
            <label class="field full">Street address<input name="address" required autocomplete="street-address" placeholder="House no., street, barangay"></label>
            <label class="field">City / Municipality<input name="city" required autocomplete="address-level2"></label>
            <label class="field">Province<input name="province" required autocomplete="address-level1"></label>
            <label class="field">ZIP code<input name="zip" inputmode="numeric" autocomplete="postal-code" maxlength="4"></label>
            <label class="field">Delivery<select name="delivery"><option>LBC Door-to-door</option><option>LBC Branch pick-up</option></select></label>
          </div>
          <div class="field">Payment method
            <div class="radio-cards">
              <label class="radio-card"><input type="radio" name="payment" value="GCash" checked>GCash</label>
              <label class="radio-card"><input type="radio" name="payment" value="Maya">Maya</label>
              <label class="radio-card"><input type="radio" name="payment" value="Bank Transfer">Bank transfer</label>
            </div>
          </div>
          <label class="field">Order notes (optional)<textarea name="notes" placeholder="e.g. Please top-load the holo cards"></textarea></label>
          <p class="error" id="checkoutError" role="alert"></p>
          <button class="btn primary block" type="submit">Place order · ${peso(t.total)}</button>
          <p class="form-note">We’ll contact you with payment instructions after you place your order. Cards ship in penny sleeves and top-loaders.</p>
        </form>
        ${summaryHTML(t)}
      </div>`);
  }

  async function placeOrder(form) {
    const fd = Object.fromEntries(new FormData(form));
    const err = $('#checkoutError');
    err.textContent = '';
    const missing = ['name', 'email', 'phone', 'address', 'city', 'province'].filter(k => !String(fd[k] || '').trim());
    if (missing.length) { err.textContent = 'Please fill in all required fields.'; form.elements[missing[0]].focus(); return; }
    if (!/^\S+@\S+\.\S+$/.test(fd.email)) { err.textContent = 'Please enter a valid email address.'; form.elements.email.focus(); return; }
    if (!/^(09|\+639)\d{9}$/.test(fd.phone.replace(/[\s-]/g, ''))) { err.textContent = 'Please enter a valid PH mobile number (e.g. 0917 123 4567).'; form.elements.phone.focus(); return; }

    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true; btn.textContent = 'Placing order…';
    let order;
    try {
      const items = cartLines().map(({ l, qty }) => ({ id: Number(l.sku), qty }));
      ({ order } = await api('orders.php?action=place', { ...fd, items, visitor }));
    } catch (e) {
      err.textContent = e.message;
      btn.disabled = false; btn.textContent = 'Place order';
      loadCatalog({ quiet: true }); // stock may have changed
      return;
    }
    const recent = store.get('orders', []).filter(o => o.orderNo !== order.orderNo);
    recent.unshift({ orderNo: order.orderNo, email: order.email });
    store.set('orders', recent.slice(0, 10));
    cart = {}; saveCart();
    await loadCatalog({ quiet: true });
    openModal('done', 'Order placed', `<div class="success-hero">
      <div class="big-check">${icon('check')}</div>
      <h3>Salamat, ${esc(order.name.split(' ')[0])}! Your order is in.</h3>
      <div class="order-id">${esc(order.orderNo)}</div>
      <p class="muted">We’ll message you at ${esc(order.phone)} / ${esc(order.email)} with <strong>${esc(order.payment)}</strong> payment details.<br>
      Total: <strong>${peso(order.total)}</strong> · ${order.shipping ? 'LBC shipping ' + peso(order.shipping) : 'FREE LBC shipping'}</p>
      <div class="btn-pair" style="max-width:380px;margin:16px auto 0">
        <button class="btn ghost" data-action="close-layer">Keep shopping</button>
        <button class="btn primary" data-action="track-order" data-order="${esc(order.orderNo)}">Track order</button>
      </div></div>`, { narrow: true });
  }

  // ---------- modals: order tracking ----------
  const STEPS = [
    ['pending', 'Order placed', 'We received your order and will send payment details.'],
    ['paid', 'Payment confirmed', 'Payment verified by our team.'],
    ['packed', 'Packed & sleeved', 'Cards sleeved, top-loaded and boxed.'],
    ['shipped', 'Shipped via LBC', 'Handed over to LBC.'],
    ['delivered', 'Delivered', 'Enjoy your cards!'],
  ];
  const fmtWhen = s => ts(s).toLocaleString('en-PH', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  function orderCardHTML(o) {
    const cancelled = o.status === 'cancelled';
    const idx = cancelled ? -1 : STEPS.findIndex(s => s[0] === o.status);
    const eventFor = st => [...o.events].reverse().find(e => e.status === st);
    const label = cancelled ? 'Cancelled' : STEPS[idx]?.[1] || o.status;
    return `<div class="order-card">
      <header><div><strong>${esc(o.orderNo)}</strong><div class="muted" style="font-size:13px">Placed ${fmtWhen(o.created)} · ${o.items.reduce((s, i) => s + i.qty, 0)} item(s) · ${peso(o.total)}</div></div>
        <span class="status-pill ${o.status === 'delivered' ? 'delivered' : cancelled ? 'cancelled' : ''}">${label}</span></header>
      ${o.lbcTracking ? `<p style="font-size:13px;margin:10px 0 0">LBC tracking no.: <strong style="font-family:ui-monospace,monospace">${esc(o.lbcTracking)}</strong></p>` : ''}
      ${cancelled ? '<p class="error" style="margin-top:10px">This order was cancelled. Contact us if you have questions.</p>' : `
      <ol class="timeline">${STEPS.map(([st, name, desc], i) => {
        const ev = eventFor(st);
        return `<li class="${i < idx || o.status === 'delivered' ? 'done' : i === idx ? 'current' : ''}">
        <span class="dot">${i <= idx ? icon('check') : ''}</span><strong>${name}</strong>
        <small>${i <= idx ? `${ev ? fmtWhen(ev.at) + ' — ' : ''}${esc(ev?.note && ev.note !== 'Order placed' ? ev.note : desc)}` : 'Pending'}</small></li>`;
      }).join('')}</ol>`}
      <details><summary style="cursor:pointer;font-weight:600;font-size:14px">Items &amp; delivery details</summary>
        <div class="summary-lines" style="margin-top:10px;max-height:none">${o.items.map(i => `<div><span>${i.qty} × ${esc(i.name)} <span class="muted">${esc(i.meta)}</span></span><span>${peso(i.price * i.qty)}</span></div>`).join('')}</div>
        <p class="form-note" style="margin-top:10px">${esc(o.delivery)} to ${esc(o.address)}, ${esc(o.city)}, ${esc(o.province)} · ${esc(o.payment)}</p>
      </details>
    </div>`;
  }
  // Order tracking is only for signed-in customers. Guest orders show up once they sign in with the same (verified) email.
  let returnToTrack = null;
  async function showTrack(prefill = '') {
    if (!user) {
      openModal('track', 'Track your order', `<div class="verify">
        <div class="verify-icon">${icon('package')}</div>
        <p class="verify-text"><strong>Sign in to track your order</strong></p>
        <p class="muted" style="margin:0">For your privacy, order tracking is only available in your account.
          Use the <strong>same email you ordered with</strong>, and orders placed as a guest will show up too.</p>
        <button class="btn primary block" data-action="track-login" data-tab="signin" data-order="${esc(prefill)}">${icon('user')}Sign in</button>
        <p class="form-note">No account yet? <button type="button" class="link-btn" data-action="track-login" data-tab="register" data-order="${esc(prefill)}">Create one with your order email</button></p>
      </div>`, { narrow: true });
      return;
    }
    openModal('track', 'Track your order', `<p class="muted" style="margin:0 0 4px">Orders for <strong>${esc(user.email)}</strong></p><div id="trackResult"><p class="muted">Loading your orders…</p></div>`);
    try {
      const { orders } = await api('orders.php?action=mine');
      const out = $('#trackResult'); if (!out) return;
      if (!orders.length) {
        out.innerHTML = `<div class="empty-drawer">${icon('package')}<h3>No orders yet</h3><p>Orders placed while signed in, or as a guest with ${esc(user.email)}, appear here.</p>
          <button class="btn primary" data-action="go-shop">Start shopping</button></div>`;
        return;
      }
      const want = String(prefill || '').toUpperCase();
      const first = orders.find(o => o.orderNo === want);
      const rest = orders.filter(o => o !== first);
      out.innerHTML = (want && !first ? `<p class="error" style="margin-top:12px">Order ${esc(want)} isn’t in this account. Sign in with the email you used for that order.</p>` : '')
        + (first ? orderCardHTML(first) : '')
        + rest.map(orderCardHTML).join('');
    } catch (e) {
      const out = $('#trackResult'); if (out) out.innerHTML = `<p class="error" style="margin-top:14px">${esc(e.message)}</p>`;
    }
  }

  // ---------- modals: account ----------
  let returnToCheckout = false;
  async function showAccount(tab = 'signin') {
    if (user) {
      openModal('account', 'My account', `
        <p><strong>${esc(user.name)}</strong><br><span class="muted">${esc(user.email)}${user.phone ? ' · ' + esc(user.phone) : ''}</span></p>
        <h3 style="font-size:15px;margin:18px 0 4px">Order history</h3>
        <div id="myOrders"><p class="muted">Loading…</p></div>
        <div style="margin-top:18px"><button class="btn ghost" data-action="logout">Sign out</button></div>`);
      try {
        const { orders } = await api('orders.php?action=mine');
        const box = $('#myOrders');
        if (box) box.innerHTML = orders.length ? orders.map(orderCardHTML).join('') : '<p class="muted">No orders yet. Orders you place while signed in appear here.</p>';
      } catch (e) { const box = $('#myOrders'); if (box) box.innerHTML = `<p class="error">${esc(e.message)}</p>`; }
      return;
    }
    openModal('account', 'Account', `
      <div class="tabs" role="tablist">
        <button role="tab" data-action="acct-tab" data-tab="signin" aria-selected="${tab === 'signin'}">Sign in</button>
        <button role="tab" data-action="acct-tab" data-tab="register" aria-selected="${tab === 'register'}">Create account</button>
      </div>
      ${tab === 'signin' ? `<form class="form" id="loginForm" novalidate>
          <label class="field">Email<input name="email" type="email" required autocomplete="email" autofocus></label>
          <label class="field">Password<input name="password" type="password" required autocomplete="current-password"></label>
          <p class="error" id="acctError" role="alert"></p>
          <button class="btn primary block" type="submit">Sign in</button>
        </form>` : `<form class="form" id="registerForm" novalidate>
          <label class="field">Full name<input name="name" required autocomplete="name" autofocus></label>
          <label class="field">Email<input name="email" type="email" required autocomplete="email"></label>
          <label class="field">Mobile number<input name="phone" type="tel" autocomplete="tel" placeholder="09XX XXX XXXX"></label>
          <label class="field">Password <span class="form-note">At least 8 characters</span><input name="password" type="password" required minlength="8" autocomplete="new-password"></label>
          <p class="form-note">We’ll email you a 6-digit code to confirm your email address.</p>
          <p class="error" id="acctError" role="alert"></p>
          <button class="btn primary block" type="submit">Create account</button>
        </form>`}`, { narrow: true });
  }
  async function doAuth(form, action) {
    const fd = Object.fromEntries(new FormData(form));
    const err = form.querySelector('.error');
    err.textContent = '';
    const btn = form.querySelector('button[type="submit"]');
    const label = btn.textContent;
    btn.disabled = true;
    if (action === 'register') btn.textContent = 'Sending code…';
    try {
      const r = await api(`auth.php?action=${action}`, fd);
      if (r.pending) { showVerify(r.email, r.resendIn); return; } // sign-up: confirm the emailed code first
      signedIn(r.user, action === 'login' ? 'Welcome back' : 'Welcome to KSD Shop');
    } catch (e) { err.textContent = e.message; btn.disabled = false; btn.textContent = label; }
  }
  function signedIn(u, greeting) {
    user = u;
    syncNow(); // attach this cart/wishlist to the account so the shop can see who it is
    syncAll();
    toast(`${greeting}, ${user.name.split(' ')[0]}!`);
    if (returnToCheckout) { returnToCheckout = false; showCheckout(); }
    else if (returnToTrack !== null) { const no = returnToTrack; returnToTrack = null; showTrack(no); }
    else showAccount();
  }

  // ---------- email verification (6-digit code) ----------
  let resendTimer = null;
  function showVerify(email, resendIn = 60) {
    openModal('verify', 'Check your email', `
      <form class="form verify" id="verifyForm" data-email="${esc(email)}" novalidate>
        <div class="verify-icon">${icon('mail')}</div>
        <p class="verify-text">We sent a 6-digit code to<br><strong>${esc(email)}</strong></p>
        <div class="spam-note" role="note">
          ${icon('alert')}
          <p><strong>Can’t find the email? Check your Spam folder.</strong><br>
          It can also land in Junk or Gmail’s Promotions tab. Mark it “Not spam” so future emails from KSD Shop reach your inbox.</p>
        </div>
        <label class="field">Verification code
          <input name="code" class="code-input" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" placeholder="••••••" required autofocus aria-describedby="verifyHelp">
        </label>
        <p class="error" id="verifyError" role="alert"></p>
        <button class="btn primary block" type="submit">Verify &amp; create account</button>
        <p class="form-note" id="verifyHelp">The code expires in 10 minutes.</p>
        <div class="verify-actions">
          <button type="button" class="link-btn" data-action="resend-code" id="resendBtn" disabled>Resend code</button>
          <button type="button" class="link-btn" data-action="acct-tab" data-tab="register">Use a different email</button>
        </div>
      </form>`, { narrow: true });
    startResendCountdown(resendIn);
  }
  function startResendCountdown(sec) {
    clearInterval(resendTimer);
    let left = sec;
    const tick = () => {
      const b = $('#resendBtn');
      if (!b) { clearInterval(resendTimer); return; }
      b.disabled = left > 0;
      b.textContent = left > 0 ? `Resend code in ${left}s` : 'Resend code';
      left--;
      if (left < -1) clearInterval(resendTimer);
    };
    tick(); resendTimer = setInterval(tick, 1000);
  }
  async function verifyCode(form) {
    const err = $('#verifyError');
    const code = form.elements.code.value.replace(/\D/g, '');
    if (code.length !== 6) { err.textContent = 'Enter the 6-digit code from the email.'; form.elements.code.focus(); return; }
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true; err.textContent = '';
    try {
      const r = await api('auth.php?action=register_verify', { email: form.dataset.email, code });
      clearInterval(resendTimer);
      signedIn(r.user, 'Email verified. Welcome to KSD Shop');
    } catch (e) {
      err.textContent = e.message; btn.disabled = false;
      form.elements.code.select();
    }
  }
  async function resendCode() {
    const form = $('#verifyForm'); if (!form) return;
    const b = $('#resendBtn'); b.disabled = true; b.textContent = 'Sending…';
    try {
      const r = await api('auth.php?action=register_resend', { email: form.dataset.email });
      toast('We sent you a new code. Check your Spam folder if it’s not in your inbox.');
      $('#verifyError').textContent = '';
      form.elements.code.value = ''; form.elements.code.focus();
      startResendCountdown(r.resendIn || 60);
    } catch (e) {
      $('#verifyError').textContent = e.message;
      startResendCountdown(0);
    }
  }

  // ---------- "Looking for this card" requests ----------
  function showRequest(sku) {
    const l = sku ? bySku[sku] : null;
    const already = l && requested.has(l.sku);
    const condOpts = `<option value="">Any condition</option>` + D.CONDITIONS.map(c =>
      `<option value="${c.id}" ${l && !l.sealed && l.condition === c.id ? 'selected' : ''}>${esc(c.label)}</option>`).join('');
    openModal('request', l ? 'Looking for this card' : 'Request a card', `
      <form class="form request" id="requestForm" data-sku="${l ? l.sku : ''}" novalidate>
        ${l ? `<div class="req-card">${art(l)}<div><strong>${esc(l.name)}</strong>
            <span class="muted">${esc(l.setName)}${l.sealed ? '' : ` · ${esc(l.setCode)} ${esc(numLabel(l))}`}</span>
            ${stockOf(l) > 0 ? `<span class="muted">We have ${stockOf(l)} in stock (${esc(l.sealed ? 'sealed' : l.condition)})</span>` : '<span class="req-sold">Sold out right now</span>'}</div></div>`
          : `<div id="reqFind">
              <label class="field">Find the card
                <span class="req-search">${icon('search')}<input id="reqQ" type="search" autocomplete="off" value="${esc(state.q)}" placeholder="Search any Pokémon card, e.g. Umbreon ex" autofocus></span></label>
              <div id="reqResults" class="req-results" aria-live="polite"></div>
            </div>
            <div id="reqPicked" class="req-card picked" hidden></div>
            <div id="reqManual">
            <p class="form-note req-or">Tap the card above to add its picture, or type the details yourself:</p>
            <label class="field">Card name<input name="cardName" required maxlength="160" value="${esc(state.q)}" placeholder="e.g. Umbreon ex"></label>
            <div class="form-row">
              <label class="field"><span>Set <span class="optional">(optional)</span></span><input name="setName" list="reqSets" maxlength="120" placeholder="e.g. Prismatic Evolutions"></label>
              <label class="field"><span>Card no. <span class="optional">(optional)</span></span><input name="number" maxlength="20" placeholder="e.g. 161"></label>
            </div>
            </div>
            <datalist id="reqSets">${SETS.map(x => `<option value="${esc(x.name)}">`).join('')}</datalist>`}
        <p class="form-note">${already ? 'You already asked for this card. Sending again updates your request.' : 'Tell us what you want and we’ll message you when we find it. There’s no charge until you decide to buy.'}</p>
        <div class="form-row">
          ${l && l.sealed ? '<input type="hidden" name="condition" value="">' : `<label class="field">Condition<select name="condition">${condOpts}</select></label>`}
          <label class="field">Copies<input name="qty" type="number" min="1" max="20" value="1" required></label>
          <label class="field">Budget each<input name="maxPrice" type="number" min="1" step="1" inputmode="numeric" placeholder="₱ optional" aria-label="Budget per card in pesos, optional"></label>
        </div>
        <div class="form-row">
          <label class="field">Your name<input name="name" required maxlength="120" autocomplete="name" value="${esc(user?.name || '')}" ${l ? 'autofocus' : ''}></label>
          <label class="field">Email or mobile<input name="contact" required maxlength="190" autocomplete="email" value="${esc(user?.email || '')}" placeholder="you@email.com or 0917…"></label>
        </div>
        <label class="field"><span>Note <span class="optional">(optional)</span></span><textarea name="note" rows="2" maxlength="500" placeholder="e.g. Japanese version is fine, need it by June"></textarea></label>
        <p class="error" id="requestError" role="alert"></p>
        <button class="btn primary block" type="submit">${icon('search')}Send request</button>
      </form>`, { narrow: true });
    if (!l) reqSearch();
  }

  // TCGdex search inside the request form (same card database the shop uses for pictures).
  let reqSeq = 0, reqHits = new Map();
  const reqSearchSoon = debounce(reqSearch, 350);
  const tcgLow = img => img ? `${img}/low.webp` : '';
  async function reqSearch() {
    const box = $('#reqResults'), q = ($('#reqQ')?.value || '').trim();
    if (!box) return;
    if (q.length < 2) { box.innerHTML = '<p class="muted req-msg">Type at least 2 letters to see card pictures.</p>'; return; }
    if (!window.TCGdex) { box.innerHTML = ''; return; }
    const seq = ++reqSeq;
    box.innerHTML = '<p class="muted req-msg">Searching cards…</p>';
    try {
      const all = (await TCGdex.search(q)).filter(c => c.image);
      if (seq !== reqSeq || !$('#reqResults')) return;
      const shown = all.slice(0, 500); // the box scrolls and pictures load lazily, so show every match
      reqHits = new Map(shown.map(c => [c.id, c]));
      box.innerHTML = shown.length ? `${all.length > 1 ? `<p class="muted req-msg req-count">${shown.length < all.length ? `Showing ${shown.length} of ${all.length}` : `${all.length} cards found`} · scroll to see them all</p>` : ''}<div class="req-grid">${shown.map(c => `
          <button type="button" class="req-hit" data-action="req-pick" data-tcg="${esc(c.id)}" title="${esc(c.name)} — ${esc(c.setName)} #${esc(c.localId)}">
            <img src="${esc(tcgLow(c.image))}" alt="" loading="lazy"><strong>${esc(c.name)}</strong><small>${esc(c.setName)} · ${esc(c.localId)}</small></button>`).join('')}</div>
`
        : '<p class="muted req-msg">No card pictures found. Check the spelling, or type the details below.</p>';
    } catch (e) {
      if (seq === reqSeq && $('#reqResults')) $('#reqResults').innerHTML = `<p class="muted req-msg">Card pictures aren’t available right now. You can still type the details below.</p>`;
    }
  }
  function reqPick(id) {
    const c = reqHits.get(id), form = $('#requestForm');
    if (!c || !form) return;
    form.dataset.imageUrl = `${c.image}/high.webp`;
    form.dataset.tcgId = c.id;
    const f = form.elements;
    f.cardName.value = c.name; f.setName.value = c.setName; f.number.value = c.localId;
    const box = $('#reqPicked');
    box.innerHTML = `<div class="card-photo"><img src="${esc(form.dataset.imageUrl)}" alt="${esc(c.name)}"></div>
      <div><strong>${esc(c.name)}</strong><span class="muted">${esc(c.setName)} · #${esc(c.localId)}</span>
      <span class="req-ok">${icon('check')}This is the card you want</span>
      <button type="button" class="link-btn" data-action="req-unpick">Choose a different card</button></div>`;
    box.hidden = false; $('#reqFind').hidden = true; $('#reqManual').hidden = true;
    f.condition?.focus();
  }
  function reqUnpick() {
    const form = $('#requestForm'); if (!form) return;
    delete form.dataset.imageUrl; delete form.dataset.tcgId;
    $('#reqPicked').hidden = true; $('#reqFind').hidden = false; $('#reqManual').hidden = false;
    $('#reqQ').focus();
  }
  async function submitRequest(form) {
    const fd = Object.fromEntries(new FormData(form));
    const err = $('#requestError'), btn = form.querySelector('button[type="submit"]');
    const sku = form.dataset.sku;
    if (!sku && !String(fd.cardName || '').trim() && ($('#reqQ')?.value || '').trim().length >= 2) {
      fd.cardName = form.elements.cardName.value = $('#reqQ').value.trim();   // searched but didn't tap a card
    }
    if (!sku && !String(fd.cardName || '').trim()) { err.textContent = 'Please enter the card name.'; form.elements.cardName.focus(); return; }
    if (!String(fd.name).trim() || !String(fd.contact).trim()) { err.textContent = 'Please enter your name and an email or mobile number so we can reach you.'; return; }
    btn.disabled = true; err.textContent = '';
    try {
      const r = await api('requests.php?action=create', { ...fd, productId: sku ? +sku : null, imageUrl: form.dataset.imageUrl || '', tcgId: form.dataset.tcgId || '' });
      const pic = sku ? art(bySku[sku]) : form.dataset.imageUrl ? `<div class="card-photo"><img src="${esc(form.dataset.imageUrl)}" alt=""></div>` : '';
      if (sku) { requested.add(sku); store.set('requested', [...requested]); }
      const contact = String(fd.contact).trim();
      openModal('request-done', 'Request sent', `<div class="verify">
        ${pic ? `<div class="req-done-pic">${pic}<span class="verify-icon sm">${icon('check')}</span></div>` : `<div class="verify-icon">${icon('check')}</div>`}
        <p class="verify-text"><strong>${r.updated ? 'Your request was updated.' : 'Thanks! We’re on the lookout.'}</strong></p>
        <p class="muted">We’ll contact you at <strong>${esc(contact)}</strong> as soon as we find ${sku ? esc(bySku[sku]?.name || 'the card') : esc(fd.cardName)}.</p>
        <button class="btn primary block" data-action="close-layer">Keep browsing</button></div>`, { narrow: true });
      if (sku) renderResults();
    } catch (e) { err.textContent = e.message; btn.disabled = false; }
  }

  // ---------- toasts ----------
  function toast(msg, { err = false, action = null } = {}) {
    const box = $('#toasts');
    const t = document.createElement('div');
    t.className = 'toast' + (err ? ' err' : '');
    t.innerHTML = `${icon(err ? 'x' : 'check')}<span>${esc(msg)}</span>`;
    if (action) {
      const b = document.createElement('button'); b.textContent = action.label;
      b.addEventListener('click', () => { t.remove(); action.fn(); });
      t.appendChild(b);
    }
    box.appendChild(t);
    while (box.children.length > 3) box.firstChild.remove();
    setTimeout(() => t.remove(), 3800);
  }

  // ---------- sync ----------
  function syncAll() {
    renderCounters();
    renderResults();
    if (openEl?.id === 'cartDrawer') renderCartDrawer();
    if (openEl?.id === 'wishDrawer') renderWishDrawer();
    if (modalView === 'cart') { const st = $('#modalBody').scrollTop; showCartPage(); $('#modalBody').scrollTop = st; }
    if (modalView === 'item') { const sku = $('#modalBody .variant.on')?.dataset.sku || $('#modalBody [data-sku]')?.dataset.sku; if (sku) showItem(sku); }
  }

  function goShop() {
    closeLayer({ restore: false }); closeMenu();
    clearAll();
    $('#shop').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function scrollToResults() {
    const top = $('.results').getBoundingClientRect().top + scrollY - $('.site-header').offsetHeight - 12;
    if (scrollY > top) scrollTo({ top, behavior: 'smooth' });
  }

  // ---------- events ----------
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-action]');
    if (!b) return;
    const a = b.dataset.action;
    const sku = b.dataset.sku;
    switch (a) {
      case 'toggle-menu': {
        const nav = $('#mainNav'); const open = !nav.classList.contains('open');
        nav.classList.toggle('open', open); b.setAttribute('aria-expanded', String(open)); break;
      }
      case 'go-shop': e.preventDefault(); goShop(); break;
      case 'retry-load': loadCatalog(); break;
      case 'open-sets': showSets(); break;
      case 'open-illustrators': showIllustrators(); break;
      case 'artist-more': state.artistsExpanded = !state.artistsExpanded; renderFacetOptions(); break;
      case 'pick-illustrator':
        e.preventDefault();
        closeLayer({ restore: false });
        state.cat = 'all'; state.illustrator.clear(); state.illustrator.add(b.dataset.name); refresh(); scrollToResults(); break;
      case 'open-track': showTrack(); break;
      case 'open-account': returnToCheckout = modalView === 'checkout'; returnToTrack = null; showAccount(); break;
      case 'track-login': returnToTrack = b.dataset.order || ''; showAccount(b.dataset.tab); break;
      case 'acct-tab': showAccount(b.dataset.tab); break;
      case 'resend-code': resendCode(); break;
      case 'logout':
        api('auth.php?action=logout', {}).finally(() => { user = null; syncAll(); closeLayer(); toast('Signed out'); });
        break;
      case 'open-wishlist': openDrawer('wishDrawer'); break;
      case 'open-cart': openDrawer('cartDrawer'); break;
      case 'close-layer': closeLayer(); break;
      case 'open-filters': openLayer($('#filters')); break;
      case 'close-filters': if (openEl?.id === 'filters') { closeLayer(); scrollToResults(); } break;
      case 'clear-all': clearAll(); break;
      case 'load-more': state.shown += PAGE; renderResults(); break;
      case 'cat': state.cat = b.dataset.cat; refresh(); scrollToResults(); break;
      case 'set-more': state.setsExpanded = !state.setsExpanded; renderFacetOptions(); break;
      case 'price-preset': {
        const mn = b.dataset.min === '' ? null : +b.dataset.min, mx = b.dataset.max === '' ? null : +b.dataset.max;
        const same = state.min === mn && state.max === mx;
        state.min = same ? null : mn; state.max = same ? null : mx; refresh(); break;
      }
      case 'af-remove': {
        const k = b.dataset.kind, v = b.dataset.value;
        if (k === 'q') { state.q = ''; el.search.value = ''; }
        else if (k === 'cat') state.cat = 'all';
        else if (k === 'inStock') state.inStock = false;
        else if (k === 'price') state.min = state.max = null;
        else state[k].delete(v);
        refresh(); break;
      }
      case 'view-item': e.preventDefault(); showItem(sku); break;
      case 'request-card': showRequest(sku); break;
      case 'req-pick': reqPick(b.dataset.tcg); break;
      case 'req-unpick': reqUnpick(); break;
      case 'add': addToCart(sku); break;
      case 'wish': toggleWish(sku); break;
      case 'qty-inc': setQty(sku, (cart[sku] || 0) + 1); break;
      case 'qty-dec': setQty(sku, (cart[sku] || 0) - 1); break;
      case 'remove': { const l = bySku[sku]; setQty(sku, 0); if (l) toast(`Removed ${l.name}`, { action: { label: 'Undo', fn: () => addToCart(sku, 1, { quiet: true }) } }); break; }
      case 'view-cart': showCartPage(); break;
      case 'checkout': if (!cartTotals().items) { toast('Your cart is empty', { err: true }); break; } showCheckout(); break;
      case 'pick-set':
        closeLayer({ restore: false });
        state.cat = 'all'; state.set.clear(); state.set.add(b.dataset.set); refresh(); scrollToResults(); break;
      case 'track-order': showTrack(b.dataset.order); break;
    }
  });

  document.addEventListener('change', e => {
    const t = e.target;
    if (t.matches('input[data-facet]')) {
      const s = state[t.dataset.facet];
      t.checked ? s.add(t.value) : s.delete(t.value);
      refresh();
    } else if (t.id === 'fInStock') { state.inStock = t.checked; refresh(); }
    else if (t.id === 'priceMin' || t.id === 'priceMax') {
      const v = t.value === '' ? null : Math.max(0, Math.floor(+t.value));
      if (t.id === 'priceMin') state.min = v; else state.max = v;
      if (state.min != null && state.max != null && state.min > state.max) [state.min, state.max] = [state.max, state.min];
      refresh();
    } else if (t.id === 'illusSort') { filterIllustratorGrid();
    } else if (t.id === 'sortSelect') { state.sort = t.value; store.set('sort', state.sort); refresh(); }
  });

  document.addEventListener('submit', e => {
    const f = e.target;
    if (f.id === 'searchForm') { e.preventDefault(); state.q = el.search.value.trim(); refresh(); el.search.blur(); scrollToResults(); }
    else if (f.id === 'checkoutForm') { e.preventDefault(); placeOrder(f); }
    else if (f.id === 'loginForm') { e.preventDefault(); doAuth(f, 'login'); }
    else if (f.id === 'registerForm') { e.preventDefault(); doAuth(f, 'register'); }
    else if (f.id === 'verifyForm') { e.preventDefault(); verifyCode(f); }
    else if (f.id === 'requestForm') { e.preventDefault(); submitRequest(f); }
  });

  el.search.addEventListener('input', debounce(() => { state.q = el.search.value.trim(); refresh(); }, 160));
  document.addEventListener('input', e => {
    if (e.target.classList.contains('code-input')) {
      const v = e.target.value.replace(/\D/g, '').slice(0, 6);
      if (v !== e.target.value) e.target.value = v;
      if (v.length === 6) e.target.form.requestSubmit();
    }
    if (e.target.id === 'setSearch') { state.setQuery = e.target.value; renderFacetOptions(); }
    if (e.target.id === 'artistSearch') { state.artistQuery = e.target.value; renderArtistOptions(); }
    if (e.target.id === 'illusSearch') filterIllustratorGrid();
    if (e.target.id === 'reqQ') reqSearchSoon();
  });
  $$('.view-toggle button').forEach(b => b.addEventListener('click', () => { state.view = b.dataset.view; store.set('view', state.view); renderResults(); }));

  // Keep in sync if another tab changes the cart/wishlist
  window.addEventListener('storage', e => {
    if (!['ksd.cart', 'ksd.wishlist'].includes(e.key)) return;
    cart = store.get('cart', {}); wish = new Set(store.get('wishlist', []));
    syncAll();
  });
  matchMedia('(min-width: 981px)').addEventListener('change', m => { if (m.matches && openEl?.id === 'filters') closeLayer(); });

  // ---------- load ----------
  let catalogError = '';
  async function loadCatalog({ quiet = false } = {}) {
    if (!quiet) { catalogStatus = 'loading'; renderResults(); }
    try {
      const cat = await api('catalog.php');
      ingest(cat);
      store.set('cart', cart); store.set('wishlist', [...wish]);
      catalogStatus = 'ready';
      renderFacetOptions();
      syncAll();
    } catch (e) {
      if (quiet) return;
      catalogStatus = 'error'; catalogError = e.message;
      renderResults();
    }
  }

  el.sort.value = state.sort;
  renderCats();
  renderFiltersShell();
  renderCounters();
  (async () => {
    try {
      const me = await api('auth.php?action=me');
      csrf = me.csrf; user = me.user;
    } catch { /* catalog load will show the error */ }
    await loadCatalog();
    renderCounters();
    if (catalogStatus === 'ready' && (Object.keys(cart).length || wish.size)) syncNow();
  })();
  // Refresh stock quietly when the shopper comes back to the tab
  document.addEventListener('visibilitychange', () => { if (!document.hidden && catalogStatus === 'ready') loadCatalog({ quiet: true }); });
})();

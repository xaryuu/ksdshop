/* KSD Shop — admin dashboard (vanilla JS). Talks to ../api/*.php */
(() => {
  'use strict';
  const API = '../api/';
  const D = window.KSD;
  const POLL_MS = 20000;

  // ---------- helpers ----------
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const peso = n => '₱' + Number(n || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const pesoShort = n => '₱' + Math.round(Number(n || 0)).toLocaleString('en-PH');
  const icon = id => `<svg class="ic" aria-hidden="true"><use href="#i-${id}"/></svg>`;
  const ts = s => s ? new Date(String(s).replace(' ', 'T') + '+08:00') : null;
  const fmtDate = s => s ? ts(s).toLocaleString('en-PH', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';
  const ago = s => {
    const m = Math.round((Date.now() - ts(s)) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h} hr${h > 1 ? 's' : ''} ago`;
    const d = Math.round(h / 24);
    return `${d} day${d > 1 ? 's' : ''} ago`;
  };
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  const STATUS = { pending: 'Pending payment', paid: 'Paid', packed: 'Packed', shipped: 'Shipped', delivered: 'Delivered', cancelled: 'Cancelled' };
  const NEXT = { pending: 'paid', paid: 'packed', packed: 'shipped', shipped: 'delivered' };
  const ENERGY_COLOR = { Fire: '#f6a07a', Water: '#8fb6f5', Grass: '#a6d98a', Lightning: '#f8de6b', Psychic: '#e9a6d6', Fighting: '#dcaa82',
    Darkness: '#8d92a5', Metal: '#c9cdd8', Dragon: '#d9c47b', Colorless: '#e4e1d4', Trainer: '#c9d3df', Sealed: '#5a6bb8' };
  const statusPill = s => `<span class="pill ${s}">${STATUS[s] || esc(s)}</span>`;
  const isSealed = p => p.cardType === 'Sealed Product';
  const meta = p => isSealed(p) ? `${esc(p.setName)} · Sealed` : `${esc(p.setCode)} ${esc(p.number)} · ${esc(p.condition)} · ${esc(p.printing)}`;
  // Images are either our own uploads (relative path) or TCGdex CDN URLs.
  const imgSrc = (image, size = 'high') => {
    if (!image) return '';
    if (/^https:\/\//.test(image)) return size === 'low' ? image.replace(/\/high\.(webp|png|jpg)$/, '/low.$1') : image;
    return '../' + image;
  };
  const thumb = (p, cls = '') => p.image
    ? `<img class="thumb ${cls}" src="${esc(imgSrc(p.image, 'low'))}" alt="" loading="lazy">`
    : `<span class="thumb ${cls}" style="background:${ENERGY_COLOR[p.energy] || '#e4e1d4'}">${esc((p.name || '?').charAt(0))}</span>`;

  // ---------- API ----------
  let csrf = '', me = null;
  async function api(path, { body, form } = {}) {
    if (window.KSDBackend) { // Supabase (see assets/js/config.js)
      try { return await window.KSDBackend.call(path, form || body); }
      catch (e) { if (e.status === 401 && me) { me = null; stopPolling(); showLogin('Your session ended. Please sign in again.'); } throw e; }
    }
    const opts = { credentials: 'same-origin', headers: {} };
    if (body || form) { opts.method = 'POST'; opts.headers['X-CSRF-Token'] = csrf; }
    if (body) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    if (form) opts.body = form;
    const r = await fetch(API + path, opts);
    let data;
    try { data = await r.json(); } catch { throw new Error(`Server error (${r.status}). Is Apache/PHP running?`); }
    if (r.status === 401 && me) { me = null; stopPolling(); showLogin('Your session ended. Please sign in again.'); }
    if (!r.ok || data.error) throw new Error(data.error || 'Request failed');
    return data;
  }

  // ---------- toasts & modal ----------
  function toast(msg, { err = false, action = null } = {}) {
    const t = document.createElement('div');
    t.className = 'toast' + (err ? ' err' : '');
    t.innerHTML = `${icon(err ? 'alert' : 'check')}<span>${esc(msg)}</span>`;
    if (action) {
      const b = document.createElement('button'); b.textContent = action.label;
      b.onclick = () => { t.remove(); action.fn(); }; t.appendChild(b);
    }
    $('#toasts').appendChild(t);
    setTimeout(() => t.remove(), err ? 6000 : 4000);
  }
  let lastFocus = null;
  function openModal(title, html, { narrow = false } = {}) {
    lastFocus = lastFocus || document.activeElement;
    $('#modalTitle').textContent = title;
    $('#modalBody').innerHTML = html;
    $('#modalCard').classList.toggle('narrow', narrow);
    $('#modal').hidden = false;
    document.body.style.overflow = 'hidden';
    setTimeout(() => ($('#modalBody [autofocus]') || $('#modalCard')).focus?.(), 30);
  }
  function closeModal() {
    $('#modal').hidden = true;
    document.body.style.overflow = '';
    lastFocus?.focus?.(); lastFocus = null;
  }
  $('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#modal').hidden) closeModal(); });
  async function withBusy(btn, fn) {
    const label = btn?.innerHTML;
    if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
    try { return await fn(); } finally { if (btn && document.contains(btn)) { btn.disabled = false; btn.innerHTML = label; } }
  }

  // ---------- auth screens ----------
  function showAuth(html) {
    $('#app').hidden = true; $('#auth').hidden = false; closeModal();
    $('#authBody').innerHTML = html;
    setTimeout(() => $('#authBody [autofocus]')?.focus(), 30);
  }
  function showLogin(msg = '') {
    showAuth(`<h1>Admin sign in</h1><p>Manage cards, photos, stock and orders.</p>
      <form class="form" id="loginForm" novalidate>
        <label class="field">Email<input name="email" type="email" autocomplete="username" required autofocus></label>
        <label class="field">Password<input name="password" type="password" autocomplete="current-password" required></label>
        <p class="error" id="authError" role="alert">${esc(msg)}</p>
        <button class="btn primary block" type="submit">Sign in</button>
      </form>
      <p style="margin:16px 0 0;font-size:13px"><a href="../">← Back to the store</a></p>`);
  }
  function showSetup() {
    showAuth(`<h1>Create the admin account</h1><p>First-time setup. This account can manage the whole shop.</p>
      <form class="form" id="setupForm" novalidate>
        <label class="field">Your name<input name="name" required autofocus autocomplete="name"></label>
        <label class="field">Email<input name="email" type="email" required autocomplete="username"></label>
        <label class="field">Mobile (optional)<input name="phone" type="tel" placeholder="09XX XXX XXXX" autocomplete="tel"></label>
        <label class="field">Password <span class="hint">At least 8 characters</span><input name="password" type="password" required minlength="8" autocomplete="new-password"></label>
        <label class="field">Confirm password<input name="confirm" type="password" required autocomplete="new-password"></label>
        <p class="error" id="authError" role="alert"></p>
        <button class="btn primary block" type="submit">Create admin account</button>
      </form>`);
  }

  // ---------- app shell & routing ----------
  const VIEWS = {
    overview: { title: 'Overview', render: renderOverview },
    orders: { title: 'Orders', render: renderOrders },
    products: { title: 'Products', render: renderProducts },
    wants: { title: 'Customer Wants', render: renderWants },
    preorders: { title: 'Preorders', render: renderPreorders },
    requests: { title: 'Card Requests', render: renderRequests },
    customers: { title: 'Customers', render: renderCustomers },
    sets: { title: 'Sets', render: renderSets },
  };
  let current = 'overview';
  const view = () => $('#view');

  function startApp() {
    $('#auth').hidden = true; $('#app').hidden = false;
    $('#meBox').innerHTML = `<strong>${esc(me.name)}</strong>${esc(me.email)}`;
    route();
    startPolling();
  }
  function route() {
    const v = location.hash.slice(1);
    current = VIEWS[v] ? v : 'overview';
    $$('.side-nav a').forEach(a => a.classList.toggle('active', a.dataset.view === current));
    $('#pageTitle').textContent = VIEWS[current].title;
    document.title = `${VIEWS[current].title} · KSD Hobby Shop Admin`;
    $('#topActions').innerHTML = '';
    view().innerHTML = '<div class="loading">Loading…</div>';
    $('#app').classList.remove('side-open');
    VIEWS[current].render().catch(showViewError);
  }
  function showViewError(e) {
    view().innerHTML = `<div class="panel"><div class="empty"><h3>Something went wrong</h3><p>${esc(e.message)}</p>
      <button class="btn" data-action="reload-view">Try again</button></div></div>`;
  }
  window.addEventListener('hashchange', () => { if (me) route(); });

  // ---------- polling: new orders & carts show up live ----------
  let pollTimer = null, lastOrderId = null, lastRequests = null, lastPreorderId = null, lastPoReview = null;
  function updateBadges(s) {
    const bo = $('#badgeOrders'); bo.hidden = !s.pending; bo.textContent = s.pending;
    const bc = $('#badgeCarts'); bc.hidden = !s.activeCarts; bc.textContent = s.activeCarts;
    const br = $('#badgeRequests'); br.hidden = !s.openRequests; br.textContent = s.openRequests;
    if (lastRequests !== null && s.openRequests > lastRequests) {
      toast('New card request from a shopper', { action: { label: 'View', fn: () => { location.hash = '#requests'; } } });
      if (current === 'requests' && $('#modal').hidden) loadRequests();
    }
    lastRequests = s.openRequests;
    const bp = $('#badgePreorders'); bp.hidden = !s.preordersToReview; bp.textContent = s.preordersToReview || '';
    if (lastPreorderId !== null && s.latestPreorderId > lastPreorderId) {
      toast('New preorder received!', { action: { label: 'View', fn: () => { location.hash = '#preorders'; } } });
    }
    if (lastPoReview !== null && s.preordersToReview !== lastPoReview && current === 'preorders' && $('#modal').hidden) loadPreorders();
    lastPreorderId = s.latestPreorderId; lastPoReview = s.preordersToReview;
    if (lastOrderId !== null && s.latestOrderId > lastOrderId) {
      toast('New order received!', { action: { label: 'View', fn: () => { location.hash = '#orders'; } } });
      if (current === 'orders') loadOrders();
    }
    lastOrderId = s.latestOrderId;
  }
  async function poll() {
    if (document.hidden || !me) return;
    try {
      const s = await api('admin.php?action=stats');
      updateBadges(s);
      if (current === 'overview' && $('#modal').hidden) drawOverview(s);
      if (current === 'wants' && $('#modal').hidden) renderWants(true);
    } catch { /* ignore transient errors */ }
  }
  function startPolling() { stopPolling(); pollTimer = setInterval(poll, POLL_MS); api('admin.php?action=stats').then(updateBadges).catch(() => {}); }
  function stopPolling() { clearInterval(pollTimer); pollTimer = null; }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && me) poll(); });

  // ---------- caches ----------
  let products = null, sets = null;
  async function loadProducts() { products = (await api('admin.php?action=products')).products; return products; }
  async function loadSets() { sets = (await api('admin.php?action=sets')).sets; return sets; }

  // ================= OVERVIEW =================
  async function renderOverview() {
    const s = await api('admin.php?action=stats');
    updateBadges(s);
    drawOverview(s);
  }
  function drawOverview(s) {
    $('#topActions').innerHTML = `<button class="btn primary" data-action="new-product">${icon('plus')}Add card</button>`;
    const banner = (!s.sets || !s.products) ? `<div class="banner">
        <div class="txt"><h3>${!s.sets ? 'Start by loading the Pokémon set list' : 'Your catalog is empty'}</h3>
        <p>Load the ${D.SETS.length} standard sets so you can add cards to them. You can also import the ${D.LISTINGS.length} sample listings to try the store, then edit or delete them later.</p></div>
        ${!s.sets ? `<button class="btn" data-action="import-sets">Load set list</button>` : ''}
        <button class="btn" data-action="import-sample">Import sample catalog</button>
        <button class="btn primary" data-action="new-product">${icon('plus')}Add your first card</button>
      </div>` : '';
    view().innerHTML = `${banner}
      <div class="grid-stats">
        <div class="stat"><div class="lbl">Sales (paid orders)</div><div class="val">${pesoShort(s.revenue)}</div><div class="sub">${pesoShort(s.revenueMonth)} this month</div></div>
        <div class="stat ${s.pending ? 'warn' : ''}"><div class="lbl">Orders to process</div><div class="val">${s.toProcess}</div><div class="sub">${s.pending} awaiting payment · ${s.ordersToday} today</div></div>
        <div class="stat"><div class="lbl">Active carts (7 days)</div><div class="val">${s.activeCarts}</div><div class="sub">${pesoShort(s.cartValue)} in carts right now</div></div>
        <div class="stat ${s.lowStock ? 'warn' : ''}"><div class="lbl">Low stock (≤2)</div><div class="val">${s.lowStock}</div><div class="sub">${s.products} products · ${s.customers} customers</div></div>
      </div>
      <div class="panels">
        <section class="panel">
          <div class="panel-head"><div><h2>Recent orders</h2></div><a class="btn sm" href="#orders">All orders</a></div>
          ${s.recentOrders.length ? `<div class="table-wrap"><table class="t"><thead><tr><th>Order</th><th>Customer</th><th>Status</th><th class="num">Total</th></tr></thead><tbody>
            ${s.recentOrders.map(o => `<tr class="click" data-action="open-order" data-id="${o.id}">
              <td><strong>${esc(o.orderNo)}</strong><br><small class="muted">${ago(o.created)}</small></td>
              <td>${esc(o.name)}<br><small class="muted">${o.itemCount} item${o.itemCount === 1 ? '' : 's'}</small></td>
              <td>${statusPill(o.status)}</td><td class="num">${peso(o.total)}</td></tr>`).join('')}
          </tbody></table></div>` : '<div class="empty"><h3>No orders yet</h3><p>Orders from the storefront appear here automatically.</p></div>'}
        </section>
        <section class="panel">
          <div class="panel-head"><div><h2>Most wanted cards</h2><p>In shoppers’ carts and wishlists (30 days)</p></div><a class="btn sm" href="#wants">Details</a></div>
          ${s.mostWanted.length ? `<div class="panel-body" style="padding:4px 16px">${s.mostWanted.map(p => `
            <div class="cell-card" style="padding:8px 0;border-bottom:1px solid #f0f1f5">${thumb(p, 'sm')}
              <div style="flex:1;min-width:0"><strong>${esc(p.name)}</strong><small>${meta(p)}</small></div>
              ${demandHTML(p)}</div>`).join('')}</div>`
            : '<div class="empty"><h3>Nothing yet</h3><p>When shoppers add cards to their cart or wishlist, they show up here.</p></div>'}
        </section>
      </div>`;
  }
  function demandHTML(p) {
    return `<span class="demand">
      <span class="${p.cartQty ? '' : 'zero'}" title="${p.carts} cart(s), ${p.cartQty} copies">${icon('cart')}${p.cartQty}</span>
      <span class="${p.wishes ? '' : 'zero'}" title="Wishlisted ${p.wishes} time(s)">${icon('heart')}${p.wishes}</span></span>`;
  }
  async function importCatalog(withProducts) {
    if (withProducts && !confirm(`Import ${D.LISTINGS.length} sample listings? You can edit or delete them afterwards.`)) return;
    const body = { sets: D.SETS };
    if (withProducts) {
      body.products = D.LISTINGS.map(l => ({ name: l.name, set: l.set, number: l.number, rarity: l.rarity, cardType: l.cardType, energy: l.energy,
        condition: l.condition || '', printing: l.printing || '', price: l.price, stock: l.stock }));
    }
    const r = await api('admin.php?action=import', { body });
    toast(`Imported ${r.sets} sets${withProducts ? ` and ${r.products} listings` : ''}.`);
    products = sets = null;
    route();
  }

  // ================= ORDERS =================
  const orderFilter = { status: 'open', q: '' };
  async function renderOrders() {
    view().innerHTML = `
      <div class="tabs" id="orderTabs"></div>
      <div class="toolbar"><label class="search">${icon('search')}<input id="orderSearch" type="search" placeholder="Search order no., name, email, mobile" value="${esc(orderFilter.q)}"></label></div>
      <section class="panel"><div id="ordersTable"><div class="loading">Loading…</div></div></section>`;
    $('#orderSearch').addEventListener('input', debounce(e => { orderFilter.q = e.target.value.trim(); loadOrders(); }, 250));
    await loadOrders();
  }
  async function loadOrders() {
    const r = await api(`admin.php?action=orders&status=${encodeURIComponent(orderFilter.status)}&q=${encodeURIComponent(orderFilter.q)}`);
    const c = r.counts;
    const open = (c.pending || 0) + (c.paid || 0) + (c.packed || 0);
    const all = Object.values(c).reduce((a, b) => a + b, 0);
    const tabs = [['open', 'To process', open], ...Object.keys(STATUS).map(k => [k, STATUS[k], c[k] || 0]), ['all', 'All', all]];
    const tabsEl = $('#orderTabs'); if (!tabsEl) return;
    tabsEl.innerHTML = tabs.map(([k, l, n]) => `<button data-action="order-tab" data-status="${k}" aria-pressed="${orderFilter.status === k}">${l}<span class="n">${n}</span></button>`).join('');
    $('#ordersTable').innerHTML = r.orders.length ? `<div class="table-wrap"><table class="t">
      <thead><tr><th>Order</th><th>Date</th><th>Customer</th><th>Items</th><th>Payment</th><th>Status</th><th class="num">Total</th></tr></thead>
      <tbody>${r.orders.map(o => `<tr class="click" data-action="open-order" data-id="${o.id}">
        <td><strong>${esc(o.orderNo)}</strong></td>
        <td>${fmtDate(o.created)}<br><small class="muted">${ago(o.created)}</small></td>
        <td>${esc(o.name)}<br><small class="muted">${esc(o.phone)}</small></td>
        <td>${o.itemCount}</td><td>${esc(o.payment)}</td><td>${statusPill(o.status)}</td>
        <td class="num"><strong>${peso(o.total)}</strong></td></tr>`).join('')}</tbody></table></div>`
      : `<div class="empty"><h3>No orders here</h3><p>${orderFilter.q ? 'Try a different search.' : 'New orders from the store appear automatically.'}</p></div>`;
  }

  async function openOrder(id) {
    const { order: o } = await api('admin.php?action=order&id=' + id);
    const next = NEXT[o.status];
    openModal(`Order ${o.orderNo}`, `
      <div class="order-grid">
        <div class="stack">
          <div>${statusPill(o.status)} <span class="muted" style="font-size:13px">Placed ${fmtDate(o.created)}</span></div>
          <dl class="kv">
            <dt>Customer</dt><dd><strong>${esc(o.name)}</strong>${o.userId ? ' <span class="tag">Account</span>' : ' <span class="tag">Guest</span>'}</dd>
            <dt>Email</dt><dd><a href="mailto:${esc(o.email)}">${esc(o.email)}</a></dd>
            <dt>Mobile</dt><dd><a href="tel:${esc(o.phone)}">${esc(o.phone)}</a></dd>
            <dt>Ship to</dt><dd>${esc(o.address)}, ${esc(o.city)}, ${esc(o.province)} ${esc(o.zip)}</dd>
            <dt>Delivery</dt><dd>${esc(o.delivery)}</dd>
            <dt>Payment</dt><dd>${esc(o.payment)}</dd>
            ${o.notes ? `<dt>Notes</dt><dd>${esc(o.notes)}</dd>` : ''}
          </dl>
          <div>
            <h3 style="font-size:14px;margin-bottom:4px">Cards to pick (${o.items.reduce((a, i) => a + i.qty, 0)})</h3>
            <div class="items">${o.items.map(i => `<div class="ln">${thumb({ image: i.image, name: i.name, energy: 'Colorless' }, 'sm')}
              <div class="nm"><strong>${i.qty} × ${esc(i.name)}</strong><small>${esc(i.meta)}</small></div><span class="num">${peso(i.price * i.qty)}</span></div>`).join('')}</div>
            <div class="totals"><div><span>Subtotal</span><span>${peso(o.subtotal)}</span></div>
              <div><span>LBC shipping</span><span>${o.shipping ? peso(o.shipping) : 'FREE'}</span></div>
              <div class="grand"><span>Total</span><span>${peso(o.total)}</span></div></div>
          </div>
        </div>
        <div class="stack">
          <form class="box form" id="statusForm" data-id="${o.id}">
            <h3>Update order</h3>
            ${o.status !== 'cancelled' ? `<div class="quick">
              ${next ? `<button type="button" class="btn primary sm" data-action="quick-status" data-status="${next}">Mark as ${STATUS[next]}</button>` : ''}
            </div>` : '<p class="muted" style="margin:0;font-size:13px">This order was cancelled and its cards were returned to stock.</p>'}
            <label class="field">Status<select name="status" ${o.status === 'cancelled' ? 'disabled' : ''}>
              ${Object.keys(STATUS).map(k => `<option value="${k}" ${k === o.status ? 'selected' : ''}>${STATUS[k]}</option>`).join('')}</select></label>
            <label class="field">LBC tracking number<input name="lbcTracking" value="${esc(o.lbcTracking)}" placeholder="From the LBC receipt / waybill. The customer sees it in their account"></label>
            <label class="field">Note for the timeline (optional)<input name="note" maxlength="255" placeholder="e.g. GCash ref 1234567"></label>
            <p class="error" id="statusError"></p>
            <button class="btn primary" type="submit" ${o.status === 'cancelled' ? 'disabled' : ''}>Save changes</button>
            <p class="muted" style="margin:0;font-size:12px">Setting the status to Cancelled puts the cards back in stock.</p>
          </form>
          <div class="box"><h3>Timeline</h3><ul class="timeline">${o.events.slice().reverse().map(e => `<li><strong>${STATUS[e.status] || esc(e.status)}</strong>${e.note ? ` — ${esc(e.note)}` : ''}<small>${fmtDate(e.at)}</small></li>`).join('')}</ul></div>
        </div>
      </div>`);
  }
  async function saveStatus(form, overrideStatus) {
    const fd = new FormData(form);
    const status = overrideStatus || fd.get('status');
    if (status === 'cancelled' && !confirm('Cancel this order and return its cards to stock?')) return;
    if (status === 'shipped' && !String(fd.get('lbcTracking') || '').trim() && !confirm('No LBC tracking number entered. Mark as shipped anyway?')) return;
    const id = +form.dataset.id;
    try {
      await api('admin.php?action=order_status', { body: { id, status, lbcTracking: fd.get('lbcTracking') || '', note: fd.get('note') || '' } });
      toast(`Order updated: ${STATUS[status]}`);
      await openOrder(id);
      if (current === 'orders') loadOrders();
      if (current === 'overview') renderOverview();
      api('admin.php?action=stats').then(updateBadges).catch(() => {});
      products = null;
    } catch (e) { $('#statusError').textContent = e.message; }
  }

  // ================= PRODUCTS =================
  const prodFilter = { q: '', set: '', kind: '', stock: '' };
  async function renderProducts() {
    $('#topActions').innerHTML = `<button class="btn" data-action="tcg-bulk" title="Find official pictures and illustrators on TCGdex for cards missing them">${icon('image')}Get pictures &amp; illustrators</button>
      <button class="btn primary" data-action="new-product">${icon('plus')}Add card</button>`;
    await Promise.all([products ? null : loadProducts(), sets ? null : loadSets()]);
    view().innerHTML = `
      <div class="toolbar">
        <label class="search">${icon('search')}<input id="prodSearch" type="search" placeholder="Search name, set, number…" value="${esc(prodFilter.q)}"></label>
        <select id="prodSet" aria-label="Filter by set"><option value="">All sets</option>${sets.map(s => `<option value="${esc(s.id)}" ${prodFilter.set === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
        <select id="prodKind" aria-label="Filter by kind">
          <option value="">Singles &amp; sealed</option><option value="single" ${prodFilter.kind === 'single' ? 'selected' : ''}>Singles</option><option value="sealed" ${prodFilter.kind === 'sealed' ? 'selected' : ''}>Sealed</option></select>
        <select id="prodStock" aria-label="Filter by stock">
          <option value="">Any stock</option><option value="low" ${prodFilter.stock === 'low' ? 'selected' : ''}>Low stock (≤2)</option>
          <option value="out" ${prodFilter.stock === 'out' ? 'selected' : ''}>Out of stock</option><option value="hidden" ${prodFilter.stock === 'hidden' ? 'selected' : ''}>Hidden from store</option>
          <option value="nophoto" ${prodFilter.stock === 'nophoto' ? 'selected' : ''}>No photo</option><option value="wanted" ${prodFilter.stock === 'wanted' ? 'selected' : ''}>Wanted by shoppers</option></select>
        <span class="muted" id="prodCount" style="margin-left:auto;font-size:13px"></span>
      </div>
      <section class="panel" id="prodTable"></section>`;
    $('#prodSearch').addEventListener('input', debounce(e => { prodFilter.q = e.target.value.trim().toLowerCase(); drawProducts(); }, 150));
    $('#prodSet').addEventListener('change', e => { prodFilter.set = e.target.value; drawProducts(); });
    $('#prodKind').addEventListener('change', e => { prodFilter.kind = e.target.value; drawProducts(); });
    $('#prodStock').addEventListener('change', e => { prodFilter.stock = e.target.value; drawProducts(); });
    drawProducts();
  }
  function drawProducts() {
    const f = prodFilter;
    const list = products.filter(p => {
      if (f.q && !`${p.name} ${p.setName} ${p.setCode} ${p.number} ${p.rarity} ${p.printing || ''} ${p.condition || ''} ${p.illustrator || ''}`.toLowerCase().includes(f.q)) return false;
      if (f.set && p.set !== f.set) return false;
      if (f.kind === 'single' && isSealed(p)) return false;
      if (f.kind === 'sealed' && !isSealed(p)) return false;
      if (f.stock === 'low' && !(p.stock <= 2 && p.stock > 0)) return false;
      if (f.stock === 'out' && p.stock > 0) return false;
      if (f.stock === 'hidden' && p.active) return false;
      if (f.stock === 'nophoto' && p.image) return false;
      if (f.stock === 'wanted' && !(p.cartQty || p.wishes)) return false;
      return true;
    });
    if (f.stock === 'wanted') list.sort((a, b) => (b.cartQty + b.wishes) - (a.cartQty + a.wishes));
    $('#prodCount').textContent = `${list.length} of ${products.length} listings`;
    const shown = list.slice(0, 300);
    $('#prodTable').innerHTML = !products.length
      ? `<div class="empty"><h3>No cards yet</h3><p>Add your first card with a photo, or import the sample catalog from the Overview page.</p>
          <button class="btn primary" data-action="new-product">${icon('plus')}Add card</button></div>`
      : !list.length ? '<div class="empty"><h3>No matching products</h3></div>'
      : `<div class="table-wrap"><table class="t">
        <thead><tr><th>Card</th><th>Condition / Printing</th><th class="num">Price (₱)</th><th class="num">Stock</th><th>Wanted</th><th>Visible</th><th></th></tr></thead>
        <tbody>${shown.map(p => `<tr data-id="${p.id}" class="${p.active ? '' : 'hidden-row'}">
          <td><div class="cell-card">${thumb(p)}<div><strong>${esc(p.name)}</strong><small>${esc(p.setName)} · ${esc(p.setCode)} ${esc(p.number)}</small><br><small>${esc(p.rarity)}${p.illustrator ? ` · Illus. ${esc(p.illustrator)}` : ''}</small></div></div></td>
          <td>${isSealed(p) ? '<span class="tag">Sealed</span>' : `<span class="tag">${esc(p.condition)}</span>${esc(p.printing)}`}</td>
          <td class="num"><input class="inline-num" type="number" min="0" step="0.01" data-field="price" value="${p.price}" aria-label="Price"></td>
          <td class="num"><input class="inline-num stock ${p.stock === 0 ? 'zero' : p.stock <= 2 ? 'low' : ''}" type="number" min="0" step="1" data-field="stock" value="${p.stock}" aria-label="Stock"></td>
          <td>${demandHTML(p)}${(p.cartQty > p.stock) ? `<br><span class="flag">${icon('alert')}Wanted > stock</span>` : ''}</td>
          <td><label class="switch" title="Show in store"><input type="checkbox" data-field="active" ${p.active ? 'checked' : ''} aria-label="Visible in store"><span></span></label></td>
          <td><div class="row-actions">
            <button class="icon-btn" data-action="edit-product" data-id="${p.id}" title="Edit" aria-label="Edit">${icon('edit')}</button>
            <button class="icon-btn" data-action="dup-product" data-id="${p.id}" title="Duplicate (e.g. another condition)" aria-label="Duplicate">${icon('copy')}</button>
            <button class="icon-btn danger" data-action="delete-product" data-id="${p.id}" title="Delete" aria-label="Delete">${icon('trash')}</button>
          </div></td></tr>`).join('')}</tbody></table></div>
        ${list.length > shown.length ? `<p class="muted" style="padding:10px 16px;margin:0;font-size:13px">Showing first ${shown.length}. Use search or filters to narrow down.</p>` : ''}`;
  }
  // Inline edits (price / stock / visibility)
  document.addEventListener('change', async e => {
    const t = e.target;
    if (!t.matches('#prodTable [data-field]')) return;
    const id = +t.closest('tr').dataset.id;
    const p = products.find(x => x.id === id);
    const field = t.dataset.field;
    const value = field === 'active' ? t.checked : Number(t.value);
    if (field !== 'active' && (!Number.isFinite(value) || value < 0)) { toast('Please enter a valid number.', { err: true }); t.value = p[field]; return; }
    try {
      await api('admin.php?action=product_quick', { body: { id, [field]: field === 'stock' ? Math.floor(value) : value } });
      p[field] = field === 'stock' ? Math.floor(value) : value;
      if (field === 'stock') t.className = `inline-num stock ${p.stock === 0 ? 'zero' : p.stock <= 2 ? 'low' : ''}`;
      if (field === 'active') t.closest('tr').classList.toggle('hidden-row', !value);
      toast(`${p.name}: ${field === 'active' ? (value ? 'visible in store' : 'hidden from store') : field + ' updated'}`);
    } catch (err) { toast(err.message, { err: true }); t.value = p[field]; }
  });

  async function openProductForm(p = null, { duplicate = false } = {}) {
    if (!sets) await loadSets();
    if (!products) await loadProducts();
    const editing = p && !duplicate;
    const v = p || { active: true, cardType: 'Pokémon', energy: 'Colorless', condition: 'NM', printing: 'Holofoil', rarity: 'Common', stock: 1 };
    const names = [...new Set(products.map(x => x.name))].sort();
    const artists = [...new Set(products.map(x => x.illustrator).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const opt = (list, sel) => list.map(x => `<option ${x === sel ? 'selected' : ''}>${esc(x)}</option>`).join('');
    const remote = /^https:\/\//.test(v.image || '');
    const pickerOpen = !editing && !duplicate;
    openModal(editing ? `Edit ${p.name}` : duplicate ? `Duplicate ${p.name}` : 'Add a card', `
      <form class="product-form" id="productForm" novalidate data-id="${editing ? p.id : ''}"
        data-copy-image="${duplicate && v.image && !remote ? esc(v.image) : ''}" data-image-url="${duplicate && remote ? esc(v.image) : ''}">
        <div class="tcg-picker" id="tcgPicker">
          <div class="tcg-head">
            <strong>Find the card on TCGdex</strong>
            <span class="muted">Fills in the picture, set, number, rarity and type for you</span>
            <button type="button" class="link" data-action="tcg-toggle" id="tcgToggle">${pickerOpen ? 'Hide' : 'Search TCGdex'}</button>
          </div>
          <div id="tcgBody" ${pickerOpen ? '' : 'hidden'}>
            <div class="tcg-bar">
              <label class="search">${icon('search')}<input id="tcgQ" type="search" placeholder="Card name or TCGdex ID, e.g. Pikachu ex or sv08-238" autocomplete="off" ${pickerOpen ? 'autofocus' : ''} value="${esc(editing || duplicate ? v.name : '')}"></label>
              <select id="tcgSet" aria-label="TCGdex set"><option value="">All sets</option></select>
              <button type="button" class="btn" data-action="tcg-search">Search</button>
            </div>
            <div class="tcg-results" id="tcgResults"><p class="muted tcg-msg">Type a card name to search ${'21,000+'} official cards.</p></div>
          </div>
          <div class="tcg-picked" id="tcgPicked" hidden></div>
        </div>
        <div>
          <label class="drop" id="drop">
            ${v.image ? `<img src="${esc(imgSrc(v.image))}" alt="Card photo" id="dropImg">` : ''}
            <span id="dropHint" ${v.image ? 'hidden' : ''}>${icon('image')}<strong>Add a photo</strong><br>Click or drag an image here<br><small>JPG, PNG or WEBP · max 5 MB</small></span>
            <input type="file" name="image" id="imageInput" accept="image/jpeg,image/png,image/webp,image/gif" aria-label="Card photo">
          </label>
          <div class="drop-actions"><button type="button" class="btn sm" id="removeImage" data-action="remove-image" ${v.image ? '' : 'hidden'}>${icon('trash')}Remove photo</button></div>
          <p class="muted" style="font-size:12px;text-align:center;margin:8px 0 0">Tip: photograph the actual card you’re selling so buyers can check its condition.</p>
        </div>
        <div class="form">
          <div class="form-grid">
            <label class="field full">Card name<input name="name" required list="cardNames" value="${esc(v.name || '')}" placeholder="e.g. Pikachu ex" ${pickerOpen ? '' : 'autofocus'}></label>
            <datalist id="cardNames">${names.map(n => `<option value="${esc(n)}">`).join('')}</datalist>
            <label class="field">Card type<select name="cardType" id="fType">${opt(D.CARD_TYPES, v.cardType)}</select></label>
            <label class="field">Set<select name="set" id="fSet" required>
              <option value="">Choose a set…</option>${sets.map(s => `<option value="${esc(s.id)}" ${s.id === v.set ? 'selected' : ''}>${esc(s.name)} (${esc(s.code)})</option>`).join('')}</select>
              <button type="button" class="link" data-action="toggle-new-set" style="font-size:12px;align-self:flex-start">+ Set not listed?</button></label>
            <div class="field full box" id="newSetBox" hidden>
              <strong style="color:var(--ink)">New set</strong>
              <div class="form-grid">
                <label class="field">Set name<input id="nsName" placeholder="e.g. Mega Evolution"></label>
                <label class="field">Set code<input id="nsCode" placeholder="e.g. MEG" maxlength="12"></label>
                <label class="field">Release date<input id="nsDate" type="date"></label>
                <label class="field">Cards in set<input id="nsTotal" type="number" min="0" placeholder="e.g. 188"></label>
              </div>
              <button type="button" class="btn sm" data-action="create-set" style="align-self:flex-start">Add set</button>
            </div>
            <label class="field single-only">Collector number<input name="number" value="${esc(v.number || '')}" placeholder="e.g. 057"></label>
            <label class="field single-only">Rarity<select name="rarity">${opt(D.RARITY_ORDER.filter(r => r !== 'Sealed Product'), v.rarity)}</select></label>
            <label class="field single-only">Condition<select name="condition">${D.CONDITIONS.map(c => `<option value="${c.id}" ${c.id === v.condition ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}</select></label>
            <label class="field single-only">Printing<select name="printing">${opt(D.PRINTINGS, v.printing)}</select></label>
            <label class="field single-only">Pokémon type <span class="hint">Used for the color when there’s no photo</span><select name="energy">${opt(['Grass', 'Fire', 'Water', 'Lightning', 'Psychic', 'Fighting', 'Darkness', 'Metal', 'Dragon', 'Colorless', 'Trainer'], v.energy)}</select></label>
            <label class="field single-only">Illustrator <span class="hint">Card artist, filled in from TCGdex</span><input name="illustrator" list="artistNames" value="${esc(v.illustrator || '')}" maxlength="120" placeholder="e.g. Mitsuhiro Arita"></label>
            <datalist id="artistNames">${artists.map(n => `<option value="${esc(n)}">`).join('')}</datalist>
            <label class="field sealed-only">Product label <span class="hint">e.g. ETB, BOX, PACK</span><input name="sealedNumber" value="${esc(isSealed(v) ? v.number : '')}" maxlength="20"></label>
            <label class="field">Price<span class="prefix"><span>₱</span><input name="price" type="number" min="0" step="0.01" required value="${v.price ?? ''}"></span>
              <span class="hint" id="tcgPrices"></span></label>
            <label class="field">Stock<input name="stock" type="number" min="0" step="1" required value="${v.stock ?? 1}"></label>
            <label class="field full">Description / condition notes <span class="hint">Optional, shown to buyers</span><textarea name="description" maxlength="2000">${esc(v.description || '')}</textarea></label>
            <label class="chk full"><input type="checkbox" name="active" value="1" ${v.active ? 'checked' : ''}> Visible in the store</label>
          </div>
          <p class="error" id="productError" role="alert"></p>
          <div class="form-actions">
            <button type="button" class="btn" data-action="close-modal">Cancel</button>
            ${editing ? '' : '<button type="submit" class="btn" name="again" value="1">Save &amp; add another</button>'}
            <button type="submit" class="btn primary">${editing ? 'Save changes' : 'Add card'}</button>
          </div>
        </div>
      </form>`);
    const form = $('#productForm');
    const syncType = () => {
      const sealed = $('#fType').value === 'Sealed Product';
      $$('.single-only', form).forEach(x => x.hidden = sealed);
      $$('.sealed-only', form).forEach(x => x.hidden = !sealed);
    };
    $('#fType').addEventListener('change', syncType); syncType();
    const input = $('#imageInput'), drop = $('#drop');
    input.addEventListener('change', () => {
      const file = input.files[0]; if (!file) return;
      if (file.size > 5 * 1024 * 1024) { toast('Image must be 5 MB or smaller.', { err: true }); input.value = ''; return; }
      let img = $('#dropImg');
      if (!img) { img = document.createElement('img'); img.id = 'dropImg'; img.alt = 'Card photo'; drop.prepend(img); }
      img.src = URL.createObjectURL(file);
      $('#dropHint').hidden = true; $('#removeImage').hidden = false;
      form.dataset.removeImage = ''; form.dataset.copyImage = ''; form.dataset.imageUrl = '';
    });
    // TCGdex search: Enter searches instead of submitting the product form; typing searches after a pause.
    const q = $('#tcgQ');
    q.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); tcgSearch(); } });
    q.addEventListener('input', debounce(() => { if (q.value.trim().length >= 3) tcgSearch(); }, 450));
    $('#tcgSet').addEventListener('change', tcgSearch);
    TCGdex.sets().then(list => {
      const sel = $('#tcgSet'); if (!sel) return;
      sel.insertAdjacentHTML('beforeend', list.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join(''));
    }).catch(() => {});
    if (pickerOpen === false && (editing || duplicate) && !v.image) { /* offer search for cards without a picture */
      $('#tcgBody').hidden = false; $('#tcgToggle').textContent = 'Hide';
    }
    if (!$('#tcgBody').hidden && q.value.trim()) tcgSearch();
    ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, () => drop.classList.add('over')));
    ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, () => drop.classList.remove('over')));
  }

  // ---------- TCGdex picker ----------
  let tcgSeq = 0;
  async function tcgSearch() {
    const q = $('#tcgQ')?.value.trim() || '', setId = $('#tcgSet')?.value || '';
    const box = $('#tcgResults'); if (!box) return;
    if (!setId && q.length < 2) { box.innerHTML = '<p class="muted tcg-msg">Type at least 2 letters, or choose a set.</p>'; return; }
    const seq = ++tcgSeq;
    box.innerHTML = '<p class="muted tcg-msg">Searching TCGdex…</p>';
    try {
      const results = await TCGdex.search(q, setId);
      if (seq !== tcgSeq) return;
      const shown = results.slice(0, 120);
      box.innerHTML = shown.length ? `<div class="tcg-grid">${shown.map(c => `
        <button type="button" class="tcg-card" data-action="tcg-pick" data-tcg="${esc(c.id)}" title="${esc(c.name)} — ${esc(c.setName)} ${esc(c.localId)}">
          ${c.image ? `<img src="${esc(TCGdex.image(c.image, 'low'))}" alt="" loading="lazy">` : '<span class="tcg-noimg">No picture</span>'}
          <strong>${esc(c.name)}</strong><small>${esc(c.setName)} · ${esc(c.localId)}</small></button>`).join('')}</div>
        ${results.length > shown.length ? `<p class="muted tcg-msg">Showing ${shown.length} of ${results.length}. Pick a set to narrow it down.</p>` : ''}`
        : '<p class="muted tcg-msg">No cards found. Try a shorter name or another set.</p>';
    } catch (e) {
      if (seq === tcgSeq) box.innerHTML = `<p class="error tcg-msg">${esc(e.message)}</p>`;
    }
  }

  async function tcgPick(id, btn) {
    const form = $('#productForm'); if (!form) return;
    btn?.classList.add('loading');
    try {
      const c = await TCGdex.card(id);
      const s = await TCGdex.set(c.set.id);
      const info = TCGdex.toProduct({ ...c, set: { ...c.set, name: s.name } });
      // Match (or create) the set in the shop
      if (!sets) await loadSets();
      let local = TCGdex.matchLocalSet(sets, s);
      if (!local) {
        const ns = TCGdex.setForShop(s);
        const r = await api('admin.php?action=set_save', { body: ns });
        await loadSets();
        local = sets.find(x => x.id === r.id);
        toast(`Added set ${s.name} to your shop`);
      }
      const sel = $('#fSet');
      sel.innerHTML = '<option value="">Choose a set…</option>' + sets.map(x => `<option value="${esc(x.id)}">${esc(x.name)} (${esc(x.code)})</option>`).join('');
      sel.value = local.id;
      // Fill fields
      const f = form.elements;
      f.name.value = info.name;
      f.cardType.value = info.cardType; f.cardType.dispatchEvent(new Event('change'));
      f.number.value = info.number;
      if ([...f.rarity.options].some(o => o.value === info.rarity)) f.rarity.value = info.rarity;
      f.energy.value = info.energy;
      f.illustrator.value = info.illustrator || '';
      if (info.printings.length && !info.printings.includes(f.printing.value)) f.printing.value = info.printings[0];
      // Picture (unless the admin uploaded their own photo)
      if (info.imageUrl && !$('#imageInput').files.length) {
        let img = $('#dropImg');
        if (!img) { img = document.createElement('img'); img.id = 'dropImg'; img.alt = 'Card photo'; $('#drop').prepend(img); }
        img.src = info.imageUrl;
        $('#dropHint').hidden = true; $('#removeImage').hidden = false;
        form.dataset.imageUrl = info.imageUrl; form.dataset.removeImage = ''; form.dataset.copyImage = '';
      } else if (!info.imageUrl) {
        toast('TCGdex has no picture for this card. You can upload your own photo.', { err: true });
      }
      $('#tcgPrices').innerHTML = info.prices.length
        ? 'Market reference: ' + info.prices.slice(0, 3).map(p => `${p.src} ${p.label !== 'trend' ? esc(p.label) + ' ' : ''}${p.unit === 'USD' ? '$' : '€'}${p.value.toFixed(2)}`).join(' · ')
        : '';
      $('#tcgPicked').hidden = false;
      $('#tcgPicked').innerHTML = `${icon('check')}<span><strong>${esc(c.name)}</strong> · ${esc(s.name)} ${esc(c.localId)}${c.rarity ? ' · ' + esc(c.rarity) : ''}
        ${info.printings.length ? `<br><small>Printings for this card: ${info.printings.map(esc).join(', ')}</small>` : ''}</span>
        <button type="button" class="link" data-action="tcg-toggle">Change</button>`;
      $('#tcgBody').hidden = true; $('#tcgToggle').hidden = true;
      f.condition.focus();
    } catch (e) {
      toast(e.message, { err: true });
    } finally { btn?.classList.remove('loading'); }
  }

  // ---------- Bulk: attach TCGdex pictures to existing products ----------
  async function tcgBulkImages() {
    if (!products) await loadProducts();
    if (!sets) await loadSets();
    const todo = products.filter(p => (!p.image || !p.illustrator) && !isSealed(p));
    if (!todo.length) { toast('Every card already has a picture and illustrator.'); return; }
    if (!confirm(`Look up pictures and illustrators on TCGdex for ${todo.length} card listing${todo.length === 1 ? '' : 's'} missing them?\n\nCards are matched by set, collector number and name.`)) return;
    openModal('Getting card pictures', '<p id="bulkStatus">Loading TCGdex sets…</p><div class="meter-bar"><i id="bulkBar"></i></div>', { narrow: true });
    const status = t => { const el = $('#bulkStatus'); if (el) el.textContent = t; };
    try {
      const tcgSets = await TCGdex.sets();
      const bySet = {};
      todo.forEach(p => (bySet[p.set] ||= []).push(p));
      const items = [], noSet = [], noMatch = [];
      const entries = Object.entries(bySet);
      for (let i = 0; i < entries.length; i++) {
        const [setId, list] = entries[i];
        const local = sets.find(s => s.id === setId);
        status(`Checking ${local?.name || setId} (${i + 1} of ${entries.length})…`);
        $('#bulkBar') && ($('#bulkBar').style.width = `${Math.round((i / entries.length) * 100)}%`);
        const tcg = tcgSets.find(t => t.id === setId) || tcgSets.find(t => TCGdex.norm(t.name) === TCGdex.norm(local?.name));
        if (!tcg) { noSet.push(local?.name || setId); continue; }
        let full;
        try { full = await TCGdex.set(tcg.id); } catch { noSet.push(local?.name || setId); continue; }
        const byNum = new Map((full.cards || []).map(c => [TCGdex.numKey(c.localId), c]));
        for (const p of list) {
          const c = byNum.get(TCGdex.numKey(p.number));
          // Only accept when the name matches too, so a wrong number never gets the wrong picture.
          if (c && TCGdex.norm(c.name) === TCGdex.norm(p.name)) items.push({ id: p.id, tcgId: c.id, imageUrl: !p.image && c.image ? TCGdex.image(c.image, 'high') : '', needArtist: !p.illustrator });
          else noMatch.push(p);
        }
      }
      // Illustrator is only in the full card details: fetch those (a few at a time) for matched cards.
      const need = [...new Set(items.filter(i => i.needArtist).map(i => i.tcgId))];
      const artistOf = {};
      for (let i = 0; i < need.length; i += 6) {
        status(`Reading illustrators… ${Math.min(i + 6, need.length)} of ${need.length}`);
        $('#bulkBar') && ($('#bulkBar').style.width = `${Math.round((i / need.length) * 100)}%`);
        await Promise.all(need.slice(i, i + 6).map(id => TCGdex.card(id).then(c => { artistOf[id] = c.illustrator || ''; }).catch(() => {})));
      }
      items.forEach(i => { i.illustrator = i.needArtist ? artistOf[i.tcgId] || '' : ''; });
      status('Saving…');
      const r = items.length ? await api('admin.php?action=product_images', { body: { items } }) : { updated: 0, illustrators: 0 };
      await loadProducts();
      if (current === 'products') drawProducts();
      const missNames = [...new Set(noMatch.map(p => `${p.name} (${p.setCode} ${p.number})`))];
      $('#modalBody').innerHTML = `<p><strong>${r.updated}</strong> listing${r.updated === 1 ? '' : 's'} now have an official card picture and <strong>${r.illustrators}</strong> now show their illustrator.</p>
        ${noMatch.length ? `<p class="muted">${noMatch.length} listing${noMatch.length === 1 ? '' : 's'} had no exact match (name and number must match TCGdex). Use “Edit” → Search TCGdex, or upload your own photo:</p>
          <ul class="miss-list">${missNames.slice(0, 40).map(n => `<li>${esc(n)}</li>`).join('')}${missNames.length > 40 ? `<li>…and ${missNames.length - 40} more</li>` : ''}</ul>` : ''}
        ${noSet.length ? `<p class="muted">Sets not found on TCGdex: ${noSet.map(esc).join(', ')}.</p>` : ''}
        <div class="form-actions"><button class="btn primary" data-action="close-modal">Done</button></div>`;
    } catch (e) {
      $('#modalBody').innerHTML = `<p class="error">${esc(e.message)}</p><div class="form-actions"><button class="btn" data-action="close-modal">Close</button></div>`;
    }
  }

  async function submitProduct(form, again) {
    const fd = new FormData(form);
    const err = $('#productError');
    err.textContent = '';
    if (fd.get('cardType') === 'Sealed Product') fd.set('number', fd.get('sealedNumber') || '');
    fd.delete('sealedNumber');
    if (!fd.get('active')) fd.set('active', '0');
    if (form.dataset.id) fd.set('id', form.dataset.id);
    if (form.dataset.removeImage) fd.set('removeImage', '1');
    if (form.dataset.copyImage) fd.set('copyImage', form.dataset.copyImage);
    if (form.dataset.imageUrl) fd.set('imageUrl', form.dataset.imageUrl);
    if (!$('#imageInput').files.length) fd.delete('image');
    if (!String(fd.get('name')).trim()) { err.textContent = 'Card name is required.'; return; }
    if (!fd.get('set')) { err.textContent = 'Please choose a set.'; return; }
    if (fd.get('price') === '') { err.textContent = 'Please enter a price.'; return; }
    const btn = form.querySelector(again ? '[name="again"]' : 'button.primary[type="submit"]');
    await withBusy(btn, async () => {
      try {
        const { product } = await api('admin.php?action=product_save', { form: fd });
        toast(form.dataset.id ? `Saved ${product.name}` : `Added ${product.name} to the store`);
        await loadProducts();
        if (current === 'products') drawProducts();
        if (again) openProductForm({ ...product, image: null, id: null, stock: 1 }, { duplicate: true });
        else closeModal();
      } catch (e) { err.textContent = e.message; }
    });
  }

  // ================= CUSTOMER WANTS =================
  async function renderWants(silent = false) {
    const r = await api('admin.php?action=carts');
    if (current !== 'wants') return;
    const carts = r.visitors.filter(v => v.items.some(i => i.kind === 'cart'));
    const wishOnly = r.visitors.length - carts.length;
    if (!silent) $('#topActions').innerHTML = `<button class="btn" data-action="reload-view">Refresh</button>`;
    view().innerHTML = `
      <p class="muted" style="margin:0 0 14px"><span class="live-dot"></span>Live — updates every ${POLL_MS / 1000} seconds. Shows what shoppers have in their carts and wishlists over the last 30 days, before they check out.</p>
      <section class="panel" style="margin-bottom:18px">
        <div class="panel-head"><div><h2>Most wanted cards</h2><p>Total copies in carts, number of carts, and wishlists</p></div></div>
        ${r.wanted.length ? `<div class="table-wrap"><table class="t"><thead><tr><th>Card</th><th class="num">Price</th><th class="num">Stock</th><th class="num">In carts</th><th class="num">Wishlists</th><th></th></tr></thead><tbody>
          ${r.wanted.map(p => `<tr>
            <td><div class="cell-card">${thumb(p, 'sm')}<div><strong>${esc(p.name)}</strong><small>${meta(p)}</small></div></div></td>
            <td class="num">${peso(p.price)}</td>
            <td class="num">${p.stock}${!p.active ? '<br><small class="muted">hidden</small>' : ''}</td>
            <td class="num"><strong>${p.cartQty}</strong><br><small class="muted">${p.carts} cart${p.carts === 1 ? '' : 's'}</small></td>
            <td class="num">${p.wishes}</td>
            <td>${p.stock === 0 ? `<span class="flag">${icon('alert')}Out of stock</span>` : p.cartQty > p.stock ? `<span class="flag">${icon('alert')}Wanted > stock</span>` : ''}
              <button class="btn sm" data-action="edit-product" data-id="${p.id}">Edit</button></td></tr>`).join('')}
        </tbody></table></div>` : '<div class="empty"><h3>No demand data yet</h3><p>As soon as a shopper adds a card to their cart or wishlist, it appears here.</p></div>'}
      </section>
      <h2 style="font-size:16px;margin:0 0 10px">Live carts <span class="muted" style="font-weight:500;font-size:13px">${carts.length} cart${carts.length === 1 ? '' : 's'}${wishOnly ? ` · ${wishOnly} wishlist-only shopper${wishOnly === 1 ? '' : 's'}` : ''}</span></h2>
      ${r.visitors.length ? `<div class="carts-grid">${r.visitors.map(v => {
        const cart = v.items.filter(i => i.kind === 'cart');
        const wish = v.items.filter(i => i.kind === 'wish');
        const total = cart.reduce((a, i) => a + i.price * i.qty, 0);
        return `<article class="cart-card">
          <header><div><strong>${v.customer ? esc(v.customer.name) : `Guest shopper #${esc(v.id)}`}</strong>
            <small>${v.customer ? `${esc(v.customer.email)}${v.customer.phone ? ' · ' + esc(v.customer.phone) : ''}` : 'Not signed in'}</small></div>
            <small title="${fmtDate(v.updated)}">${ago(v.updated)}</small></header>
          <div class="lines">
            ${cart.length ? `<div class="sec">${icon('cart')}Cart</div>${cart.map(i => `<div class="ln">${thumb(i, 'sm')}<div class="nm"><strong>${i.qty} × ${esc(i.name)}</strong><small>${meta(i)}${i.qty > i.stock ? ` · <span style="color:var(--red)">only ${i.stock} in stock</span>` : ''}</small></div><span>${peso(i.price * i.qty)}</span></div>`).join('')}` : ''}
            ${wish.length ? `<div class="sec">${icon('heart')}Wishlist</div>${wish.map(i => `<div class="ln">${thumb(i, 'sm')}<div class="nm">${esc(i.name)}<small>${meta(i)} · ${i.stock ? `${i.stock} in stock` : '<span style="color:var(--red)">out of stock</span>'}</small></div><span>${peso(i.price)}</span></div>`).join('')}` : ''}
          </div>
          ${cart.length ? `<footer><span>Cart total</span><span>${peso(total)}</span></footer>` : ''}
        </article>`;
      }).join('')}</div>` : '<div class="panel"><div class="empty"><h3>No active carts</h3><p>Open the storefront in another tab and add a card to see it appear here.</p></div></div>'}`;
  }

  // ================= PREORDERS =================
  // pending → (admin prices it) invoiced → (customer pays) payment_submitted → (admin confirms) paid
  //   → (admin enters the LBC tracking number) shipped → completed
  const PO_STATUS = { pending: 'Needs approval', invoiced: 'Invoice sent', payment_submitted: 'Payment to check', paid: 'Paid', shipped: 'Shipped', completed: 'Completed', declined: 'Declined', cancelled: 'Cancelled' };
  const PO_TABS = [['review', 'To review', ['pending', 'payment_submitted']], ['pending', 'Needs approval', ['pending']], ['invoiced', 'Invoice sent', ['invoiced']],
    ['payment_submitted', 'Payment to check', ['payment_submitted']], ['paid', 'Paid — to ship', ['paid']], ['shipped', 'Shipped', ['shipped']], ['completed', 'Completed', ['completed']],
    ['closed', 'Declined / cancelled', ['declined', 'cancelled']], ['all', 'All', null]];
  let poFilter = 'review', poData = [], poDefaultInstr = '';
  const poPill = st => `<span class="pill po-${st}">${PO_STATUS[st] || esc(st)}</span>`;
  const poSource = link => { try { return new URL(link).hostname.includes('tcgplayer') ? 'TCGplayer' : 'eBay'; } catch { return 'Link'; } };
  const poImg = (img, cls = 'sm') => img ? `<a class="req-pic" href="${esc(imgSrc(img))}" target="_blank" rel="noopener" title="Open full picture">${thumb({ image: img, name: '' }, cls)}</a>` : `<span class="thumb ${cls}"></span>`;

  async function renderPreorders() {
    $('#topActions').innerHTML = `<button class="btn" data-action="reload-view">Refresh</button>`;
    view().innerHTML = `
      <p class="muted" style="margin:0 0 14px">Customers paste <b>TCGplayer</b> or <b>eBay</b> links with the card name and quantity. Open a preorder, check each listing, set your price per card, and click <b>Approve &amp; send invoice</b>. When they pay they enter the reference and their delivery address. Confirm the payment, then order the cards. Customers are told delivery takes about 2–3 weeks after payment.</p>
      <div class="tabs" id="poTabs"></div>
      <section class="panel"><div id="poTable"><div class="loading">Loading…</div></div></section>`;
    await loadPreorders();
  }
  async function loadPreorders() {
    const r = await api('admin.php?action=preorders');
    poData = r.preorders; poDefaultInstr = r.defaultInstructions || '';
    if (current !== 'preorders' || !$('#poTabs')) return;
    $('#poTabs').innerHTML = PO_TABS.map(([k, label, sts]) => `<button data-action="po-tab" data-status="${k}" aria-pressed="${poFilter === k}">${label}<span class="n">${sts ? poData.filter(o => sts.includes(o.status)).length : poData.length}</span></button>`).join('');
    const sts = PO_TABS.find(t => t[0] === poFilter)?.[2];
    const rows = poData.filter(o => !sts || sts.includes(o.status));
    $('#poTable').innerHTML = rows.length ? `<div class="table-wrap"><table class="t">
      <thead><tr><th>Preorder</th><th>Customer</th><th>Cards</th><th>Status</th><th class="num">Total</th></tr></thead>
      <tbody>${rows.map(o => {
        const qty = o.items.reduce((a, i) => a + i.qty, 0);
        return `<tr class="click" data-action="open-preorder" data-id="${o.id}">
        <td><strong>${esc(o.preorderNo)}</strong><br><small class="muted">${fmtDate(o.created)} · ${ago(o.created)}</small></td>
        <td>${esc(o.name)}<br><small class="muted">${esc(o.email)}${o.phone ? ' · ' + esc(o.phone) : ''}</small></td>
        <td><div class="po-thumbs">${o.items.slice(0, 5).map(i => i.image ? `<img src="${esc(imgSrc(i.image, 'low'))}" alt="" loading="lazy">` : '').join('')}</div>
          <small class="muted">${qty} card${qty === 1 ? '' : 's'} · ${o.items.length} line${o.items.length === 1 ? '' : 's'}</small></td>
        <td>${poPill(o.status)}${o.status === 'payment_submitted' ? `<br><small class="muted">${esc(o.paymentMethod)} · ${esc(o.paymentRef)}</small>` : ''}</td>
        <td class="num">${o.total ? `<strong>${peso(o.total)}</strong>` : '<span class="muted">—</span>'}</td></tr>`;
      }).join('')}</tbody></table></div>`
      : `<div class="empty"><h3>${poFilter === 'review' ? 'Nothing to review' : 'No preorders here'}</h3><p>New preorders from the shop appear here automatically.</p></div>`;
  }

  function openPreorder(id) {
    const o = poData.find(x => x.id === +id); if (!o) return;
    const editable = ['pending', 'invoiced'].includes(o.status);
    const due = o.dueDate || new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10);
    const qty = o.items.reduce((a, i) => a + i.qty, 0);
    openModal(`Preorder ${o.preorderNo}`, `
      <form class="order-grid" id="poInvoiceForm" data-id="${o.id}" novalidate>
        <div class="stack">
          <div>${poPill(o.status)} <span class="muted" style="font-size:13px">Sent ${fmtDate(o.created)}</span></div>
          <dl class="kv">
            <dt>Customer</dt><dd><strong>${esc(o.name)}</strong></dd>
            <dt>Email</dt><dd><a href="mailto:${esc(o.email)}">${esc(o.email)}</a></dd>
            ${o.phone ? `<dt>Mobile</dt><dd><a href="tel:${esc(o.phone)}">${esc(o.phone)}</a></dd>` : ''}
            <dt>Deliver to</dt><dd>${o.address ? `<span style="white-space:pre-line">${esc(o.address)}</span>` : '<span class="muted">Given when they pay</span>'}</dd>
            ${o.note ? `<dt>Their note</dt><dd>${esc(o.note)}</dd>` : ''}
            ${o.lbcTracking ? `<dt>LBC tracking</dt><dd><strong class="mono">${esc(o.lbcTracking)}</strong></dd>` : ''}
            ${o.paymentRef ? `<dt>Payment</dt><dd><strong>${esc(o.paymentMethod)}</strong> · ref <strong>${esc(o.paymentRef)}</strong></dd>` : ''}
            ${o.adminNote && !editable ? `<dt>Your note</dt><dd>${esc(o.adminNote)}</dd>` : ''}
          </dl>
          <div>
            <h3 style="font-size:14px;margin-bottom:6px">Cards (${qty})${editable ? ' — set a price for each' : ''}</h3>
            <div class="po-admin-items">${o.items.map(i => `<div class="po-admin-item">
              ${i.link ? `<span class="po-src po-src-${poSource(i.link).toLowerCase()}">${poSource(i.link) === 'TCGplayer' ? 'TCG' : 'eBay'}</span>` : poImg(i.image)}
              <div class="nm"><strong>${i.qty} × ${esc(i.cardName)}</strong>${i.link
                ? `<small><a href="${esc(i.link)}" target="_blank" rel="noopener noreferrer">Open ${poSource(i.link)} listing ↗</a> <span class="muted" title="${esc(i.link)}">${esc(i.link.replace(/^https?:\/\/(www\.)?/, '').slice(0, 48))}${i.link.length > 56 ? '…' : ''}</span></small>`
                : `<small>${esc([i.setName, i.number && '#' + i.number].filter(Boolean).join(' · '))}${i.condition ? ` · <b>${esc(i.condition)}</b>` : ''}</small>`}</div>
              ${editable ? `<label class="po-price"><span>₱ each</span><input name="price_${i.id}" data-po-price="${i.id}" data-qty="${i.qty}" type="number" min="1" step="0.01" inputmode="decimal" required value="${i.unitPrice ?? ''}" placeholder="0.00"></label>`
                : `<span class="num">${i.unitPrice != null ? `${peso(i.unitPrice * i.qty)}<br><small class="muted">${peso(i.unitPrice)} each</small>` : '—'}</span>`}
            </div>`).join('')}</div>
            <div class="totals" id="poTotals"></div>
          </div>
        </div>
        <div class="stack">
          ${editable ? `<div class="box form">
            <h3>${o.status === 'pending' ? 'Approve &amp; send invoice' : 'Update invoice'}</h3>
            <div class="form-grid">
              <label class="field">LBC shipping (₱)<input name="shipping" type="number" min="0" step="0.01" value="${o.status === 'pending' ? 150 : o.shipping}"></label>
              <label class="field">Pay by<input name="dueDate" type="date" value="${esc(due)}"></label>
            </div>
            <label class="field">Payment instructions <span class="hint">Shown on the invoice. Remembered for next time.</span>
              <textarea name="instructions" rows="4" required placeholder="GCash: 0917 123 4567 (Juan D.)&#10;BDO: 0012 3456 7890 (KSD Hobby Shop)">${esc(o.instructions || poDefaultInstr)}</textarea></label>
            <label class="field">Message to the customer <span class="hint">optional</span><textarea name="note" rows="2" maxlength="1000" placeholder="e.g. Price includes the US shipping. Cards arrive about 2–3 weeks after payment.">${esc(o.adminNote)}</textarea></label>
            <p class="hint" style="margin:0">The invoice already tells the customer to enter a delivery address and that delivery takes about 2–3 weeks after payment.</p>
            <p class="error" id="poError"></p>
            <button class="btn primary" type="submit">${icon('check')}${o.status === 'pending' ? 'Approve &amp; send invoice' : 'Save &amp; resend invoice'}</button>
            <button class="btn danger" type="button" data-action="po-status" data-id="${o.id}" data-status="declined">Decline preorder</button>
          </div>` : ''}
          ${o.status === 'payment_submitted' ? `<div class="box form"><h3>Check the payment</h3>
            <p style="margin:0">${esc(o.name)} says they paid <strong>${peso(o.total)}</strong> via <strong>${esc(o.paymentMethod)}</strong>.<br>Reference: <strong class="mono">${esc(o.paymentRef)}</strong></p>
            ${o.address ? `<p style="margin:0;white-space:pre-line"><strong>Deliver to:</strong> ${esc(o.address)}${o.phone ? `\n${esc(o.phone)}` : ''}</p>` : ''}
            <button class="btn primary" type="button" data-action="po-status" data-id="${o.id}" data-status="paid">${icon('check')}Payment received — mark paid</button>
            <button class="btn" type="button" data-action="po-status" data-id="${o.id}" data-status="invoiced">Payment not found — ask again</button>
            <button class="btn danger" type="button" data-action="po-status" data-id="${o.id}" data-status="declined">Decline preorder</button></div>` : ''}
          ${o.status === 'paid' ? `<div class="box form"><h3>Paid ${o.paid ? `<small class="muted">${fmtDate(o.paid)}</small>` : ''}</h3>
            <p class="muted" style="margin:0">${o.requestId ? 'Pack the card and send it by LBC.' : 'Order the cards from the listings above. The customer expects them in about 2–3 weeks.'}
              When you send it, enter the LBC tracking number. The customer sees it in their account and gets a notification.</p>
            <label class="field">LBC tracking number<input id="poTracking" maxlength="40" autocomplete="off" placeholder="From the LBC receipt / waybill"></label>
            <button class="btn primary" type="button" data-action="po-status" data-id="${o.id}" data-status="shipped">${icon('check')}Mark shipped</button>
            <button class="btn" type="button" data-action="po-status" data-id="${o.id}" data-status="completed">Mark completed (picked up)</button></div>` : ''}
          ${o.status === 'shipped' ? `<div class="box form"><h3>Shipped ${o.shipped ? `<small class="muted">${fmtDate(o.shipped)}</small>` : ''}</h3>
            <label class="field">LBC tracking number <span class="hint">Change it if you made a mistake. The customer is notified again.</span>
              <input id="poTracking" maxlength="40" autocomplete="off" value="${esc(o.lbcTracking)}"></label>
            <button class="btn" type="button" data-action="po-status" data-id="${o.id}" data-status="shipped">Save tracking number</button>
            <p class="muted" style="margin:0">When the customer has received the parcel, mark the preorder completed.</p>
            <button class="btn primary" type="button" data-action="po-status" data-id="${o.id}" data-status="completed">${icon('check')}Mark completed</button></div>` : ''}
          ${['completed', 'declined', 'cancelled'].includes(o.status) ? `<div class="box"><h3>${PO_STATUS[o.status]}</h3><p class="muted" style="margin:0">${o.status === 'cancelled' ? 'The customer cancelled this preorder.' : o.status === 'declined' ? 'The customer was told: ' + esc(o.adminNote) : 'Nothing left to do.'}</p></div>` : ''}
          ${o.invoiced ? `<p class="muted" style="font-size:12.5px;margin:0">Invoice sent ${fmtDate(o.invoiced)}${o.dueDate ? ` · due ${esc(o.dueDate)}` : ''}</p>` : ''}
        </div>
      </form>`);
    poTotals();
  }
  function poTotals() {
    const f = $('#poInvoiceForm'), box = $('#poTotals'); if (!f || !box) return;
    const o = poData.find(x => x.id === +f.dataset.id); if (!o) return;
    const inputs = $$('[data-po-price]', f);
    const sub = inputs.length ? inputs.reduce((a, i) => a + (+i.value || 0) * +i.dataset.qty, 0) : o.subtotal;
    const ship = f.elements.shipping ? (+f.elements.shipping.value || 0) : o.shipping;
    box.innerHTML = `<div><span>Subtotal</span><span>${peso(sub)}</span></div><div><span>LBC shipping</span><span>${ship ? peso(ship) : 'FREE'}</span></div>
      <div class="grand"><span>Total</span><span>${peso(sub + ship)}</span></div>`;
  }
  async function sendInvoice(f) {
    const prices = {};
    for (const i of $$('[data-po-price]', f)) prices[i.dataset.poPrice] = i.value;
    if (Object.values(prices).some(v => !(+v > 0))) { $('#poError').textContent = 'Enter a price for every card.'; return; }
    const btn = f.querySelector('button[type="submit"]');
    await withBusy(btn, async () => {
      const r = await api('admin.php?action=preorder_invoice', { body: { id: +f.dataset.id, prices, shipping: f.elements.shipping.value,
        dueDate: f.elements.dueDate.value, instructions: f.elements.instructions.value, note: f.elements.note.value } });
      toast(r.emailed ? `Invoice sent to ${r.preorder.email}` : 'Invoice saved. The customer sees it in the shop (email not sent' + (r.emailError ? ': ' + r.emailError : '') + ').', { err: !r.emailed && !!r.emailError });
      await loadPreorders(); openPreorder(r.preorder.id);
      api('admin.php?action=stats').then(updateBadges).catch(() => {});
    });
  }
  async function setPreorderStatus(id, status) {
    let note = '';
    if (status === 'declined') { note = prompt('Why can’t you fill this preorder? (sent to the customer)') || ''; if (!note.trim()) return; }
    if (status === 'invoiced') { note = prompt('What should the customer check? (sent to them)', 'We couldn’t find a payment with that reference.') || ''; if (!note.trim()) return; }
    if (status === 'paid' && !confirm('Confirm you received this payment?')) return;
    const lbcTracking = ($('#poTracking')?.value || '').trim();
    if (status === 'shipped' && !lbcTracking) { toast('Enter the LBC tracking number first.', { err: true }); $('#poTracking')?.focus(); return; }
    const r = await api('admin.php?action=preorder_status', { body: { id: +id, status, note, lbcTracking } });
    toast({ paid: 'Marked as paid', shipped: 'Marked shipped · the customer can see the tracking number', completed: 'Preorder completed', declined: 'Preorder declined', invoiced: 'Customer asked to check the payment' }[status] + (r.emailed ? ' · customer emailed' : ''));
    await loadPreorders(); openPreorder(r.preorder.id);
    api('admin.php?action=stats').then(updateBadges).catch(() => {});
  }

  document.addEventListener('input', e => {
    if (e.target.closest('#poInvoiceForm') && (e.target.matches('[data-po-price]') || e.target.name === 'shipping')) poTotals();
    if (e.target.closest('#reqInvoiceForm') && ['price', 'qty', 'shipping'].includes(e.target.name)) reqInvTotals();
  });

  // ================= CARD REQUESTS =================
  const REQ_STATUS = { open: 'Looking', found: 'Found', closed: 'Closed' };
  let reqFilter = 'open', reqData = [];
  async function renderRequests() {
    $('#topActions').innerHTML = `<button class="btn" data-action="reload-view">Refresh</button>`;
    view().innerHTML = `
      <p class="muted" style="margin:0 0 14px">Shoppers ask for cards you don’t have (or don’t have enough of) with the <b>Looking for this</b> button. When you find one, click <b>Mark found</b> to put an invoice for it in their account under <b>My preorders</b> (they pay there and enter their delivery address), or just mark it found and contact them yourself. Open requests also show on the shop’s public <b>Wanted</b> board (card and first name only). Marking one Found or Closed takes it off the board.</p>
      <div class="tabs" id="reqTabs"></div>
      <div id="reqTop"></div>
      <section class="panel"><div id="reqTable"><div class="loading">Loading…</div></div></section>`;
    await loadRequests();
  }
  const reqKey = r => r.productId ? 'p' + r.productId : 'n' + (r.cardName + '|' + r.setName).toLowerCase();
  async function loadRequests() {
    const rr = await api('admin.php?action=requests');
    reqData = rr.requests; if (rr.defaultInstructions) poDefaultInstr = rr.defaultInstructions;
    if (current !== 'requests' || !$('#reqTabs')) return;
    const n = k => k === 'all' ? reqData.length : reqData.filter(r => r.status === k).length;
    $('#reqTabs').innerHTML = [...Object.keys(REQ_STATUS), 'all'].map(k =>
      `<button data-action="req-tab" data-status="${k}" aria-pressed="${reqFilter === k}">${k === 'all' ? 'All' : REQ_STATUS[k]}<span class="n">${n(k)}</span></button>`).join('');

    // Most requested (open only): how many shoppers want the same card.
    const groups = new Map();
    for (const r of reqData.filter(r => r.status === 'open')) {
      const g = groups.get(reqKey(r)) || { r, people: 0, copies: 0 };
      g.people++; g.copies += r.qty; groups.set(reqKey(r), g);
    }
    const top = [...groups.values()].filter(g => g.people > 1).sort((a, b) => b.people - a.people || b.copies - a.copies).slice(0, 6);
    $('#reqTop').innerHTML = top.length ? `<div class="req-top"><span class="muted">Most requested:</span>${top.map(g =>
      `<span class="req-chip"><strong>${esc(g.r.cardName)}</strong>${g.r.setName ? ` <small>${esc(g.r.setName)}</small>` : ''} <span class="n">${g.people} people · ${g.copies} cop${g.copies === 1 ? 'y' : 'ies'}</span></span>`).join('')}</div>` : '';

    const rows = reqData.filter(r => reqFilter === 'all' || r.status === reqFilter);
    const wantCount = new Map();
    for (const r of reqData) if (r.status === 'open') wantCount.set(reqKey(r), (wantCount.get(reqKey(r)) || 0) + 1);
    $('#reqTable').innerHTML = rows.length ? `<div class="table-wrap"><table class="t">
      <thead><tr><th>Card</th><th>Wants</th><th>Customer</th><th>Requested</th><th>Status</th><th></th></tr></thead>
      <tbody>${rows.map(r => {
        const L = r.listing;
        const others = (wantCount.get(reqKey(r)) || 0) - (r.status === 'open' ? 1 : 0);
        const isEmail = r.contact.includes('@');
        const subject = encodeURIComponent(`KSD Shop: ${r.cardName}`);
        const body = encodeURIComponent(`Hi ${r.name.split(' ')[0]},\n\nGood news! We found the card you were looking for: ${r.cardName}${r.setName ? ` (${r.setName})` : ''}.\n\n— KSD Shop`);
        return `<tr>
        <td><div class="cell-card">${(() => {
            const img = (L && L.image) || r.requestImage;
            return img ? `<a class="req-pic" href="${esc(imgSrc(img))}" target="_blank" rel="noopener" title="Open full picture">${thumb({ image: img, name: r.cardName }, 'req')}</a>`
              : `<span class="thumb req" style="background:#e4e1d4">${esc(r.cardName.charAt(0))}</span>`;
          })()}
          <div><strong>${esc(r.cardName)}</strong><small>${esc([r.setCode || r.setName, r.number && '#' + r.number].filter(Boolean).join(' '))}${L ? ` · listed, ${L.stock ? `${L.stock} in stock` : '<span style="color:var(--red)">sold out</span>'}` : ' · not listed'}</small>
          ${others > 0 ? `<small class="req-more">+${others} other shopper${others === 1 ? ' wants' : 's want'} this</small>` : ''}</div></div></td>
        <td><strong>${r.qty} ×</strong> ${esc(r.condition || 'Any condition')}<br><small class="muted">${r.maxPrice ? `Budget ${peso(r.maxPrice)} each` : 'No budget given'}</small>
          ${r.note ? `<div class="req-note">“${esc(r.note)}”</div>` : ''}</td>
        <td><strong>${esc(r.name)}</strong><br><small><a href="${isEmail ? `mailto:${esc(r.contact)}?subject=${subject}&body=${body}` : `tel:${esc(r.contact)}`}">${esc(r.contact)}</a></small></td>
        <td>${fmtDate(r.created)}<br><small class="muted">${ago(r.created)}</small></td>
        <td><span class="pill req-${r.status}">${REQ_STATUS[r.status]}</span></td>
        <td><div class="row-actions">
          ${r.invoice ? `<a class="btn sm" href="#preorders" title="${esc(PO_STATUS[r.invoice.status] || r.invoice.status)}">Invoice ${esc(r.invoice.no)} · ${esc(PO_STATUS[r.invoice.status] || r.invoice.status)}</a>` : ''}
          ${r.status === 'open' ? `<button class="btn sm primary" data-action="req-found" data-id="${r.id}">Mark found</button>
            <button class="btn sm" data-action="req-status" data-id="${r.id}" data-status="closed">Close</button>`
            : `<button class="btn sm" data-action="req-status" data-id="${r.id}" data-status="open">Reopen</button>`}
          ${r.productId ? `<button class="icon-btn" data-action="edit-product" data-id="${r.productId}" aria-label="Edit listing" title="Edit listing">${icon('edit')}</button>`
            : `<button class="icon-btn" data-action="req-add" data-id="${r.id}" aria-label="Add this card to the shop" title="Add this card to the shop">${icon('plus')}</button>`}
          <button class="icon-btn danger" data-action="req-delete" data-id="${r.id}" aria-label="Delete request" title="Delete">${icon('trash')}</button></div></td></tr>`;
      }).join('')}</tbody></table></div>`
      : `<div class="empty"><h3>${reqFilter === 'open' ? 'No open requests' : 'Nothing here'}</h3><p>When a shopper taps <b>Looking for this</b> on a sold-out card, or requests a card you don’t list, it shows up here.</p></div>`;
  }

  // "Mark found": the card is available. Send the shopper an invoice (it shows in their shop account under My preorders),
  // or just mark it found when you'll contact them yourself.
  function openFoundInvoice(id) {
    const r = reqData.find(x => x.id === +id); if (!r) return;
    const L = r.listing, isEmail = r.contact.includes('@');
    const due = new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10);
    const img = (L && L.image) || r.requestImage;
    openModal('Card found — send invoice', `
      <form class="form" id="reqInvoiceForm" data-id="${r.id}" novalidate>
        <div class="po-admin-item" style="border:0;padding-top:0">
          ${img ? thumb({ image: img, name: r.cardName }, 'sm') : '<span class="thumb sm"></span>'}
          <div class="nm"><strong>${esc(r.cardName)}</strong><small>${esc([r.setName, r.number && '#' + r.number].filter(Boolean).join(' · '))}
            · wants ${r.qty} × ${esc(r.condition || 'any condition')}${r.maxPrice ? ` · budget ${peso(r.maxPrice)} each` : ''}</small>
            <small>For <b>${esc(r.name)}</b> · ${esc(r.contact)}</small></div>
        </div>
        ${isEmail ? '' : `<p class="hint" style="margin:0">This shopper left a mobile number. The invoice can only go to their shop account if they sent the request while signed in. If not, text them and use <b>Mark found only</b>.</p>`}
        <div class="form-grid">
          <label class="field">Price each (₱)<input name="price" type="number" min="1" step="0.01" inputmode="decimal" required value="${L && L.price ? L.price : ''}" placeholder="0.00"></label>
          <label class="field">Quantity<input name="qty" type="number" min="1" max="20" required value="${Math.min(20, r.qty)}"></label>
          <label class="field">LBC shipping (₱)<input name="shipping" type="number" min="0" step="0.01" value="150"></label>
          <label class="field">Pay by<input name="dueDate" type="date" value="${due}"></label>
        </div>
        <label class="field">Payment instructions <span class="hint">Shown on the invoice. Remembered for next time.</span>
          <textarea name="instructions" rows="4" required placeholder="GCash: 0917 123 4567 (Juan D.)&#10;BDO: 0012 3456 7890 (KSD Hobby Shop)">${esc(poDefaultInstr)}</textarea></label>
        <label class="field">Message to the customer <span class="hint">optional</span><textarea name="note" rows="2" maxlength="1000" placeholder="e.g. Near mint, Japanese version. We’ll hold it for you until the due date."></textarea></label>
        <div class="totals" id="reqInvTotals"></div>
        <p class="hint" style="margin:0">No email is sent. The invoice appears in the customer’s account under <b>My preorders</b> (with a badge on the Preorder menu), where they pay, enter the payment reference and their delivery address. You confirm it under <b>Preorders</b>.</p>
        <p class="error" id="reqInvError"></p>
        <div class="row-actions" style="justify-content:flex-start">
          <button class="btn primary" type="submit">${icon('check')}Mark found &amp; send invoice</button>
          <button class="btn" type="button" data-action="req-status" data-id="${r.id}" data-status="found">Mark found only</button>
        </div>
      </form>`);
    reqInvTotals();
  }
  function reqInvTotals() {
    const f = $('#reqInvoiceForm'), box = $('#reqInvTotals'); if (!f || !box) return;
    const sub = (+f.elements.price.value || 0) * (+f.elements.qty.value || 0), ship = +f.elements.shipping.value || 0;
    box.innerHTML = `<div><span>Subtotal</span><span>${peso(sub)}</span></div><div><span>LBC shipping</span><span>${ship ? peso(ship) : 'FREE'}</span></div>
      <div class="grand"><span>Total</span><span>${peso(sub + ship)}</span></div>`;
  }
  async function sendRequestInvoice(f) {
    const err = $('#reqInvError'), el = f.elements;
    if (!(+el.price.value > 0)) { err.textContent = 'Enter the price for the card.'; el.price.focus(); return; }
    if (!(+el.qty.value >= 1 && +el.qty.value <= 20)) { err.textContent = 'Quantity must be between 1 and 20.'; el.qty.focus(); return; }
    if (!el.instructions.value.trim()) { err.textContent = 'Add payment instructions (e.g. GCash number and account name).'; el.instructions.focus(); return; }
    err.textContent = '';
    await withBusy(f.querySelector('button[type="submit"]'), async () => {
      try {
        const r = await api('admin.php?action=request_invoice', { body: { id: +f.dataset.id, price: el.price.value, qty: el.qty.value,
          shipping: el.shipping.value, dueDate: el.dueDate.value, instructions: el.instructions.value, note: el.note.value } });
        closeModal();
        toast(r.hasAccount ? `Invoice ${r.preorder.preorderNo} is now in ${r.preorder.name}’s My preorders`
          : `Invoice ${r.preorder.preorderNo} saved. ${r.preorder.name} has no account yet. It appears once they sign up with ${r.preorder.email}`);
        await loadRequests(); api('admin.php?action=stats').then(updateBadges).catch(() => {});
      } catch (e) { err.textContent = e.message; }
    });
  }

  // ================= CUSTOMERS =================
  async function renderCustomers() {
    const { customers } = await api('admin.php?action=customers');
    view().innerHTML = `<section class="panel">${customers.length ? `<div class="table-wrap"><table class="t">
      <thead><tr><th>Customer</th><th>Mobile</th><th>Joined</th><th class="num">Orders</th><th class="num">Spent</th><th>Last order</th></tr></thead>
      <tbody>${customers.map(c => `<tr><td><strong>${esc(c.name)}</strong><br><small class="muted"><a href="mailto:${esc(c.email)}">${esc(c.email)}</a></small></td>
        <td>${esc(c.phone) || '—'}</td><td>${fmtDate(c.joined)}</td><td class="num">${c.orders}</td><td class="num">${peso(c.spent)}</td>
        <td>${c.lastOrder ? ago(c.lastOrder) : '—'}</td></tr>`).join('')}</tbody></table></div>`
      : '<div class="empty"><h3>No customer accounts yet</h3><p>Shoppers who create an account on the store appear here. Guest orders are under Orders.</p></div>'}</section>`;
  }

  // ================= SETS =================
  async function renderSets() {
    $('#topActions').innerHTML = `<button class="btn primary" data-action="new-set">${icon('plus')}Add set</button>`;
    await loadSets();
    view().innerHTML = `<section class="panel">${sets.length ? `<div class="table-wrap"><table class="t">
      <thead><tr><th>Set</th><th>Code</th><th>Series</th><th>Released</th><th class="num">Cards in set</th><th class="num">Your listings</th><th></th></tr></thead>
      <tbody>${sets.map(s => `<tr><td><strong>${esc(s.name)}</strong></td><td><span class="tag">${esc(s.code)}</span></td><td>${esc(s.series)}</td>
        <td>${s.date ? new Date(s.date + 'T00:00:00').toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' }) : '—'}</td>
        <td class="num">${s.total || '—'}</td><td class="num">${s.products}</td>
        <td><div class="row-actions"><button class="icon-btn" data-action="edit-set" data-id="${esc(s.id)}" aria-label="Edit">${icon('edit')}</button>
          <button class="icon-btn danger" data-action="delete-set" data-id="${esc(s.id)}" aria-label="Delete" ${s.products ? 'disabled title="Has products"' : ''}>${icon('trash')}</button></div></td></tr>`).join('')}
      </tbody></table></div>` : `<div class="empty"><h3>No sets yet</h3><p>Load the standard Pokémon TCG set list or add your own.</p>
        <button class="btn" data-action="import-sets">Load set list</button> <button class="btn primary" data-action="new-set">Add set</button></div>`}</section>`;
  }
  function openSetForm(s = null) {
    openModal(s ? `Edit ${s.name}` : 'Add a set', `<form class="form" id="setForm" data-id="${s ? esc(s.id) : ''}">
      <div class="form-grid">
        <label class="field full">Set name<input name="name" required value="${esc(s?.name || '')}" autofocus></label>
        <label class="field">Set code<input name="code" required maxlength="12" value="${esc(s?.code || '')}" placeholder="e.g. SSP"></label>
        <label class="field">Series<input name="series" list="seriesList" value="${esc(s?.series || 'Scarlet & Violet')}"></label>
        <datalist id="seriesList">${[...new Set([...(sets || []).map(x => x.series), 'Mega Evolution', 'Scarlet & Violet', 'Sword & Shield', 'Sun & Moon', 'Promos', 'Original Series'])].map(x => `<option value="${esc(x)}">`).join('')}</datalist>
        <label class="field">Release date<input name="date" type="date" value="${esc(s?.date || '')}"></label>
        <label class="field">Cards in set<input name="total" type="number" min="0" value="${s?.total || ''}"></label>
      </div>
      <p class="error" id="setError"></p>
      <div class="form-actions"><button type="button" class="btn" data-action="close-modal">Cancel</button><button class="btn primary" type="submit">${s ? 'Save' : 'Add set'}</button></div>
    </form>`, { narrow: true });
  }

  // ---------- events ----------
  document.addEventListener('click', async e => {
    const b = e.target.closest('[data-action]');
    if (!b) return;
    const a = b.dataset.action, id = b.dataset.id;
    try {
      switch (a) {
        case 'logout':
          await api('auth.php?action=logout', { body: {} }); me = null; stopPolling(); location.hash = ''; showLogin(); break;
        case 'open-side': $('#app').classList.add('side-open'); break;
        case 'close-side': $('#app').classList.remove('side-open'); break;
        case 'close-modal': closeModal(); break;
        case 'reload-view': route(); break;
        case 'import-sets': await importCatalog(false); break;
        case 'import-sample': await importCatalog(true); break;
        case 'open-order': await openOrder(id); break;
        case 'req-tab': reqFilter = b.dataset.status; await loadRequests(); break;
        case 'po-tab': poFilter = b.dataset.status; await loadPreorders(); break;
        case 'open-preorder': openPreorder(id); break;
        case 'po-status': await setPreorderStatus(id, b.dataset.status); break;
        case 'req-add': {
          // Open "Add card" already filled from TCGdex (when the shopper picked a card), or with the name typed in.
          const r = reqData.find(x => x.id === +id); if (!r) break;
          await openProductForm();
          const f = $('#productForm'); if (!f) break;
          if (r.tcgId) await tcgPick(r.tcgId);
          else { f.elements.name.value = r.cardName; f.elements.number.value = r.number; if ($('#tcgQ')) { $('#tcgQ').value = r.cardName; tcgSearch(); } }
          if (r.condition && f.elements.condition) f.elements.condition.value = r.condition;
          break;
        }
        case 'req-found': openFoundInvoice(id); break;
        case 'req-status': {
          b.disabled = true;
          if (b.closest('#reqInvoiceForm')) closeModal();
          await api('admin.php?action=request_status', { body: { id: +id, status: b.dataset.status } });
          toast({ found: 'Marked as found', closed: 'Request closed', open: 'Request reopened' }[b.dataset.status]);
          await loadRequests(); api('admin.php?action=stats').then(updateBadges).catch(() => {}); break;
        }
        case 'req-delete': {
          if (!confirm('Delete this request?')) break;
          await api('admin.php?action=request_delete', { body: { id: +id } });
          toast('Request deleted'); await loadRequests(); api('admin.php?action=stats').then(updateBadges).catch(() => {}); break;
        }
        case 'order-tab': orderFilter.status = b.dataset.status; await loadOrders(); break;
        case 'quick-status': await saveStatus(b.closest('form'), b.dataset.status); break;
        case 'new-product': await openProductForm(); break;
        case 'edit-product': {
          if (!products) await loadProducts();
          const p = products.find(x => x.id === +id);
          if (p) openProductForm(p); break;
        }
        case 'dup-product': {
          const p = products.find(x => x.id === +id);
          if (p) openProductForm({ ...p, stock: 1 }, { duplicate: true }); break;
        }
        case 'delete-product': {
          const p = products.find(x => x.id === +id);
          if (!p || !confirm(`Delete ${p.name} (${isSealed(p) ? 'sealed' : p.condition + ', ' + p.printing})? This cannot be undone.\n\nTip: switch off "Visible" to hide it instead.`)) break;
          await api('admin.php?action=product_delete', { body: { id: p.id } });
          products = products.filter(x => x.id !== p.id); drawProducts(); toast(`Deleted ${p.name}`); break;
        }
        case 'remove-image': {
          const form = $('#productForm');
          $('#dropImg')?.remove(); $('#imageInput').value = '';
          $('#dropHint').hidden = false; b.hidden = true;
          form.dataset.removeImage = '1'; form.dataset.copyImage = ''; form.dataset.imageUrl = ''; break;
        }
        case 'tcg-search': await tcgSearch(); break;
        case 'tcg-pick': await tcgPick(b.dataset.tcg, b); break;
        case 'tcg-toggle': {
          const body = $('#tcgBody'), show = body.hidden;
          body.hidden = !show;
          $('#tcgToggle').hidden = false;
          $('#tcgToggle').textContent = show ? 'Hide' : 'Search TCGdex';
          if (show) { $('#tcgPicked').hidden = true; $('#tcgQ').focus(); if ($('#tcgQ').value.trim() && !$('#tcgResults .tcg-grid')) tcgSearch(); }
          break;
        }
        case 'tcg-bulk': await tcgBulkImages(); break;
        case 'toggle-new-set': $('#newSetBox').hidden = !$('#newSetBox').hidden; if (!$('#newSetBox').hidden) $('#nsName').focus(); break;
        case 'create-set': {
          const name = $('#nsName').value.trim(), code = $('#nsCode').value.trim();
          if (!name || !code) { toast('Set name and code are required.', { err: true }); break; }
          const r = await api('admin.php?action=set_save', { body: { name, code, date: $('#nsDate').value, total: $('#nsTotal').value, series: 'Other' } });
          await loadSets();
          const sel = $('#fSet');
          sel.innerHTML = '<option value="">Choose a set…</option>' + sets.map(s => `<option value="${esc(s.id)}">${esc(s.name)} (${esc(s.code)})</option>`).join('');
          sel.value = r.id; $('#newSetBox').hidden = true; toast(`Added set ${name}`); break;
        }
        case 'new-set': openSetForm(); break;
        case 'edit-set': openSetForm(sets.find(s => s.id === id)); break;
        case 'delete-set': {
          const s = sets.find(x => x.id === id);
          if (!s || !confirm(`Delete the set "${s.name}"?`)) break;
          await api('admin.php?action=set_delete', { body: { id } }); toast('Set deleted'); renderSets(); break;
        }
      }
    } catch (err) { toast(err.message, { err: true }); }
  });

  document.addEventListener('submit', async e => {
    const f = e.target;
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(f));
    try {
      if (f.id === 'loginForm') {
        const r = await api('auth.php?action=login', { body: { ...fd, admin: 1 } });
        me = r.user; startApp();
      } else if (f.id === 'setupForm') {
        if (fd.password !== fd.confirm) { $('#authError').textContent = 'Passwords do not match.'; return; }
        const r = await api('auth.php?action=setup_admin', { body: fd });
        me = r.user; toast('Admin account created. Welcome!'); startApp();
      } else if (f.id === 'productForm') {
        await submitProduct(f, e.submitter?.name === 'again');
      } else if (f.id === 'reqInvoiceForm') {
        await sendRequestInvoice(f);
      } else if (f.id === 'poInvoiceForm') {
        await sendInvoice(f);
      } else if (f.id === 'statusForm') {
        await saveStatus(f);
      } else if (f.id === 'setForm') {
        const body = { ...fd };
        if (f.dataset.id) body.id = f.dataset.id;
        await api('admin.php?action=set_save', { body });
        closeModal(); toast('Set saved'); sets = null; if (current === 'sets') renderSets();
      }
    } catch (err) {
      const box = f.querySelector('.error');
      if (box) box.textContent = err.message; else toast(err.message, { err: true });
    }
  });

  // ---------- boot ----------
  (async () => {
    try {
      const r = await api('auth.php?action=me');
      csrf = r.csrf;
      if (r.needsSetup) return showSetup();
      if (!r.user || r.user.role !== 'admin') return showLogin();
      me = r.user; startApp();
    } catch (e) {
      showAuth(`<h1>Can’t reach the server</h1><p>${esc(e.message)}</p><button class="btn primary" onclick="location.reload()">Retry</button>`);
    }
  })();
})();

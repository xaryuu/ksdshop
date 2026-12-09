// Supabase backend for the static (GitHub Pages) site.
// The shop and admin pages call api('catalog.php'), api('admin.php?action=…') and so on.
// When assets/js/config.js has Supabase keys, those calls come here and are answered by
// Supabase Auth, the database functions in supabase/schema.sql, and the "cards" storage bucket,
// with the same JSON shapes the PHP API returns. Without keys, the pages keep using /api (XAMPP).
(() => {
  'use strict';
  const cfg = window.KSD_CONFIG || {};
  if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) return;

  const RESEND_WAIT = 60; // seconds, matches Supabase's default email rate limit per address
  let clientPromise = null;
  const client = () => clientPromise ||= import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm')
    .then(m => m.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true } }))
    .catch(() => { clientPromise = null; throw new Error('The shop server is not responding. Please try again.'); });

  const fail = (msg, status = 400) => { const e = new Error(msg); e.status = status; throw e; };

  async function rpc(fn, args) {
    const sb = await client();
    const { data, error } = await sb.rpc(fn, args);
    if (error) {
      const msg = error.message || 'Something went wrong. Please try again.';
      fail(/fetch|network/i.test(msg) ? 'The shop server is not responding. Please try again.' : msg,
        /sign in|admin access/i.test(msg) ? 401 : 400);
    }
    return data;
  }
  const me = () => rpc('shop_me');

  // ---------- auth ----------
  function checkAccount(b) {
    const name = String(b.name || '').trim();
    const email = String(b.email || '').trim().toLowerCase();
    const phone = String(b.phone || '').replace(/[\s-]/g, '');
    const password = String(b.password || '');
    if (!name) fail('Name is required.');
    if (name.length > 120) fail('Name is too long.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('Please enter a valid email address.');
    if (phone && !/^(09|\+639)\d{9}$/.test(phone)) fail('Please enter a valid PH mobile number (e.g. 0917 123 4567).');
    if (password.length < 8) fail('Password must be at least 8 characters.');
    return { name, email, phone, password };
  }
  const waitFrom = msg => { const m = /after (\d+) seconds?/i.exec(msg || ''); return m ? +m[1] : 0; };

  async function auth(action, b = {}) {
    const sb = await client();
    switch (action) {
      case 'me':
        return { user: await me(), csrf: 'supabase', needsSetup: false };

      case 'login': {
        const email = String(b.email || '').trim().toLowerCase();
        const { error } = await sb.auth.signInWithPassword({ email, password: String(b.password || '') });
        if (error) {
          if (/not confirmed/i.test(error.message)) {
            // Signed up but never entered the code: send a fresh one and show the code screen.
            const r = await sb.auth.resend({ type: 'signup', email });
            return { pending: true, email, resendIn: r.error ? waitFrom(r.error.message) || RESEND_WAIT : RESEND_WAIT };
          }
          fail(/invalid login/i.test(error.message) ? 'Incorrect email or password.' : error.message, 401);
        }
        const user = await me();
        if (b.admin && user?.role !== 'admin') { await sb.auth.signOut(); fail('This account does not have admin access.', 403); }
        return { user };
      }

      case 'register': {
        const a = checkAccount(b);
        const { data, error } = await sb.auth.signUp({ email: a.email, password: a.password, options: { data: { name: a.name, phone: a.phone } } });
        if (error) {
          const wait = waitFrom(error.message);
          fail(wait ? `Please wait ${wait} seconds before requesting another code.` : error.message, wait ? 429 : 400);
        }
        // Supabase hides whether an email is taken: an existing, confirmed account comes back with no identities.
        if (data.user && Array.isArray(data.user.identities) && !data.user.identities.length) {
          fail('An account with that email already exists. Please sign in.');
        }
        if (data.session) return { user: await me() }; // email confirmation turned off in Supabase
        return { pending: true, email: a.email, resendIn: RESEND_WAIT, expiresIn: 600 };
      }

      case 'register_resend': {
        const email = String(b.email || '').trim().toLowerCase();
        const { error } = await sb.auth.resend({ type: 'signup', email });
        if (error) {
          const wait = waitFrom(error.message);
          fail(wait ? `Please wait ${wait} seconds before requesting another code.` : error.message, 429);
        }
        return { pending: true, email, resendIn: RESEND_WAIT };
      }

      case 'register_verify': {
        const email = String(b.email || '').trim().toLowerCase();
        const token = String(b.code || '').replace(/\D/g, '');
        if (token.length !== 6) fail('Enter the 6-digit code from the email.');
        let { error } = await sb.auth.verifyOtp({ email, token, type: 'email' });
        if (error) ({ error } = await sb.auth.verifyOtp({ email, token, type: 'signup' }));
        if (error) fail(/expired|invalid/i.test(error.message)
          ? 'That code isn’t right or has expired. Check the newest email, or tap "Resend code".' : error.message);
        return { user: await me() };
      }

      case 'logout':
        await sb.auth.signOut();
        return { ok: true };

      case 'setup_admin':
        fail('Admins are set in Supabase: sign up with an email listed in the admin_emails table.', 403);
    }
    fail('Unknown action', 404);
  }

  // ---------- product photos (admin) ----------
  // Shrinks big phone photos before upload; falls back to the original file.
  async function shrink(file) {
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return file;
    try {
      const bmp = await createImageBitmap(file);
      const scale = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
      if (scale === 1 && file.size < 900 * 1024) return file;
      const c = document.createElement('canvas');
      c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      const blob = await new Promise(r => c.toBlob(r, 'image/webp', 0.86));
      return blob && blob.size < file.size ? new File([blob], 'photo.webp', { type: 'image/webp' }) : file;
    } catch { return file; }
  }
  async function uploadPhoto(file) {
    const f = await shrink(file);
    if (f.size > 5 * 1024 * 1024) fail('Photo must be under 5 MB.');
    const ext = ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' })[f.type];
    if (!ext) fail('Photo must be a JPG, PNG, WebP or GIF image.');
    const rand = [...crypto.getRandomValues(new Uint8Array(12))].map(x => x.toString(16).padStart(2, '0')).join('');
    const path = `${rand}.${ext}`;
    const sb = await client();
    const { error } = await sb.storage.from('cards').upload(path, f, { contentType: f.type, cacheControl: '31536000' });
    if (error) fail('Photo upload failed: ' + error.message);
    return { path, url: sb.storage.from('cards').getPublicUrl(path).data.publicUrl };
  }
  async function removePhoto(path) {
    if (!path) return;
    const sb = await client();
    await sb.storage.from('cards').remove([path]).catch(() => {});
  }

  async function admin(action, q, b) {
    switch (action) {
      case 'product_save': {
        const p = b instanceof FormData ? {} : { ...(b || {}) };
        let upload = null;
        if (b instanceof FormData) {
          for (const [k, v] of b.entries()) {
            if (v instanceof File) { if (k === 'image' && v.size) upload = v; } else p[k] = v;
          }
        }
        delete p.copyImage; // duplicating keeps TCGdex pictures; uploaded photos are not copied
        let up = null;
        if (upload) { up = await uploadPhoto(upload); p.uploadedImage = up.url; }
        try {
          const r = await rpc('admin_product_save', { p });
          if (r.deleteImage) removePhoto(r.deleteImage);
          return r;
        } catch (e) { if (up) removePhoto(up.path); throw e; }
      }
      case 'product_delete': {
        const r = await rpc('admin_product_delete', { p: b });
        if (r.deleteImage) removePhoto(r.deleteImage);
        return r;
      }
      case 'orders': return rpc('admin_orders', { p_status: q.get('status') || 'open', p_q: q.get('q') || '' });
      case 'order': return rpc('admin_order', { p_id: +q.get('id') });
      case 'stats': case 'products': case 'sets': case 'carts': case 'customers': case 'requests': case 'preorders':
        return rpc('admin_' + action);
      case 'product_quick': case 'product_images': case 'set_save': case 'set_delete': case 'import':
      case 'order_status': case 'request_status': case 'request_delete': case 'request_invoice': case 'preorder_invoice': case 'preorder_status':
        return rpc('admin_' + action, { p: b || {} });
    }
    fail('Unknown action', 404);
  }

  // ---------- router: same paths as the PHP API ----------
  async function call(path, body) {
    const u = new URL(path, 'https://x/');
    const file = u.pathname.replace(/^.*\//, '');
    const q = u.searchParams, action = q.get('action') || '';
    switch (file) {
      case 'auth.php': return auth(action, body);
      case 'catalog.php': return rpc('shop_catalog');
      case 'cart.php': return rpc('shop_sync_cart', { p: body || {} });
      case 'orders.php':
        if (action === 'place') return rpc('shop_place_order', { p: body || {} });
        if (action === 'mine') return rpc('shop_my_orders');
        if (action === 'track') return rpc('shop_track_order', { p_order_no: q.get('order_no') || '' });
        break;
      case 'requests.php':
        if (action === 'create') return rpc('shop_create_request', { p: body || {} });
        if (action === 'board') return rpc('shop_request_board');
        break;
      case 'notifications.php':
        if (action === 'mine') return rpc('shop_my_notifications');
        if (action === 'read') return rpc('shop_read_notifications', { p: body || {} });
        break;
      case 'preorders.php':
        if (action === 'mine') return rpc('shop_my_preorders');
        if (['create', 'cancel', 'pay'].includes(action)) return rpc({ create: 'shop_create_preorder', cancel: 'shop_cancel_preorder', pay: 'shop_pay_preorder' }[action], { p: body || {} });
        break;
      case 'admin.php': return admin(action, q, body);
    }
    fail('Unknown action', 404);
  }

  window.KSDBackend = { call };
})();

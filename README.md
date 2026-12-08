# KSD Hobby Shop

Pokémon TCG singles shop (prices in ₱) with an admin dashboard.

- **Live site:** static files on GitHub Pages, data in Supabase (database, sign-in, photo storage).
- **Local copy:** the same pages on XAMPP, using the PHP API in `api/` and MySQL.

The pages choose their backend from `assets/js/config.js`. With the Supabase keys filled in they use Supabase. With the keys empty they use the PHP API.

```
index.html, assets/   the shop
admin/                the admin dashboard (/admin/)
assets/js/backend.js  connects the pages to Supabase
supabase/schema.sql   Supabase tables, security rules and functions (safe to run again)
supabase/seed.sql     the sets from the local database
supabase/admins.sql   admin emails (not in git: keep this file on your computer)
api/                  PHP API for XAMPP (not published)
```

---

## 1. Create the Supabase project

1. Sign in at <https://supabase.com> and click **New project**.
   - **Region:** Southeast Asia (Singapore).
   - Save the database password somewhere safe.
2. Open **SQL Editor → New query**.
3. Paste and run each file below, one at a time, in this order:
   1. `supabase/schema.sql`
   2. `supabase/seed.sql`
   3. `supabase/admins.sql`

Every file is safe to run again.

## 2. Sign-in and emails

### Authentication → Sign In / Providers → Email

| Setting | Value |
| --- | --- |
| Confirm email | **On** |
| Email OTP expiration | `600` seconds |
| Email OTP length | `6` |

### Authentication → Emails → SMTP Settings

Turn on **Enable custom SMTP**. Without it, Supabase sends only a few test emails an hour.

| Setting | Value |
| --- | --- |
| Sender email | `ksdhobbyshop@gmail.com` |
| Sender name | `KSD Hobby Shop` |
| Host | `smtp.gmail.com` |
| Port | `465` |
| Username | `ksdhobbyshop@gmail.com` |
| Password | the Gmail **App Password** (the one in `api/config.php` locally) |

### Authentication → Emails → Templates → Confirm signup

The shop asks for a 6-digit code instead of a link, so the email must show the code.

**Subject:** `Your KSD Hobby Shop code: {{ .Token }}`

**Body:**

```html
<div style="font-family:Arial,sans-serif;max-width:420px;margin:auto;padding:24px;background:#070a1f;color:#e9ecff;border-radius:14px">
  <h2 style="margin:0 0 8px;color:#3fd4ff">KSD Hobby Shop</h2>
  <p>Enter this code to finish creating your account:</p>
  <p style="font-size:34px;letter-spacing:8px;font-weight:bold;margin:18px 0;color:#ffffff">{{ .Token }}</p>
  <p style="color:#aab1dd">The code expires in 10 minutes. If you didn't sign up, you can ignore this email.</p>
</div>
```

### Authentication → URL Configuration

| Setting | Value |
| --- | --- |
| Site URL (until the domain is ready) | `https://<your-github-username>.github.io/<repo-name>/` |
| Site URL (once the domain works) | `https://ksdshop.com` |

## 3. Connect the pages to Supabase

1. In Supabase, open **Project Settings → API** and copy:
   - the **Project URL**
   - the **anon public** key
2. Put both into `assets/js/config.js`:

```js
window.KSD_CONFIG = {
  SUPABASE_URL: 'https://xxxxxxxx.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbGciOi...',
};
```

The anon key is meant to be public, because the security rules in `schema.sql` protect the data. **Never** paste the `service_role` key anywhere in this project.

## 4. Publish on GitHub Pages

1. Create a repository on <https://github.com/new>. Do **not** add a README.
   - GitHub Pages needs a **public** repository on a free account.
   - A private repository needs GitHub Pro.
2. Push this folder:

   ```
   git remote add origin https://github.com/<your-github-username>/<repo-name>.git
   git push -u origin main
   ```

3. In the repository, open **Settings → Pages**, and set **Source** to **GitHub Actions**.
4. Every push to `main` now publishes the site. Progress is shown on the **Actions** tab.
5. Only `index.html`, `admin/` and `assets/` are published. These stay out of git entirely, via `.gitignore`:
   - `api/config.php`, which holds the Gmail password
   - `supabase/admins.sql`

## 5. Become the admin

1. Open the live site and click **Sign in → Create account**.
2. Use the email that is listed in `supabase/admins.sql`.
3. Enter the 6-digit code from the email.

That account is now an admin. The dashboard is at `/admin/`.

## 6. The ksdshop.com domain

1. Buy `ksdshop.com` from a domain registrar, such as Namecheap, Cloudflare or Porkbun.
2. In the registrar's DNS settings, add these records:

   | Type | Name | Value |
   | --- | --- | --- |
   | A | `@` | `185.199.108.153` |
   | A | `@` | `185.199.109.153` |
   | A | `@` | `185.199.110.153` |
   | A | `@` | `185.199.111.153` |
   | CNAME | `www` | `<your-github-username>.github.io` |

3. In GitHub, open **Settings → Pages → Custom domain**.
   - Enter `ksdshop.com` and save.
   - When the DNS check passes, tick **Enforce HTTPS**. DNS can take up to a day.
4. In Supabase, change the **Site URL** to `https://ksdshop.com`.

## Notes

- **Card-request emails:** On the live site, card requests are saved and appear under **Admin → Card Requests**. The extra email to the shop that XAMPP sends is not sent.
- **Product photos:** Photos uploaded in the admin are stored in the Supabase storage bucket `cards`.
- **Local XAMPP:** It keeps working as before. Leave `config.js` empty there, or keep a separate copy, and the pages use `api/`.

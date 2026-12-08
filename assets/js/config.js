// Where the shop gets its data.
//  - Leave both values empty to use the PHP API in /api (local XAMPP).
//  - Fill them in to use Supabase (the live site on GitHub Pages).
// Both values are public by design: they are in Supabase → Project Settings → API.
// Never put the "service_role" key here.
window.KSD_CONFIG = {
  SUPABASE_URL: '',      // e.g. 'https://abcdefghijkl.supabase.co'
  SUPABASE_ANON_KEY: '', // the "anon public" key
};

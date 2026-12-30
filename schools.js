/* Which database each school uses. The app picks the school by its web address, or by ?school=name.
   With no matching school there is no sign-in, and the planner saves in the browser only.
   The keys here are Supabase "publishable" keys, which are meant to be public. Never put a secret key here.

   greenfield: { hosts: ['greenfield.example.com'], url: 'https://xxxx.supabase.co', key: 'sb_publishable_...' }, */
window.SCHOOLS = {
  // Made-up schools for testing. Open them with ?school=greenfield or ?school=harbour.
  greenfield: { hosts: [], url: 'https://edjtjztvpzwyrklotvux.supabase.co', key: 'sb_publishable_9CZxTOsc1s42TyIlAjITMw_Km_6Jglo' },
  harbour: { hosts: [], url: 'https://tnjmdvuectajysvqignk.supabase.co', key: 'sb_publishable_a9ncCz0Rk8oB3NzTxkclRA_6sWW3rDt' },
};

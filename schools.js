/* Which database each school uses. The app picks the school by its web address, or by ?school=name.
   With no matching school there is no sign-in, and the planner saves in the browser only.
   The keys here are Supabase "publishable" keys, which are meant to be public. Never put a secret key here.

   greenfield: { hosts: ['greenfield.example.com'], url: 'https://xxxx.supabase.co', key: 'sb_publishable_...' }, */
window.SCHOOLS = {
};

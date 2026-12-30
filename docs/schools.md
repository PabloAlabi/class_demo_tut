# Running the planner for schools

Each school has its own Supabase database, with its own accounts. One copy of the app serves them all and picks the school from the web address (`schools.js`). At an address with no school, the planner works without sign-in and saves in the browser.

| Role | Can do |
|---|---|
| School admin | Invite people, change roles, switch accounts off and on |
| Teacher | Use the planner; sees no one else's account |
| Platform owner (you) | Adds schools, through the Supabase dashboard. There is no owner login inside the app |

People join only by invitation. An admin makes a link under **Account** and sends it, for example on WhatsApp. It works once, for that email address, for 14 days.

Each person's lessons are saved online and follow them to any device. Nobody else can open them, not even an admin; the rules are in `supabase/migrations`.

- The device keeps a copy. Without a connection, changes wait there (**Waiting** beside Account) and are sent later. The app also opens without a connection for whoever is signed in on that device (`sw.js` keeps a copy of it). Signing in needs a connection.
- If two devices change one lesson, the newer edit is used and the other is kept as "(other version)".
- Pictures are stored apart from the notes, in a private folder per person (the `pictures` bucket), with a copy on the device. Pictures for lessons from the last two weeks onwards are fetched ahead for offline use. Once a day, pictures no lesson uses any more are removed.
- Signing out clears the lessons and pictures from the device once they are all online.

Apply database changes to every school **before** merging the app code that needs them.

## Add a school

1. Create a Supabase project in the London region.
2. In **Authentication > Sign In / Providers > Email**, turn off **Confirm email** (the invitation already covers it) and set the minimum password length to 8. Leave sign-ups allowed: the database refuses anyone without an invitation.
3. In **Authentication > URL Configuration**, set the school's web address as the Site URL. Password reset links go there.
4. Set up an email service under **Authentication > Emails**. Without one, password reset emails only reach members of your Supabase team.
5. Add the school's database address to `schools.private` (never committed) and run `scripts/update-schools.sh`.
6. In the SQL editor, name the school and make the first admin's invitation:

   ```sql
   insert into public.school (name) values ('Greenfield College');
   select private.new_invitation('head@greenfield.example', 'admin');
   ```

   Their link is the school's address followed by `#invite=` and the result.
7. Add the school to `schools.js`, using its publishable key.

## Put the app online

Cloudflare serves the app from this repository (`wrangler.jsonc`). The Cloudflare project is `class-demo-tut`, and the name in `wrangler.jsonc` must match it. Every change merged to `main` goes online by itself. Only the files allowed in `.assetsignore` are published.

`greenfield` and `harbour` in `schools.js` are made-up schools for testing. Open them with `?school=greenfield` or `?school=harbour`.

## Change the database

Add a new file to `supabase/migrations`; never edit one that has been applied. Run the tests, then `scripts/update-schools.sh`, which updates every school in turn and stops if one fails.

## Test

Needs Docker, Node and Playwright. This starts two made-up schools on your computer.

```
tests/stack.sh up
node --test --test-concurrency=1 tests/*.test.mjs
tests/stack.sh down
```

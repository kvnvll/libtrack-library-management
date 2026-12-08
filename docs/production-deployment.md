# Supabase and Render deployment

## Supabase connection

Open your Supabase project and select **Connect → Session pooler**. Save the offered PostgreSQL URI in the ignored local `.env` as `DATABASE_URL`. Use port **5432** and the project-qualified database user from the Connect panel. Replace the password placeholder privately and percent-encode reserved password characters. Use `sslmode=verify-full`. Download the project certificate from **Database → Settings → SSL Configuration**, save it as `supabase-ca.pem`, and set `DATABASE_CA_FILE=supabase-ca.pem`. The application enforces certificate and hostname verification for Supabase.

Enable **SSL Enforcement** in Supabase to protect the connection from the pooler to PostgreSQL. Run `npm.cmd run db:check -- --pooler-tls` to verify both hops. The client checks the pooler certificate and hostname, and PostgreSQL reports its own connection using `pg_stat_ssl`.

From the LibTrack folder run `npm.cmd ci`, `npm.cmd run db:check -- --pooler-tls`, `npm.cmd run migrate`, `npm.cmd run seed`, and `npm.cmd run db:check -- --pooler-tls --counts`. Seed only a demonstration environment. Supply `DEMO_PASSWORD` privately in `.env`. The seed transaction keeps an audit marker and a rerun keeps all existing rows. An existing conflicting demo email stops the seed transaction instead of overwriting an account.

The ignored local `.env.local-demo` contains the rotated password for the existing local demo previews. The hosted seed uses a different password from `.env`. To start a local preview after configuring hosted PostgreSQL, run `node --env-file=.env.local-demo scripts/preview.mjs` or use `Run-LibTrack.cmd`. The ordinary `npm start` command uses `DATABASE_URL` when it is configured.

The count check requires 20 enabled accounts per role and at least 20 categories, books, borrowing requests, loans, loan reminders, activity notices, and audit entries. Policies are a singleton. Sessions, announcement content, inbox preferences, read receipts, and archives reflect real usage.

## Hosted tests

Set the process environment variable `LIBTRACK_TEST_DATABASE_URL` to the same verified Supabase URI in a private shell or use a dedicated QA project. Keep the CA setting. Then run `npm.cmd test -- --test-concurrency=1`. Each fixture uses a uniquely named private schema, applies the application schema there, and removes only that test schema on teardown. Leave the variable unset for embedded PGlite tests. Neither suite sends real reminder email.

## Render Free web service

Connect the GitHub repository and branch `main` as a Node web service. Use repository root, build command `npm ci`, start command `npm start`, health check `/health`, Node `24.19.0`, and instance type **Free**. The checked-in `render.yaml` contains these settings. Apply migrations privately from the local terminal before selecting Deploy. Render Free lacks the managed pre-deploy command. Review any existing auto-deploy setting so schema changes can be applied before the new build starts.

| Setting | Value |
| --- | --- |
| `DATABASE_URL` | The verified Session Pooler URI. Store in Render Environment. |
| `DATABASE_CA_FILE` | `/etc/secrets/supabase-ca.pem`. Add the certificate as a Render secret file named `supabase-ca.pem`. |
| `NODE_ENV` | `production`. |
| `NODE_VERSION` | `24.19.0`. |
| `PORT` | Set automatically by Render. |
| `APP_ORIGIN` | Optional exact HTTPS custom origin without a trailing slash. Otherwise the app uses Render's `RENDER_EXTERNAL_URL`. |
| `REMINDER_SECRET` | Put the same privately generated token in Render and the GitHub Actions secret of that name. |
| `RESEND_API_KEY`, `MAIL_FROM` | Optional. Set both only if using Resend with an authorized sender. |
| `OPEN_LIBRARY_CONTACT` | Optional contact email used to identify lookup traffic. |

Set the GitHub Actions repository variable `LIBTRACK_URL` to the service HTTPS origin to enable scheduled reminders. Keep `DEMO_PASSWORD` local for seeding. Use unique passwords for public-facing librarian accounts. After deploy, check `/health`, sign in with both roles, exercise circulation and the CSV report, and run the reminder workflow. Check notification streaming and actual inbox delivery if email is configured.

[Supabase connection guide](https://supabase.com/docs/guides/database/connecting-to-postgres) · [Supabase SSL Enforcement](https://supabase.com/docs/guides/platform/ssl-enforcement) · [Render deployment commands](https://render.com/docs/deploys#pre-deploy-command) · [Render secret files](https://render.com/docs/configure-environment-variables#secret-files)

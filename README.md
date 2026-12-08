# My List

Dailies and todos kept in a file you own. The list stays in this browser, and Source can save it as one JSON file or in one Google Drive file.

The screen uses the same colors as My Git. The mark is the same shield, with a list inside it.

## Run

```bash
npm install
npm run dev
```

## Google Drive

Drive is optional. Local file stays the source until you sign in. The app uses the `drive.file` scope, so it only sees the one `my-list.json` it creates.

### Long sign-in (Cloudflare Worker)

Google's browser tokens last about an hour. The free Cloudflare Worker in `worker/` keeps a refresh token so the phone can wake up and sync without signing in again.

1. In Google Cloud Console, enable the Google Drive API.
2. Set up the OAuth consent screen. While it is in **Testing**, add your Google account as a test user — and know that Google **expires refresh tokens after 7 days** in Testing. Publish the app (Production) when you want stay-signed-in to last months.
3. Create an OAuth client ID of type **Web application**.
4. Add these authorized JavaScript origins:
   - `http://127.0.0.1:5173`
   - `http://localhost:5173`
   - `https://mylist.horothenic.com`
5. Add these authorized redirect URIs (replace with your Worker URL after deploy):
   - `http://127.0.0.1:8787/auth/callback`
   - `https://my-list-auth.<your-subdomain>.workers.dev/auth/callback`
6. Create a KV namespace and put its ids in `worker/wrangler.toml`:

```bash
cd worker
npm install
npx wrangler login
npx wrangler kv namespace create SESSIONS
npx wrangler kv namespace create SESSIONS --preview
```

7. Set the Google secrets on the Worker:

```bash
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler deploy
```

8. Copy `.env.example` to `.env.local` and set:

```bash
VITE_GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
VITE_AUTH_URL=https://my-list-auth.<your-subdomain>.workers.dev
```

9. For GitHub Pages, add repository secrets `VITE_GOOGLE_CLIENT_ID` and `VITE_AUTH_URL`.

Restart `npm run dev`. Then choose Source → Google Drive.

Without `VITE_AUTH_URL`, the app still signs in with Google's browser token client. That path needs a tap again after the token expires.

## Phone

The built site can be added to the home screen. The last list in this browser opens when there is no connection. Reminder sounds wait for a later app wrapper.

```bash
npm run build
npm run preview
```

The public site is [https://mylist.horothenic.com/](https://mylist.horothenic.com/). Open that address on a phone or another computer. Sign in to Google Drive on each one so they share the same list.

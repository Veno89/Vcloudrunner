# Dashboard

Next.js 16 with the App Router. Pages load data on the server through `lib/hosting-api.ts` and change
it with server actions (`app/hosting-actions.ts`, `app/backups/actions.ts`). The browser never talks to
the API directly.

- Words: say what happened, why, and what to do. No internal terms. Buttons name their effect.
- Status and explanations are in `lib/app-state.ts` and `lib/failure-help.ts`, with tests.
- `components/ui` are basic elements. Colours are tokens in `app/globals.css`.

`npm run dev` needs the API at `NEXT_PUBLIC_API_BASE_URL` (default `http://localhost:4000`).

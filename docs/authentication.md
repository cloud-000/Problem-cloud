# Authentication

## Google OAuth

ProblemCloud uses Supabase Auth as the Google OAuth callback. Configure Google
Cloud with this authorized redirect URI (replace the project reference in
production):

```text
https://<project-ref>.supabase.co/auth/v1/callback
```

For local Supabase, add:

```text
http://127.0.0.1:54321/auth/v1/callback
```

In Supabase Dashboard, enable the Google provider, supply the Google client ID
and secret, and add each deployed ProblemCloud callback URL to Auth redirect
URLs:

```text
https://<problemcloud-host>/auth/callback
```

Local credentials are read by `supabase/config.toml` from
`SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID` and
`SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET`. Keep both out of version control.

The app validates a Google sign-up username before OAuth begins, then claims it
atomically after Supabase returns the authenticated session. A user whose
callback is interrupted is directed to `/auth/complete-profile` until their
username is claimed.

## Signup confirmation email

The subject is **Confirm your ProblemCloud account**. The HTML body lives in
`supabase/templates/confirmation.html` and is configured for local Supabase in
`supabase/config.toml`. It preserves Supabase's `{{ .ConfirmationURL }}` so the
existing verification and redirect flow continues to work.

For the hosted project, open Supabase Dashboard → Authentication → Email →
Templates → Confirm signup. Set the subject above and paste the HTML file into
the body, then save. Repository changes alone do not update hosted templates.
Send a fresh signup confirmation to verify the rendered email and link.

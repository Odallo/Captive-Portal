# Captive Portal Demo

A no-dependency, branded front-end prototype for presenting a guest Wi-Fi
username/password sign-in flow and a separate admin preview. The sample venue
is named **Fieldhouse**.

## Run locally

From this directory, start a static web server:

```bash
python3 -m http.server 8000
```

Open [http://localhost:8000](http://localhost:8000). To stop the server, press
Ctrl+C in the terminal.

## Guest demo flow

1. Enter any non-empty username and password.
2. Accept the sample network terms and privacy notice.
3. Select **Sign in & connect** to show the simulated success screen.
4. Use **Replay the portal flow** to reset the demo.

## Admin demo flow

1. Select **Admin demo** in the guest page header, or open
   [http://localhost:8000/admin.html](http://localhost:8000/admin.html).
2. Enter any non-empty username and password. The demo does not validate or
   save either value.
3. Review sample network metrics and sessions. **End demo session** updates
   only the preview.
4. Select **Sign out** to return to the admin sign-in screen.

Run the consent behavior tests with:

```bash
node --test tests/portal.test.mjs
```

## Important limitations

This is a visual and interactive prototype only. It does **not** verify user
or admin credentials, connect a device to Wi-Fi, authorize internet access,
enforce session limits, or contact a router. Form values remain in the page
only and are not saved or sent. Admin metrics and sessions are sample data.
The Fieldhouse brand and sample legal copy must be replaced with client-approved
content.

Real user and admin authentication requires a backend. Production admin access
should enforce server-side roles and authorization, protect credentials and
sessions, and log security-relevant actions. Real captive-portal behavior also
requires compatible network hardware or a controller integration so the
backend can grant and revoke client access.

# Captive Portal Demo

A no-dependency, branded front-end prototype for presenting a guest Wi-Fi
acceptance flow. The sample venue is named **Fieldhouse**.

## Run locally

From this directory, start a static web server:

```bash
python3 -m http.server 8000
```

Open [http://localhost:8000](http://localhost:8000). To stop the server, press
Ctrl+C in the terminal.

## Demo flow

1. Review the sample network terms and privacy notice.
2. Accept the terms to enable **Accept & connect**.
3. Show the simulated success screen, then use **Replay the portal flow** to
   reset the demo.

Run the consent behavior tests with:

```bash
node --test tests/portal.test.mjs
```

## Important limitations

This is a visual and interactive prototype only. It does **not** connect a
device to Wi-Fi, authorize internet access, enforce session limits, or contact
a router. No personal information is collected or sent. The Fieldhouse brand
and sample legal copy must be replaced with client-approved content.

Real captive-portal behavior requires compatible network hardware or a
controller integration, plus a backend to verify consent and request access
from that gateway.

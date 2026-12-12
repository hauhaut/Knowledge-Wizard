## Getting a new laptop ready

```visual
{
  "title": "First day setup",
  "blocks": [
    { "type": "steps", "items": [
      { "title": "Enrol the device", "description": "Sign in with the company account; the management profile installs itself." },
      { "title": "Install the toolchain", "text": "Run the bootstrap script from the handbook. It takes about 20 minutes." },
      { "title": "Clone the main repository", "text": "Use SSH; the key is added for you in step 1." },
      { "title": "Run the tests" }
    ] },
    { "type": "checklist", "items": [
      { "label": "Laptop enrolled", "done": true },
      { "label": "Two-factor sign-in", "done": true },
      { "label": "VPN profile", "done": false, "text": "Needs IT to approve" },
      { "label": "Access to production logs", "status": "wait" }
    ] },
    { "type": "flow", "items": [
      { "icon": "user", "title": "Request" },
      { "icon": "shield-check", "title": "Review" },
      { "icon": "lock", "title": "Grant" },
      { "icon": "circle-check", "title": "Confirm" }
    ] }
  ]
}
```

## How a release moves

```visual
{
  "title": "Two-week release cycle",
  "blocks": [
    { "type": "cycle", "items": [
      { "icon": "target", "title": "Plan", "text": "Pick from the top of the backlog" },
      { "icon": "code", "title": "Build", "text": "Feature flags off by default" },
      { "icon": "flask-conical", "title": "Test", "text": "Staging for two days" },
      { "icon": "rocket", "title": "Ship", "text": "10% then 100%" }
    ] },
    { "type": "board", "items": [
      { "title": "To do", "items": ["Export to CSV", "Dark mode for charts"] },
      { "title": "In progress", "tone": "info", "items": ["Faster search", "SSO for Google Workspace", "Billing page copy"] },
      { "title": "Review", "tone": "warn", "items": ["Rate limits"] },
      { "title": "Done", "tone": "good", "items": ["Audit log", "New onboarding"] }
    ] },
    { "type": "layers", "items": [
      { "icon": "monitor", "title": "Web and mobile apps", "text": "React, React Native" },
      { "icon": "network", "title": "API gateway", "text": "Auth, rate limits" },
      { "icon": "server", "title": "Services", "text": "Go, one per domain" },
      { "icon": "database", "title": "Data", "text": "Postgres, Redis, object storage" }
    ] }
  ]
}
```

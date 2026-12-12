## Postgres or SQLite for the desktop sync

```visual
{
  "title": "Postgres or SQLite",
  "blocks": [
    { "type": "versus", "columns": ["Postgres", "SQLite"], "rows": [
      { "label": "Runs without a server", "cells": ["no", "yes"] },
      { "label": "Writers at once", "cells": ["Many", "One"] },
      { "label": "Install size", "cells": ["~80 MB", "~1 MB"] },
      ["Full-text search", "yes", "partial"]
    ] },
    { "proscons": { "pros": ["Ships inside the app", "Zero setup for users", { "title": "Fast reads", "text": "Local disk, no network" }], "cons": ["One writer at a time", "Migrations run on every device"] } },
    { "type": "venn", "items": [
      { "title": "Postgres", "items": ["Roles and grants", "Replication"] },
      { "title": "Both", "items": ["SQL", "Transactions", "JSON columns"] },
      { "title": "SQLite", "items": ["Single file", "No server"] }
    ] }
  ]
}
```

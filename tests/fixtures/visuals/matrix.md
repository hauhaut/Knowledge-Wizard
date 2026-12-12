## Which viewer opens what

```visual
{
  "title": "Format support",
  "subtitle": "Three viewers, as each one's documentation states it",
  "blocks": [
    { "type": "matrix", "columns": ["Viewer A", "Viewer B", "Viewer C"], "rows": [
      { "label": "WebP", "cells": ["yes", "yes", "yes"] },
      { "label": "AVIF", "cells": ["yes", "partial", "no"] },
      { "label": "HEIC", "cells": ["no", "yes", "partial"] },
      { "label": "RAW", "cells": ["skip", "wait", "yes"] }
    ] },
    { "type": "caption", "text": "Partial: opens, but without color profiles." }
  ]
}
```

```visual
{
  "title": "Three databases, one workload",
  "blocks": [
    { "type": "matrix", "columns": ["Throughput", "p99 latency", "Median latency", "Memory"], "rows": [
      ["Northwind DB", "41,200 tps", "19 ms", "4 ms", "9.1 GB"],
      ["Larch", "35,900 tps", "12 ms", "3 ms", "6.4 GB"],
      ["Quarry", "18,400 tps", "64 ms", "9 ms", "2.2 GB"]
    ] },
    { "type": "caption", "text": "Shaded by size within each column." }
  ]
}
```

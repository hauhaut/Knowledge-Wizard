## Which language for the new service

```visual
{
  "title": "Shortlist after the spike",
  "blocks": [
    { "type": "ranking", "items": [
      { "label": "Go", "value": "8.7", "text": "Fastest builds, smallest images" },
      { "label": "Rust", "value": "8.1", "text": "Best latency, slowest to hire for" },
      { "label": "Kotlin", "value": "6.4" },
      { "label": "Python", "value": "5.2", "text": "Too slow under the 2,000 rps target" }
    ] },
    { "type": "tags", "items": ["gRPC", "Postgres", { "label": "p99 under 20 ms", "tone": "good" }, { "label": "No new runtime on the hosts", "tone": "warn" }, "Kubernetes"] },
    { "type": "facts", "items": [
      { "label": "Spike length", "value": "2 weeks" },
      { "label": "Load target", "value": "2,000 rps" },
      { "label": "Engineers", "value": 3 },
      { "label": "Decision by", "value": "14 March" }
    ] }
  ]
}
```

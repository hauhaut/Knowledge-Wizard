## The words in the incident report

```visual
{
  "title": "Glossary",
  "blocks": [
    { "type": "terms", "items": [
      { "term": "p99 latency", "definition": "The time 99 of 100 requests finish within." },
      { "term": "Error budget", "definition": "How much failure the service level allows in a month: 43 minutes at 99.9%." },
      { "term": "Failover", "definition": "Moving traffic to the standby region." }
    ] },
    { "type": "qa", "items": [
      { "question": "Was any data lost?", "answer": "No. Writes queued during the failover and replayed within four minutes." },
      { "question": "Why did the alert fire late?", "answer": "It watched the average latency, which stayed normal while the slowest requests timed out." },
      { "question": "What changes now?", "answer": "Alerts on p99, and a failover drill every quarter." }
    ] },
    { "type": "quote", "text": "We had the right data on the dashboard; the alert was looking at the wrong line.", "by": "Mara Okafor", "title": "Site reliability lead" }
  ]
}
```

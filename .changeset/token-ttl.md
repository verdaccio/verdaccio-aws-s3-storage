---
'verdaccio-aws-s3-storage': minor
---

Add `dynamoTokenTtlSeconds`, which writes an `expires` attribute on token rows so DynamoDB TTL can reap them. Without it token rows are never deleted: `saveToken` wrote no TTL attribute, so a table with TTL enabled still kept every token a user ever minted. Unset, nothing changes.

---
'verdaccio-aws-s3-storage': patch
---

Fix `npm token` commands failing in S3-only mode on a database file written by 10.x, which has no `tokens` key.

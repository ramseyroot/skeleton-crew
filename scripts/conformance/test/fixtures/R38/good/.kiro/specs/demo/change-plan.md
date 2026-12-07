---
status: draft
---

## Strips in this spec

- profile.save
- profile.view

## Steps

| Step | Action | Used by (this spec) | Affected strips | Reason | Distinct from |
|---|---|---|---|---|---|
| db.user.setName | new | profile.save, profile.view | | | |
| db.user.solo | new | profile.save | | | |
| db.user.rename | new | profile.save, profile.view | | Shared inside one feature, so it lives in that feature | |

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
| db.user.ghost | new | profile.save, profile.view | | | |
| db.user.solo | new | profile.save | | | |
| db.user.local | new | profile.save, profile.view | | | |

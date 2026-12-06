Fixed files for Modred14/lifeinoau (based on commit 30ec67e). Copy into the repo root, keeping paths.

1. prisma/schema.prisma - restored JobShift, HustleRun, ClassTest models and Character columns sleepingSince, sleepingBed, arrivedAt (+ relations).
2. prisma/migrations/20261018010000_world_activities/migration.sql - renamed from 0261018010000_world_activities (typo, sorted before init).
   DELETE the old folder prisma/migrations/0261018010000_world_activities when applying.
3. tests/hustle.test.mjs - removed duplicated pasted content so it parses; matches current gameService.doAction.
4. tests/inv.test.mjs - added character.update to the mock tx.

-- A player can take another player's car on the road. The thief claims it with one atomic update on the victim's row (tripJackedBy), the victim is told on their next road report.
-- Ownership of the car is not touched. Defaulted: existing rows are unaffected.
ALTER TABLE "Character" ADD COLUMN "tripJackedBy" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Character" ADD COLUMN "tripJackAt" TIMESTAMP(3);

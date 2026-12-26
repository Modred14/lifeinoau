-- Rides are checked on the server. The first road report of a ride records when and where it began (tripStart*), and Skip Ride is recorded once (tripSkipAt),
-- so the fare is refused for a trip that could not have been finished in the time it took. All nullable: existing rows are unaffected.
ALTER TABLE "Character" ADD COLUMN "tripStartAt" TIMESTAMP(3);
ALTER TABLE "Character" ADD COLUMN "tripStartX" DOUBLE PRECISION;
ALTER TABLE "Character" ADD COLUMN "tripStartZ" DOUBLE PRECISION;
ALTER TABLE "Character" ADD COLUMN "tripSkipAt" TIMESTAMP(3);
ALTER TABLE "Character" ADD COLUMN "tripDriven" BOOLEAN NOT NULL DEFAULT false;

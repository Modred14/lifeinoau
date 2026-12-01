-- Group chat ticks and replies. Additive and safe for production: three new columns (with defaults or nullable) and one trigger per member table.
-- Nothing is deleted. Existing members start with "delivered up to what they have read".

ALTER TABLE "GroupMessage" ADD COLUMN "replyToId" BIGINT; -- no foreign key: old posts are trimmed, and a reply then says the original is unavailable

ALTER TABLE "FacultyGroupMember" ADD COLUMN "lastDeliveredId" BIGINT NOT NULL DEFAULT 0, ADD COLUMN "joinMsgId" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "CustomGroupMember" ADD COLUMN "lastDeliveredId" BIGINT NOT NULL DEFAULT 0, ADD COLUMN "joinMsgId" BIGINT NOT NULL DEFAULT 0;

UPDATE "FacultyGroupMember" SET "lastDeliveredId" = "lastReadId" WHERE "lastReadId" > 0;
UPDATE "CustomGroupMember" SET "lastDeliveredId" = "lastReadId" WHERE "lastReadId" > 0;

-- "joinMsgId" is the newest post that already existed when a player joined. Posts up to it are never waiting on that player, so a newcomer does not
-- turn an old message's blue ticks grey again.
CREATE OR REPLACE FUNCTION faculty_member_join_mark() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."groupId" = OLD."groupId" THEN RETURN NEW; END IF;
  END IF;
  NEW."joinMsgId" := COALESCE((SELECT max("id") FROM "GroupMessage" WHERE "facultyGroupId" = NEW."groupId"), 0);
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER faculty_member_join_mark BEFORE INSERT OR UPDATE OF "groupId" ON "FacultyGroupMember" FOR EACH ROW EXECUTE FUNCTION faculty_member_join_mark();

CREATE OR REPLACE FUNCTION custom_member_join_mark() RETURNS trigger AS $$
BEGIN
  NEW."joinMsgId" := COALESCE((SELECT max("id") FROM "GroupMessage" WHERE "customGroupId" = NEW."groupId"), 0);
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER custom_member_join_mark BEFORE INSERT ON "CustomGroupMember" FOR EACH ROW EXECUTE FUNCTION custom_member_join_mark();

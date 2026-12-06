-- P3-09: validates loyalty_programs_happy_hours_shape, which 0106 added NOT VALID. Every existing row has the column's
-- default ('{"paused": false, "notify": false, "windows": []}'), which passes. VALIDATE takes SHARE UPDATE EXCLUSIVE:
-- reads and writes go on while it scans.
-- contract: none needed (validation only; no column, type or behaviour changes).
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "loyalty_programs" VALIDATE CONSTRAINT "loyalty_programs_happy_hours_shape";

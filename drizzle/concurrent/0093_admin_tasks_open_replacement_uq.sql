CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "admin_tasks_open_replacement_uq" ON "admin_tasks" USING btree ("replacement_tag_id") WHERE "admin_tasks"."status" = 'open';

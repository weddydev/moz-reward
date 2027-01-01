CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "passkeys_credential_id_uq" ON "passkeys" USING btree ("credential_id");

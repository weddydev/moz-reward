-- TEMPORARY (T-34, removed after P6-01). Removes moz_shop_import (shop-import-role.sql) and proves it is gone. Run as
-- the superuser, inside the app database: after every dry run and import (the host script's exit trap), and by its
-- `start` and `finish` for a leftover. Safe when there is none. bootstrap.sql holds the same block.
--   psql -X -v ON_ERROR_STOP=1 -d moz -f shop-import-role-drop.sql
DO $drop_import_role$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'moz_shop_import') THEN
    REVOKE moz_shop_import FROM moz_worker;
    DROP OWNED BY moz_shop_import;
    DROP ROLE moz_shop_import;
  END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'moz_shop_import') THEN
    RAISE EXCEPTION 'moz_shop_import is still there';
  END IF;
END
$drop_import_role$;

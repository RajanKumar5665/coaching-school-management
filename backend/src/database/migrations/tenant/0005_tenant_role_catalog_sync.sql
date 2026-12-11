-- tenant/0005_tenant_role_catalog_sync.sql  (main + every dedicated database)
-- Local memberships reference edu.roles, so a dedicated database needs the central role catalogue with
-- the same UUIDs. Runtime roles may only read edu.roles; this restricted function inserts missing
-- catalogue rows (never updates or deletes). On the main database every role already exists (no-op).

CREATE OR REPLACE FUNCTION edu.sync_role_catalog(p_roles JSONB)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, edu
AS $$
DECLARE
  v_inserted INTEGER;
BEGIN
  IF jsonb_typeof(p_roles) <> 'array' OR jsonb_array_length(p_roles) > 50 THEN
    RAISE EXCEPTION 'Role catalogue payload must be an array of at most 50 roles.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO edu.roles (id, code, name, scope, description)
  SELECT r.id, r.code, r.name, r.scope::edu.role_scope, r.description
  FROM jsonb_to_recordset(p_roles) AS r(id UUID, code TEXT, name TEXT, scope TEXT, description TEXT)
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  RETURN v_inserted;
END;
$$;

REVOKE ALL ON FUNCTION edu.sync_role_catalog(JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION edu.sync_role_catalog(JSONB) TO edu_operator;

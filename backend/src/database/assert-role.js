export const assertDatabaseRole = async (client) => {
  const roleRes = await client.query(
    `SELECT current_user AS username, rolsuper, rolbypassrls
     FROM pg_roles
     WHERE rolname = current_user`,
  );
  const role = roleRes.rows[0];

  if (!role) {
    throw new Error('Could not resolve current PostgreSQL role.');
  }
  if (role.rolsuper || role.rolbypassrls) {
    throw new Error(
      `Security boot check failed: PostgreSQL role "${role.username}" must not have SUPERUSER or BYPASSRLS.`,
    );
  }

  const ownerRes = await client.query(
    `SELECT tablename
     FROM pg_tables
     WHERE schemaname = 'edu' AND tableowner = current_user
     LIMIT 1`,
  );
  if (ownerRes.rows.length > 0) {
    throw new Error(`Security boot check failed: runtime role "${role.username}" owns tables in schema "edu".`);
  }
};

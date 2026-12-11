import { queryOne, queryRows } from '../../database/query.js';

// Institute-wide staff catalogues (tenant store, RLS by institute; no branch scope).

const DEPARTMENT_SELECT = `
  SELECT d.id, d.name, d.description, d.version, d.created_at AS "createdAt",
         (SELECT count(*)::int FROM edu.teachers t
           WHERE t.institute_id = d.institute_id AND t.department_id = d.id AND t.deleted_at IS NULL) AS "teacherCount"
    FROM edu.departments d`;

const DESIGNATION_SELECT = `
  SELECT g.id, g.name, g.department_id AS "departmentId", d.name AS "departmentName", g.version,
         g.created_at AS "createdAt",
         (SELECT count(*)::int FROM edu.teachers t
           WHERE t.institute_id = g.institute_id AND t.designation_id = g.id AND t.deleted_at IS NULL) AS "teacherCount"
    FROM edu.designations g
    LEFT JOIN edu.departments d ON d.institute_id = g.institute_id AND d.id = g.department_id`;

const archiveSql = (table) => `
  UPDATE edu.${table} SET deleted_at = now(), version = version + 1
   WHERE institute_id = $1 AND id = $2 AND version = $3 AND deleted_at IS NULL RETURNING id`;

class StaffCatalogRepository {
  listDepartments(instituteId) {
    return queryRows(`${DEPARTMENT_SELECT} WHERE d.institute_id = $1 AND d.deleted_at IS NULL ORDER BY lower(d.name)`, [
      instituteId,
    ]);
  }

  findDepartment(instituteId, id) {
    return queryOne(`${DEPARTMENT_SELECT} WHERE d.institute_id = $1 AND d.id = $2 AND d.deleted_at IS NULL`, [
      instituteId,
      id,
    ]);
  }

  insertDepartment(instituteId, { name, description }) {
    return queryOne(`INSERT INTO edu.departments (institute_id, name, description) VALUES ($1, $2, $3) RETURNING id`, [
      instituteId,
      name,
      description || null,
    ]);
  }

  updateDepartment(instituteId, id, version, { name, description }) {
    return queryOne(
      `UPDATE edu.departments SET name = $4, description = $5, version = version + 1
        WHERE institute_id = $1 AND id = $2 AND version = $3 AND deleted_at IS NULL RETURNING id`,
      [instituteId, id, version, name, description || null],
    );
  }

  archiveDepartment(instituteId, id, version) {
    return queryOne(archiveSql('departments'), [instituteId, id, version]);
  }

  /** Live teachers and designations that still point at the department. */
  departmentUsage(instituteId, id) {
    return queryOne(
      `SELECT (SELECT count(*)::int FROM edu.teachers
                WHERE institute_id = $1 AND department_id = $2 AND deleted_at IS NULL) AS teachers,
              (SELECT count(*)::int FROM edu.designations
                WHERE institute_id = $1 AND department_id = $2 AND deleted_at IS NULL) AS designations`,
      [instituteId, id],
    );
  }

  listDesignations(instituteId) {
    return queryRows(
      `${DESIGNATION_SELECT} WHERE g.institute_id = $1 AND g.deleted_at IS NULL ORDER BY lower(g.name)`,
      [instituteId],
    );
  }

  findDesignation(instituteId, id) {
    return queryOne(`${DESIGNATION_SELECT} WHERE g.institute_id = $1 AND g.id = $2 AND g.deleted_at IS NULL`, [
      instituteId,
      id,
    ]);
  }

  insertDesignation(instituteId, { name, departmentId }) {
    return queryOne(
      `INSERT INTO edu.designations (institute_id, name, department_id) VALUES ($1, $2, $3) RETURNING id`,
      [instituteId, name, departmentId ?? null],
    );
  }

  updateDesignation(instituteId, id, version, { name, departmentId }) {
    return queryOne(
      `UPDATE edu.designations SET name = $4, department_id = $5, version = version + 1
        WHERE institute_id = $1 AND id = $2 AND version = $3 AND deleted_at IS NULL RETURNING id`,
      [instituteId, id, version, name, departmentId ?? null],
    );
  }

  archiveDesignation(instituteId, id, version) {
    return queryOne(archiveSql('designations'), [instituteId, id, version]);
  }

  designationUsage(instituteId, id) {
    return queryOne(
      `SELECT count(*)::int AS teachers FROM edu.teachers
        WHERE institute_id = $1 AND designation_id = $2 AND deleted_at IS NULL`,
      [instituteId, id],
    );
  }
}

export const staffCatalogRepository = new StaffCatalogRepository();

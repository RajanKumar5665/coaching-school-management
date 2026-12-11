import { createMapper } from '../../database/mapper.js';
import { queryOne, queryRows } from '../../database/query.js';

export const importJobMapper = createMapper({
  columns: [
    'id',
    'institute_id',
    'file_name',
    'storage_key',
    'status',
    'total_rows',
    'imported_rows',
    'errors',
    'attempts',
    'locked_until',
    'created_by',
    'started_at',
    'finished_at',
    'version',
    'created_at',
    'updated_at',
  ],
  hidden: ['storageKey', 'lockedUntil'],
});

const toEntity = (row, opts) => importJobMapper.toEntity(row, opts);

export const IMPORT_LOCK_SECONDS = 300;
export const IMPORT_MAX_ATTEMPTS = 5;

class StudentImportRepository {
  async create(instituteId, { fileName, storageKey, createdBy }) {
    return toEntity(
      await queryOne(
        `INSERT INTO edu.student_import_jobs (institute_id, file_name, storage_key, created_by)
         VALUES ($1, $2, $3, $4) RETURNING *`,
        [instituteId, fileName, storageKey, createdBy],
      ),
    );
  }

  async listRecent(instituteId, limit = 20) {
    const rows = await queryRows(
      `SELECT * FROM edu.student_import_jobs WHERE institute_id = $1 ORDER BY created_at DESC LIMIT $2`,
      [instituteId, limit],
    );
    return rows.map((r) => toEntity(r));
  }

  async findById(instituteId, jobId) {
    return toEntity(
      await queryOne(`SELECT * FROM edu.student_import_jobs WHERE institute_id = $1 AND id = $2`, [instituteId, jobId]),
    );
  }

  /**
   * Claims a queued job, or one whose worker lease expired, for IMPORT_LOCK_SECONDS. SKIP LOCKED keeps
   * two workers from taking the same job. Returns the job with its storage key and the creator's user id.
   */
  async claim(instituteId, jobId) {
    const row = await queryOne(
      `WITH target AS (
         SELECT id FROM edu.student_import_jobs
          WHERE institute_id = $1 AND id = $2 AND attempts < $3
            AND (status = 'QUEUED' OR (status = 'PROCESSING' AND locked_until < now()))
          FOR UPDATE SKIP LOCKED
       )
       UPDATE edu.student_import_jobs j
          SET status = 'PROCESSING', attempts = j.attempts + 1,
              locked_until = now() + make_interval(secs => $4), started_at = COALESCE(j.started_at, now()),
              version = j.version + 1, updated_at = now()
         FROM target
        WHERE j.id = target.id
        RETURNING j.*, (SELECT m.user_id FROM edu.institute_members m
                         WHERE m.institute_id = j.institute_id AND m.id = j.created_by) AS created_by_user_id`,
      [instituteId, jobId, IMPORT_MAX_ATTEMPTS, IMPORT_LOCK_SECONDS],
    );
    return toEntity(row, { includeHidden: true });
  }

  /** Jobs due for (re)processing in this institute. */
  async listDueIds(instituteId, limit = 10) {
    const rows = await queryRows(
      `SELECT id FROM edu.student_import_jobs
        WHERE institute_id = $1 AND attempts < $2
          AND (status = 'QUEUED' OR (status = 'PROCESSING' AND locked_until < now()))
        ORDER BY created_at LIMIT $3`,
      [instituteId, IMPORT_MAX_ATTEMPTS, limit],
    );
    return rows.map((r) => r.id);
  }

  /** Jobs that exhausted their attempts while still unfinished. */
  async failExhausted(instituteId) {
    return queryRows(
      `UPDATE edu.student_import_jobs
          SET status = 'FAILED', finished_at = now(), locked_until = NULL, version = version + 1, updated_at = now(),
              errors = '[{"row":null,"message":"The import could not be processed. Please upload the file again."}]'::jsonb
        WHERE institute_id = $1 AND status = 'PROCESSING' AND attempts >= $2 AND locked_until < now()
        RETURNING id`,
      [instituteId, IMPORT_MAX_ATTEMPTS],
    );
  }

  async finish(instituteId, jobId, { status, totalRows, importedRows, errors }) {
    return toEntity(
      await queryOne(
        `UPDATE edu.student_import_jobs
            SET status = $3, total_rows = $4, imported_rows = $5, errors = $6::jsonb,
                finished_at = now(), locked_until = NULL, version = version + 1, updated_at = now()
          WHERE institute_id = $1 AND id = $2 AND status = 'PROCESSING'
          RETURNING *`,
        [instituteId, jobId, status, totalRows, importedRows, JSON.stringify(errors)],
      ),
    );
  }

  /** Live academic names for resolving the human-readable columns of an import file. */
  async academicNames(instituteId) {
    // Sequential on purpose: a transaction has one client.
    const live = (sql) => queryRows(`${sql} WHERE institute_id = $1 AND deleted_at IS NULL`, [instituteId]);
    const sessions = await live('SELECT id, name, is_current FROM edu.academic_sessions');
    const standards = await live('SELECT id, name FROM edu.standards');
    const sections = await live('SELECT id, name, standard_id FROM edu.sections');
    const courses = await live('SELECT id, name FROM edu.courses');
    const batches = await live('SELECT id, name, course_id FROM edu.batches');
    return { sessions, standards, sections, courses, batches };
  }
}

export const studentImportRepository = new StudentImportRepository();

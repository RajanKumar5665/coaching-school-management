import { queryOne, queryRows } from '../../database/query.js';
import { buildPaginationMeta, normalizePagination } from '../../database/sql.js';

// Tenant store. RLS: institute policy plus branch scope (from the student, else the subject, else the
// member's write branch). Rows are never deleted; a guard trigger keeps the generated part unchanged.

const SELECT = `
  SELECT g.id, g.purpose, g.subject_id AS "subjectId", sub.name AS "subjectName", g.student_id AS "studentId",
         g.requested_by AS "requestedBy", u.full_name AS "requestedByName", g.file_name AS "fileName",
         g.file_bytes AS "fileBytes", g.params, g.status, g.title, g.questions, g.model,
         g.input_tokens AS "inputTokens", g.output_tokens AS "outputTokens", g.error_code AS "errorCode",
         g.saved_indexes AS "savedIndexes", g.answers, g.score::float8 AS score, g.max_score::float8 AS "maxScore",
         g.submitted_at AS "submittedAt", g.created_at AS "createdAt"
    FROM edu.ai_question_generations g
    LEFT JOIN edu.subjects sub ON sub.institute_id = g.institute_id AND sub.id = g.subject_id
    LEFT JOIN edu.users u ON u.id = g.requested_by`;

class AiQuestionRepository {
  insert(instituteId, v) {
    return queryOne(
      `INSERT INTO edu.ai_question_generations
         (institute_id, purpose, subject_id, student_id, requested_by, file_name, file_bytes, file_sha256, params,
          status, title, questions, model, input_tokens, output_tokens, error_code)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12::jsonb, $13, $14, $15, $16)
       RETURNING id`,
      [
        instituteId,
        v.purpose,
        v.subjectId ?? null,
        v.studentId ?? null,
        v.requestedBy,
        v.fileName,
        v.fileBytes,
        v.fileSha256,
        JSON.stringify(v.params),
        v.status,
        v.title ?? null,
        JSON.stringify(v.questions ?? []),
        v.model ?? null,
        v.inputTokens ?? 0,
        v.outputTokens ?? 0,
        v.errorCode ?? null,
      ],
    );
  }

  findById(instituteId, id) {
    return queryOne(`${SELECT} WHERE g.institute_id = $1 AND g.id = $2`, [instituteId, id]);
  }

  lock(instituteId, id) {
    return queryOne(`SELECT id FROM edu.ai_question_generations WHERE institute_id = $1 AND id = $2 FOR UPDATE`, [
      instituteId,
      id,
    ]);
  }

  /** Staff list (question bank drafts) or one student's practice quizzes, newest first, without questions. */
  async paginate(instituteId, { purpose, studentId = null, subjectId = null, page: p, limit: l }) {
    const { page, limit, offset } = normalizePagination({ page: p, limit: l });
    const params = [instituteId, purpose, studentId, subjectId];
    const where = `WHERE g.institute_id = $1 AND g.purpose = $2
                     AND ($3::uuid IS NULL OR g.student_id = $3) AND ($4::uuid IS NULL OR g.subject_id = $4)`;
    const [rows, total] = await Promise.all([
      queryRows(
        `SELECT g.id, g.purpose, g.subject_id AS "subjectId", sub.name AS "subjectName", g.file_name AS "fileName",
                g.status, g.title, jsonb_array_length(g.questions) AS "questionCount", g.error_code AS "errorCode",
                cardinality(g.saved_indexes) AS "savedCount", g.score::float8 AS score,
                g.max_score::float8 AS "maxScore", g.submitted_at AS "submittedAt", g.created_at AS "createdAt",
                u.full_name AS "requestedByName"
           FROM edu.ai_question_generations g
           LEFT JOIN edu.subjects sub ON sub.institute_id = g.institute_id AND sub.id = g.subject_id
           LEFT JOIN edu.users u ON u.id = g.requested_by
          ${where}
          ORDER BY g.created_at DESC, g.id
          LIMIT ${limit} OFFSET ${offset}`,
        params,
      ),
      queryOne(`SELECT count(*)::int AS total FROM edu.ai_question_generations g ${where}`, params),
    ]);
    return { items: rows, pagination: buildPaginationMeta({ page, limit, total: total.total }) };
  }

  /**
   * Generations that count towards a limit: the institute's question-bank drafts this calendar month, or a
   * student's practice quizzes today (India time). Every stored row was answered by the provider.
   */
  usage(instituteId, { purpose, studentId = null }) {
    return queryOne(
      `SELECT count(*)::int AS used
         FROM edu.ai_question_generations
        WHERE institute_id = $1 AND purpose = $2 AND ($3::uuid IS NULL OR student_id = $3)
          AND (created_at AT TIME ZONE 'Asia/Kolkata') >=
              date_trunc(CASE WHEN $2 = 'BANK' THEN 'month' ELSE 'day' END, now() AT TIME ZONE 'Asia/Kolkata')`,
      [instituteId, purpose, studentId],
    );
  }

  markSaved(instituteId, id, indexes) {
    return queryOne(
      `UPDATE edu.ai_question_generations
          SET saved_indexes = (SELECT array_agg(DISTINCT i ORDER BY i) FROM unnest(saved_indexes || $3::int[]) AS i)
        WHERE institute_id = $1 AND id = $2
        RETURNING saved_indexes AS "savedIndexes"`,
      [instituteId, id, indexes],
    );
  }

  submitPractice(instituteId, id, { answers, score, maxScore }) {
    return queryOne(
      `UPDATE edu.ai_question_generations
          SET answers = $3::jsonb, score = $4, max_score = $5, submitted_at = now()
        WHERE institute_id = $1 AND id = $2 AND submitted_at IS NULL
        RETURNING id`,
      [instituteId, id, JSON.stringify(answers), score, maxScore],
    );
  }
}

export const aiQuestionRepository = new AiQuestionRepository();

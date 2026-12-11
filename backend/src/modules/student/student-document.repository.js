import { createMapper } from '../../database/mapper.js';
import { queryOne, queryRows } from '../../database/query.js';

export const studentDocumentMapper = createMapper({
  columns: [
    'id',
    'institute_id',
    'student_id',
    'document_type',
    'title',
    'storage_key',
    'content_type',
    'size_bytes',
    'sha256',
    'uploaded_by',
    'deleted_at',
    'version',
    'created_at',
    'updated_at',
  ],
  // The storage key never leaves the server; clients get short-lived download links instead.
  hidden: ['storageKey', 'deletedAt'],
});

const toEntity = (row, opts) => studentDocumentMapper.toEntity(row, opts);

class StudentDocumentRepository {
  async create(instituteId, doc) {
    const row = await queryOne(
      `INSERT INTO edu.student_documents
         (institute_id, student_id, document_type, title, storage_key, content_type, size_bytes, sha256, uploaded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [
        instituteId,
        doc.studentId,
        doc.documentType,
        doc.title,
        doc.storageKey,
        doc.contentType,
        doc.sizeBytes,
        doc.sha256,
        doc.uploadedBy,
      ],
    );
    return toEntity(row);
  }

  async listForStudent(instituteId, studentId) {
    const rows = await queryRows(
      `SELECT * FROM edu.student_documents
        WHERE institute_id = $1 AND student_id = $2 AND deleted_at IS NULL
        ORDER BY (document_type = 'PHOTO') DESC, created_at DESC`,
      [instituteId, studentId],
    );
    return rows.map((r) => toEntity(r));
  }

  /** Includes the storage key (server-side use only). */
  async findLive(instituteId, studentId, documentId) {
    const row = await queryOne(
      `SELECT * FROM edu.student_documents
        WHERE institute_id = $1 AND student_id = $2 AND id = $3 AND deleted_at IS NULL`,
      [instituteId, studentId, documentId],
    );
    return toEntity(row, { includeHidden: true });
  }

  /** Includes the storage key (server-side use only). */
  async findLivePhoto(instituteId, studentId) {
    const row = await queryOne(
      `SELECT * FROM edu.student_documents
        WHERE institute_id = $1 AND student_id = $2 AND document_type = 'PHOTO' AND deleted_at IS NULL
        FOR UPDATE`,
      [instituteId, studentId],
    );
    return toEntity(row, { includeHidden: true });
  }

  /** Soft delete with optimistic locking (version null = archive unconditionally, e.g. photo replacement). */
  async archive(instituteId, documentId, version = null) {
    const row = await queryOne(
      `UPDATE edu.student_documents
          SET deleted_at = now(), version = version + 1, updated_at = now()
        WHERE institute_id = $1 AND id = $2 AND deleted_at IS NULL AND ($3::int IS NULL OR version = $3)
        RETURNING *`,
      [instituteId, documentId, version],
    );
    return toEntity(row);
  }
}

export const studentDocumentRepository = new StudentDocumentRepository();

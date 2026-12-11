import { queryOne, queryRows } from '../../database/query.js';

// Tenant store. Every query is for one student (the signed-in one); RLS limits it to the institute and the
// student's branch on top.

const FEED_DAYS = 60;

class StudentPortalRepository {
  seenAt(instituteId, studentId) {
    return queryOne(
      `SELECT notifications_seen_at AS "seenAt" FROM edu.student_portal_state
        WHERE institute_id = $1 AND student_id = $2`,
      [instituteId, studentId],
    );
  }

  markSeen(instituteId, studentId) {
    return queryOne(
      `INSERT INTO edu.student_portal_state (institute_id, student_id, notifications_seen_at)
       VALUES ($1, $2, now())
       ON CONFLICT (institute_id, student_id) DO UPDATE SET notifications_seen_at = now()
       RETURNING notifications_seen_at AS "seenAt"`,
      [instituteId, studentId],
    );
  }

  /** Recent events about this student for the notification list (newest first, last 60 days). */
  activity(instituteId, { studentId, sectionId, batchIds }) {
    return queryRows(
      `SELECT * FROM (
         SELECT 'HOMEWORK_ASSIGNED' AS kind, h.id::text AS ref, h.created_at AS at,
                h.title AS title, sub.name || ' · due ' || to_char(h.due_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon, HH24:MI') AS detail
           FROM edu.homework h
           JOIN edu.subjects sub ON sub.institute_id = h.institute_id AND sub.id = h.subject_id
          WHERE h.institute_id = $1 AND h.deleted_at IS NULL AND h.status = 'OPEN'
            AND (h.section_id = $3 OR h.batch_id = ANY ($4::uuid[]))
            AND h.created_at > now() - make_interval(days => $5)
         UNION ALL
         SELECT CASE x.status WHEN 'RETURNED' THEN 'HOMEWORK_RETURNED' ELSE 'HOMEWORK_REVIEWED' END, h.id::text,
                x.reviewed_at, h.title,
                CASE WHEN x.marks IS NOT NULL THEN 'Marks ' || trim(to_char(x.marks, 'FM999990.##'))
                          || COALESCE(' / ' || trim(to_char(h.max_marks, 'FM999990.##')), '')
                     ELSE NULL END
           FROM edu.homework_submissions x
           JOIN edu.homework h ON h.institute_id = x.institute_id AND h.id = x.homework_id AND h.deleted_at IS NULL
          WHERE x.institute_id = $1 AND x.student_id = $2 AND x.reviewed_at IS NOT NULL
            AND x.status IN ('REVIEWED', 'RETURNED') AND x.reviewed_at > now() - make_interval(days => $5)
         UNION ALL
         SELECT 'RESULT_PUBLISHED', r.exam_id::text, r.published_at, e.name,
                trim(to_char(r.percentage, 'FM9990.##')) || '%' || COALESCE(' · grade ' || r.grade, '')
           FROM edu.exam_results r
           JOIN edu.exams e ON e.institute_id = r.institute_id AND e.id = r.exam_id AND e.status = 'PUBLISHED'
          WHERE r.institute_id = $1 AND r.student_id = $2 AND r.superseded_at IS NULL
            AND r.published_at > now() - make_interval(days => $5)
         UNION ALL
         SELECT 'CERTIFICATE_ISSUED', d.id::text, d.issued_at, d.document_type, d.document_number
           FROM edu.issued_documents d
          WHERE d.institute_id = $1 AND d.student_id = $2 AND d.status = 'ISSUED'
            AND d.issued_at > now() - make_interval(days => $5)
         UNION ALL
         SELECT 'FEE_INVOICE', i.id::text, i.created_at, i.description,
                'Due ' || to_char(i.due_date, 'DD Mon YYYY')
           FROM edu.invoices i
          WHERE i.institute_id = $1 AND i.student_id = $2 AND i.status <> 'CANCELLED'
            AND i.created_at > now() - make_interval(days => $5)
         UNION ALL
         SELECT 'FEE_PAID', p.id::text, p.paid_at, i.description, COALESCE(r.receipt_number, i.invoice_number)
           FROM edu.payment_transactions p
           JOIN edu.invoices i ON i.institute_id = p.institute_id AND i.id = p.invoice_id
           LEFT JOIN edu.fee_receipts r ON r.institute_id = p.institute_id AND r.payment_transaction_id = p.id
          WHERE p.institute_id = $1 AND p.student_id = $2 AND p.paid_at > now() - make_interval(days => $5)
       ) feed
       WHERE at IS NOT NULL AND at <= now()
       ORDER BY at DESC
       LIMIT 60`,
      [instituteId, studentId, sectionId ?? null, batchIds, FEED_DAYS],
    );
  }

  /** Paise amounts on the student's invoices; open ones first by due date, then the rest newest first. */
  invoices(instituteId, studentId) {
    return queryRows(
      `SELECT i.id, i.invoice_number AS "invoiceNumber", i.description, to_char(i.due_date, 'YYYY-MM-DD') AS "dueDate",
              i.gross_paise AS "grossPaise", i.discount_paise AS "discountPaise", i.late_fee_paise AS "lateFeePaise",
              i.paid_paise AS "paidPaise",
              (i.gross_paise - i.discount_paise + i.late_fee_paise - i.paid_paise)::bigint AS "balancePaise",
              i.status, c.name AS "categoryName"
         FROM edu.invoices i
         LEFT JOIN edu.fee_categories c ON c.institute_id = i.institute_id AND c.id = i.category_id
        WHERE i.institute_id = $1 AND i.student_id = $2
        ORDER BY (i.status IN ('UNPAID', 'PARTIALLY_PAID')) DESC,
                 CASE WHEN i.status IN ('UNPAID', 'PARTIALLY_PAID') THEN i.due_date END ASC,
                 i.created_at DESC
        LIMIT 200`,
      [instituteId, studentId],
    );
  }

  /** Monthly totals of the student's attendance marks (India dates). */
  attendanceTotals(instituteId, studentId, from, to) {
    return queryOne(
      `SELECT count(*) FILTER (WHERE status = 'PRESENT')::int AS present,
              count(*) FILTER (WHERE status = 'LATE')::int AS late,
              count(*) FILTER (WHERE status = 'ABSENT')::int AS absent,
              count(*)::int AS marked
         FROM edu.student_attendance
        WHERE institute_id = $1 AND student_id = $2 AND attendance_date BETWEEN $3 AND $4`,
      [instituteId, studentId, from, to],
    );
  }
}

export const studentPortalRepository = new StudentPortalRepository();

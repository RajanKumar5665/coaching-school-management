// API field -> column for fields a staff member may set on a student.
export const STUDENT_MUTABLE_COLUMNS = Object.freeze({
  fullName: 'full_name',
  gender: 'gender',
  dateOfBirth: 'date_of_birth',
  email: 'email',
  phone: 'phone',
  address: 'address',
  admissionDate: 'admission_date',
  academicSessionId: 'academic_session_id',
  standardId: 'standard_id',
  sectionId: 'section_id',
  courseId: 'course_id',
  batchId: 'batch_id',
  rollNumber: 'roll_number',
});

export const STUDENT_SORTABLE = Object.freeze({
  createdAt: 's.created_at',
  fullName: 's.full_name',
  studentCode: 's.student_code',
  admissionDate: 's.admission_date',
  rollNumber: 's.roll_number',
});

export const STUDENT_STATUS = Object.freeze({
  ACTIVE: 'ACTIVE',
  TRANSFERRED: 'TRANSFERRED',
  WITHDRAWN: 'WITHDRAWN',
  ALUMNI: 'ALUMNI',
});

export const GENDERS = Object.freeze(['MALE', 'FEMALE', 'OTHER', 'UNDISCLOSED']);
export const PARENT_RELATIONS = Object.freeze(['FATHER', 'MOTHER', 'GUARDIAN', 'OTHER']);

// URL segment -> repository key. School mode uses sessions/standards/sections;
// coaching mode uses courses/batches; subjects belong to either.
export const ACADEMIC_ENTITIES = Object.freeze(['sessions', 'standards', 'sections', 'courses', 'batches', 'subjects']);

export const ACADEMIC_LABELS = Object.freeze({
  sessions: 'academic_session',
  standards: 'standard',
  sections: 'section',
  courses: 'course',
  batches: 'batch',
  subjects: 'subject',
});

// Filters accepted on list endpoints per entity.
export const ACADEMIC_FILTERS = Object.freeze({
  sections: ['standardId'],
  batches: ['courseId'],
  subjects: ['standardId', 'courseId'],
});

import Joi from 'joi';

import { paginationQuerySchema, uuidSchema } from '../../shared/validators/common.validator.js';

const version = Joi.number().integer().min(1);
const marks = Joi.number().precision(2).min(0).max(1000);
const isoDate = Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/);

export const EXAM_TYPES = Object.freeze(['UNIT_TEST', 'TERM', 'HALF_YEARLY', 'ANNUAL', 'MOCK', 'OTHER']);
export const EXAM_STATUSES = Object.freeze(['DRAFT', 'MARKS_ENTRY', 'REVIEW', 'PUBLISHED']);

const band = Joi.object({
  grade: Joi.string().trim().min(1).max(8).required(),
  minPercent: Joi.number().precision(2).min(0).max(100).required(),
  gradePoint: Joi.number().precision(2).min(0).max(10).allow(null),
  remark: Joi.string().trim().max(60).allow('', null),
});

export const createScaleSchema = Joi.object({
  name: Joi.string().trim().min(2).max(80).required(),
  isDefault: Joi.boolean().default(false),
  bands: Joi.array().items(band).min(1).max(20).required(),
});

export const updateScaleSchema = Joi.object({
  version: version.required(),
  name: Joi.string().trim().min(2).max(80),
  isDefault: Joi.boolean(),
  bands: Joi.array().items(band).min(1).max(20),
}).min(2);

export const scaleParamSchema = Joi.object({ scaleId: uuidSchema.required() });

export const listExamsQuerySchema = paginationQuerySchema(['startsOn', 'createdAt', 'name']).keys({
  status: Joi.string().valid(...EXAM_STATUSES),
  standardId: uuidSchema,
  courseId: uuidSchema,
  academicSessionId: uuidSchema,
  search: Joi.string().trim().max(80).allow(''),
});

export const createExamSchema = Joi.object({
  name: Joi.string().trim().min(2).max(120).required(),
  examType: Joi.string()
    .valid(...EXAM_TYPES)
    .default('TERM'),
  academicSessionId: uuidSchema,
  standardId: uuidSchema,
  courseId: uuidSchema,
  batchId: uuidSchema,
  gradingScaleId: uuidSchema,
  startsOn: isoDate.required(),
  endsOn: isoDate.required(),
  resultNote: Joi.string().trim().max(500).allow(''),
})
  .xor('standardId', 'courseId')
  .with('batchId', 'courseId')
  .custom((value, helpers) =>
    value.endsOn < value.startsOn ? helpers.message('The exam cannot end before it starts.') : value,
  );

export const updateExamSchema = Joi.object({
  version: version.required(),
  name: Joi.string().trim().min(2).max(120),
  examType: Joi.string().valid(...EXAM_TYPES),
  academicSessionId: uuidSchema.allow(null),
  standardId: uuidSchema.allow(null),
  courseId: uuidSchema.allow(null),
  batchId: uuidSchema.allow(null),
  gradingScaleId: uuidSchema.allow(null),
  startsOn: isoDate,
  endsOn: isoDate,
  resultNote: Joi.string().trim().max(500).allow('', null),
}).min(2);

export const examParamSchema = Joi.object({ examId: uuidSchema.required() });
export const paperParamSchema = Joi.object({ examId: uuidSchema.required(), paperId: uuidSchema.required() });
export const studentResultParamSchema = Joi.object({
  examId: uuidSchema.required(),
  studentId: uuidSchema.required(),
});
export const versionBodySchema = Joi.object({ version: version.required() });

const paperFields = {
  examDate: isoDate.allow(null),
  startTime: Joi.string()
    .pattern(/^([01]\d|2[0-3]):[0-5]\d$/)
    .allow(null),
  maxMarks: marks.greater(0),
  passMarks: marks,
  displayOrder: Joi.number().integer().min(0).max(100),
};

// Online papers: students answer within a window; each attempt lasts at most durationMinutes.
const onlineFields = {
  durationMinutes: Joi.number().integer().min(1).max(600),
  opensAt: Joi.date().iso(),
  closesAt: Joi.date().iso(),
  shuffleQuestions: Joi.boolean(),
};
const windowOrder = (value, helpers) =>
  value.opensAt && value.closesAt && value.closesAt <= value.opensAt
    ? helpers.message('The test must close after it opens.')
    : value;
const online = (schema) => schema.when('mode', { is: 'ONLINE', then: Joi.required(), otherwise: Joi.forbidden() });

export const PAPER_MODES = Object.freeze(['OFFLINE', 'ONLINE']);

export const createPaperSchema = Joi.object({
  subjectId: uuidSchema.required(),
  ...paperFields,
  maxMarks: paperFields.maxMarks.required(),
  passMarks: paperFields.passMarks.required(),
  mode: Joi.string()
    .valid(...PAPER_MODES)
    .default('OFFLINE'),
  durationMinutes: online(onlineFields.durationMinutes),
  opensAt: online(onlineFields.opensAt),
  closesAt: online(onlineFields.closesAt),
  shuffleQuestions: onlineFields.shuffleQuestions.when('mode', { is: 'ONLINE', otherwise: Joi.forbidden() }),
}).custom(windowOrder);

export const updatePaperSchema = Joi.object({ version: version.required(), ...paperFields, ...onlineFields })
  .min(2)
  .custom(windowOrder);

export const statusSchema = Joi.object({
  status: Joi.string().valid('MARKS_ENTRY', 'REVIEW').required(),
  version: version.required(),
});

export const withdrawSchema = Joi.object({
  version: version.required(),
  reason: Joi.string().trim().min(5).max(500).required(),
});

export const sheetQuerySchema = Joi.object({ sectionId: uuidSchema, batchId: uuidSchema }).xor('sectionId', 'batchId');

export const saveMarksSchema = Joi.object({
  sectionId: uuidSchema,
  batchId: uuidSchema,
  entries: Joi.array()
    .items(
      Joi.object({
        studentId: uuidSchema.required(),
        marks: marks.allow(null),
        isAbsent: Joi.boolean().default(false),
        remarks: Joi.string().trim().max(200).allow('', null),
        version: version.allow(null),
      }),
    )
    .min(1)
    .max(500)
    .required(),
}).xor('sectionId', 'batchId');

// Public result check (signed out).
const instituteCode = Joi.string()
  .trim()
  .pattern(/^[A-Za-z]{2,10}-\d{1,10}$/)
  .required();

export const publicLookupSchema = Joi.object({
  instituteCode,
  studentCode: Joi.string().trim().min(1).max(40).required(),
  dateOfBirth: isoDate.required(),
});

export const publicVerifyParamSchema = Joi.object({
  instituteCode,
  verificationCode: Joi.string()
    .trim()
    .pattern(/^[A-Za-z2-9]{12}$/)
    .required(),
});

// Question bank and online tests.
export const QUESTION_TYPES = Object.freeze(['SINGLE', 'MULTIPLE', 'TRUE_FALSE', 'NUMERIC']);
export const DIFFICULTIES = Object.freeze(['EASY', 'MEDIUM', 'HARD']);

// Choice questions: option letters (A, B, ...); true/false: a boolean; numeric: { value, tolerance }.
const correct = Joi.alternatives().try(
  Joi.boolean(),
  Joi.string()
    .trim()
    .uppercase()
    .pattern(/^[A-H]$/),
  Joi.array()
    .items(
      Joi.string()
        .trim()
        .uppercase()
        .pattern(/^[A-H]$/),
    )
    .min(1)
    .max(8),
  Joi.object({ value: Joi.number().required(), tolerance: Joi.number().min(0).default(0) }),
);
const questionFields = {
  text: Joi.string().trim().min(3).max(4000),
  options: Joi.array().items(Joi.string().trim().min(1).max(500)).max(8),
  correct,
  explanation: Joi.string().trim().max(2000).allow('', null),
  marks: Joi.number().precision(2).greater(0).max(100),
  negativeMarks: Joi.number().precision(2).min(0).max(100),
  difficulty: Joi.string().valid(...DIFFICULTIES),
  topic: Joi.string().trim().max(120).allow('', null),
};

export const listQuestionsQuerySchema = paginationQuerySchema(['createdAt']).keys({
  subjectId: uuidSchema,
  questionType: Joi.string().valid(...QUESTION_TYPES),
  difficulty: Joi.string().valid(...DIFFICULTIES),
  search: Joi.string().trim().max(80).allow(''),
  includeInactive: Joi.boolean().default(false),
});

export const createQuestionSchema = Joi.object({
  subjectId: uuidSchema.required(),
  questionType: Joi.string()
    .valid(...QUESTION_TYPES)
    .required(),
  ...questionFields,
  text: questionFields.text.required(),
  correct: questionFields.correct.required(),
  marks: questionFields.marks.default(1),
  negativeMarks: questionFields.negativeMarks.default(0),
  difficulty: questionFields.difficulty.default('MEDIUM'),
});

export const updateQuestionSchema = Joi.object({
  version: version.required(),
  ...questionFields,
  isActive: Joi.boolean(),
}).min(2);

export const questionParamSchema = Joi.object({ questionId: uuidSchema.required() });

export const addPaperQuestionsSchema = Joi.object({
  questionIds: Joi.array().items(uuidSchema).min(1).max(200).unique().required(),
});

export const paperQuestionParamSchema = Joi.object({
  examId: uuidSchema.required(),
  paperId: uuidSchema.required(),
  paperQuestionId: uuidSchema.required(),
});

// Student portal.
export const studentPaperParamSchema = Joi.object({ paperId: uuidSchema.required() });
export const attemptParamSchema = Joi.object({ attemptId: uuidSchema.required() });
export const saveAnswerSchema = Joi.object({
  paperQuestionId: uuidSchema.required(),
  // null clears the answer; its shape is checked against the question.
  answer: Joi.object({
    key: Joi.string().trim().max(1).allow('', null),
    keys: Joi.array().items(Joi.string().trim().max(1)).max(8),
    value: Joi.alternatives().try(Joi.boolean(), Joi.number(), Joi.string().trim().max(40).allow('')).allow(null),
  })
    .allow(null)
    .required(),
});

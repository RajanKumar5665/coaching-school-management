import Joi from 'joi';

import { paginationQuerySchema, uuidSchema } from '../../shared/validators/common.validator.js';
import { DIFFICULTIES, QUESTION_TYPES } from '../examination/examination.validation.js';

// Multipart form fields arrive as strings: question types may be "SINGLE,MULTIPLE" or repeated fields.
const questionTypes = Joi.alternatives()
  .try(
    Joi.array()
      .items(Joi.string().valid(...QUESTION_TYPES))
      .min(1)
      .unique(),
    Joi.string()
      .trim()
      .custom((value, helpers) => {
        const list = [
          ...new Set(
            value
              .split(',')
              .map((t) => t.trim().toUpperCase())
              .filter(Boolean),
          ),
        ];
        if (!list.length || list.some((t) => !QUESTION_TYPES.includes(t))) return helpers.error('any.invalid');
        return list;
      }),
  )
  .default(['SINGLE'])
  .messages({ 'any.invalid': `questionTypes must be some of ${QUESTION_TYPES.join(', ')}.` });

const common = {
  questionTypes,
  difficulty: Joi.string()
    .valid(...DIFFICULTIES, 'MIXED')
    .default('MIXED'),
  focus: Joi.string().trim().max(300).allow('').default(''),
};

export const generateBankSchema = Joi.object({
  subjectId: uuidSchema.required(),
  count: Joi.number().integer().min(1).max(30).default(10),
  ...common,
});

export const generatePracticeSchema = Joi.object({
  count: Joi.number().integer().min(3).max(20).default(10),
  ...common,
});

export const generationParamSchema = Joi.object({ generationId: uuidSchema.required() });

export const listGenerationsQuerySchema = paginationQuerySchema(['createdAt']).keys({
  subjectId: uuidSchema,
});

export const saveToBankSchema = Joi.object({
  indexes: Joi.array().items(Joi.number().integer().min(0).max(29)).min(1).max(30).unique().required(),
  marks: Joi.number().precision(2).greater(0).max(100).default(1),
  negativeMarks: Joi.number().precision(2).min(0).max(100).default(0),
});

export const submitPracticeSchema = Joi.object({
  answers: Joi.array()
    .items(
      Joi.object({
        index: Joi.number().integer().min(0).max(29).required(),
        answer: Joi.object().allow(null).required(),
      }),
    )
    .max(30)
    .unique('index')
    .required(),
});

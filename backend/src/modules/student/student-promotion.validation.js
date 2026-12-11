import Joi from 'joi';

import { uuidSchema } from '../../shared/validators/common.validator.js';

export const promoteSectionSchema = Joi.object({
  fromSectionId: uuidSchema.required(),
  toSessionId: uuidSchema,
  toSectionId: uuidSchema,
  // Defaults to the student's current section.
  detainSectionId: uuidSchema,
  students: Joi.array()
    .items(
      Joi.object({
        studentId: uuidSchema.required(),
        action: Joi.string().valid('PROMOTE', 'DETAIN', 'GRADUATE').required(),
      }),
    )
    .min(1)
    .max(300)
    .unique('studentId')
    .required(),
});

export const promotionHistoryQuerySchema = Joi.object({ sessionId: uuidSchema });

export const rollNumbersSchema = Joi.object({
  sectionId: uuidSchema,
  batchId: uuidSchema,
  order: Joi.string().valid('NAME', 'ADMISSION').default('NAME'),
}).xor('sectionId', 'batchId');

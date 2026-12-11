import Joi from 'joi';

import { MODULES } from '../../shared/constants/app.constants.js';

export const moduleCodeSchema = Joi.string().valid(...Object.values(MODULES));

export const setModulesSchema = Joi.object({
  modules: Joi.array()
    .items(
      Joi.object({
        moduleCode: moduleCodeSchema.required(),
        state: Joi.string().valid('ENABLED', 'DISABLED').required(),
      }),
    )
    .min(1)
    .max(Object.keys(MODULES).length)
    .unique('moduleCode')
    .required(),
});

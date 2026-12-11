import Joi from 'joi';

import { MAX_PAGE_SIZE } from '../constants/app.constants.js';

export const uuidSchema = Joi.string()
  .uuid({ version: ['uuidv4'] })
  .trim();

export const emailSchema = Joi.string()
  .trim()
  .lowercase()
  .email({ tlds: { allow: false } })
  .max(255);

export const mobileInSchema = Joi.string()
  .trim()
  .pattern(/^[6-9]\d{9}$/)
  .messages({ 'string.pattern.base': 'Mobile number must be a valid 10-digit Indian mobile number.' });

export const passwordSchema = Joi.string()
  .min(8)
  .max(128)
  .pattern(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).+$/)
  .messages({
    'string.pattern.base': 'Password must contain uppercase, lowercase, digit, and special character.',
  });

export const paginationQuerySchema = (sortableKeys = ['createdAt']) =>
  Joi.object({
    page: Joi.number().integer().min(1).max(10_000).default(1),
    limit: Joi.number().integer().min(1).max(MAX_PAGE_SIZE).default(20),
    sortBy: Joi.string()
      .trim()
      .valid(...sortableKeys)
      .default(sortableKeys[0]),
    sortOrder: Joi.string().trim().lowercase().valid('asc', 'desc').default('desc'),
  });

/** Calendar date 'YYYY-MM-DD' that must be a real date. Kept as a string (Joi.isoDate() would rewrite it). */
export const isoDateOnlySchema = Joi.string()
  .pattern(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/)
  .custom((value, helpers) => {
    const d = new Date(`${value}T00:00:00Z`);
    return d.toISOString().slice(0, 10) === value ? value : helpers.message('must be a valid calendar date');
  });

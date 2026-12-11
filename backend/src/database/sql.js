import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '../shared/constants/app.constants.js';

export const buildOrderBy = (sortBy, sortOrder = 'desc', sortableMap = {}, defaultColumn = 'created_at') => {
  const column = sortableMap[sortBy] || sortableMap[defaultColumn] || defaultColumn;
  const dir = String(sortOrder).toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  return `ORDER BY ${column} ${dir}`;
};

export const normalizePagination = ({ page = 1, limit = DEFAULT_PAGE_SIZE } = {}) => {
  const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
  const safeLimit = Math.min(MAX_PAGE_SIZE, Math.max(1, Number.parseInt(limit, 10) || DEFAULT_PAGE_SIZE));
  const offset = (safePage - 1) * safeLimit;
  return { page: safePage, limit: safeLimit, offset };
};

export const buildPaginationMeta = ({ page, limit, total }) => {
  const totalItems = Number(total) || 0;
  const totalPages = Math.max(1, Math.ceil(totalItems / limit));
  return {
    page,
    limit,
    totalItems,
    totalPages,
    hasNextPage: page < totalPages,
    hasPrevPage: page > 1,
  };
};

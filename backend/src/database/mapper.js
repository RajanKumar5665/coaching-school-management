const toCamel = (str) => str.replace(/_([a-z])/g, (_, ch) => ch.toUpperCase());

export const createMapper = ({ columns, hidden = [] } = {}) => {
  const hiddenSet = new Set(hidden);
  const dbToApp = new Map();
  const appToDb = new Map();

  for (const col of columns) {
    const appKey = toCamel(col);
    dbToApp.set(col, appKey);
    appToDb.set(appKey, col);
  }

  const toEntity = (row, { includeHidden = false } = {}) => {
    if (!row) {
      return null;
    }
    const entity = {};
    for (const [dbCol, value] of Object.entries(row)) {
      if (dbCol === '_total_count') {
        continue;
      }
      const appKey = dbToApp.get(dbCol) || toCamel(dbCol);
      if (!includeHidden && (hiddenSet.has(appKey) || hiddenSet.has(dbCol))) {
        continue;
      }
      entity[appKey] = value;
    }
    return entity;
  };

  const toColumn = (appKey) => appToDb.get(appKey) || null;

  return Object.freeze({ toEntity, toColumn, columns, hiddenSet });
};

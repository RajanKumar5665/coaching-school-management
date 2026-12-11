export const sendSuccess = (res, { statusCode = 200, message = 'OK', data = {}, meta = undefined } = {}) => {
  const payload = {
    success: true,
    message,
    data,
  };
  if (meta !== undefined) {
    payload.meta = meta;
  }
  return res.status(statusCode).json(payload);
};

export const sendPaginated = (res, { message = 'OK', items = [], pagination, statusCode = 200 }) => {
  return res.status(statusCode).json({
    success: true,
    message,
    data: items,
    meta: { pagination },
  });
};

export const sendError = (
  res,
  { statusCode = 500, message = 'Error', code = 'INTERNAL_ERROR', details = undefined },
) => {
  const errorBody = { code };
  if (details !== undefined) {
    errorBody.details = details;
  }
  return res.status(statusCode).json({
    success: false,
    message,
    error: errorBody,
  });
};

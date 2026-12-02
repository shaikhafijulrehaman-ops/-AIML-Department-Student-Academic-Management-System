export const notFoundHandler = (req, res, next) => {
  res.status(404).json({
    success: false,
    message: `Endpoint not found: ${req.method} ${req.originalUrl}`
  });
};

export const errorHandler = (err, req, res, next) => {
  if (err?.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({
      success: false,
      message: 'File size exceeds 100 KB maximum limit for student profile photos.',
      error: 'File size exceeds 100 KB maximum limit for student profile photos.'
    });
  }

  const statusCode = err.status || err.statusCode || (err.type === 'entity.too.large' ? 413 : 500);
  
  // Safe internal logging without exposing credentials or sensitive tokens
  console.error('[ServerError]', {
    status: statusCode,
    message: err.message,
    path: req.originalUrl,
    method: req.method,
    ip: req.ip || req.socket?.remoteAddress
  });

  const isDev = process.env.NODE_ENV === 'development';
  
  // Neutralize sensitive internal database and system messages for 500 errors in production
  let clientMessage = err.message || 'Internal Server Error';
  if (statusCode === 413) {
    clientMessage = 'Uploaded file or request payload is too large.';
  } else if (statusCode === 500 && !isDev) {
    clientMessage = 'An internal error occurred while processing your request. Please try again or contact support.';
  }

  res.status(statusCode).json({
    success: false,
    message: clientMessage,
    error: clientMessage,
    ...(isDev && { stack: err.stack })
  });
};

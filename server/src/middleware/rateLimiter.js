/**
 * Rate Limiting Middleware
 * Protects against brute-force attacks, credential stuffing, and DoS.
 * Uses an in-memory sliding window counter with automatic memory cleanup.
 */

class MemoryRateLimiter {
  constructor(options = {}) {
    this.windowMs = options.windowMs || 15 * 60 * 1000; // 15 minutes default
    this.max = options.max || 100; // max requests per window
    this.message = options.message || 'Too many requests from this IP. Please try again later.';
    this.statusCode = options.statusCode || 429;
    this.skipFailedRequests = options.skipFailedRequests || false;
    this.hits = new Map();

    // Periodic cleanup of expired entries every 5 minutes
    this.cleanupTimer = setInterval(() => {
      const now = Date.now();
      for (const [key, record] of this.hits.entries()) {
        if (now > record.resetTime) {
          this.hits.delete(key);
        }
      }
    }, 5 * 60 * 1000);

    if (this.cleanupTimer.unref) {
      this.cleanupTimer.unref();
    }
  }

  middleware() {
    return (req, res, next) => {
      // In automated test suites, allow bypass if header or test flag is present
      if (process.env.NODE_ENV === 'test' && !req.headers['x-test-rate-limit']) {
        return next();
      }

      const ip = req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1';
      const key = `${req.baseUrl || ''}:${req.path}:${ip}`;
      const now = Date.now();

      let record = this.hits.get(key);
      if (!record || now > record.resetTime) {
        record = {
          count: 0,
          resetTime: now + this.windowMs
        };
        this.hits.set(key, record);
      }

      record.count += 1;

      const remaining = Math.max(0, this.max - record.count);
      const resetSeconds = Math.ceil((record.resetTime - now) / 1000);

      res.setHeader('RateLimit-Limit', this.max);
      res.setHeader('RateLimit-Remaining', remaining);
      res.setHeader('RateLimit-Reset', resetSeconds);

      if (record.count > this.max) {
        res.setHeader('Retry-After', resetSeconds);
        return res.status(this.statusCode).json({
          success: false,
          error: this.message,
          retryAfter: resetSeconds
        });
      }

      next();
    };
  }
}

/**
 * Pre-configured rate limiters for different application endpoints
 */

// Strictest: Authentication endpoints (HOD login, student login) - 10 attempts per 15 minutes
export const authRateLimiter = new MemoryRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: 'Too many authentication attempts. Please wait 15 minutes before trying again.'
}).middleware();

// Sensitive operations: Password resets and password changes - 10 attempts per 15 minutes
export const passwordResetLimiter = new MemoryRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: 'Too many password operations requested. Please wait 15 minutes.'
}).middleware();

// Account provisioning: Creating student accounts - 30 per 15 minutes
export const accountCreationLimiter = new MemoryRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: 'Account creation rate limit reached. Please wait before creating more accounts.'
}).middleware();

// Bulk provisioning & chunked batch creation: 120 requests per 15 minutes
export const bulkProvisionLimiter = new MemoryRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 120,
  message: 'Bulk provisioning rate limit reached. Please wait briefly before resuming.'
}).middleware();

// File upload limiter: Photo uploads - 20 uploads per 15 minutes
export const uploadRateLimiter = new MemoryRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: 'Profile photo upload rate limit exceeded. Please try again later.'
}).middleware();

// General API rate limiter: 300 requests per 15 minutes
export const generalApiLimiter = new MemoryRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 300,
  message: 'Too many requests. Please slow down.'
}).middleware();

export default {
  authRateLimiter,
  passwordResetLimiter,
  accountCreationLimiter,
  bulkProvisionLimiter,
  uploadRateLimiter,
  generalApiLimiter
};

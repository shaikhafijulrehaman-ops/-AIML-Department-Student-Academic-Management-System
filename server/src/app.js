import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import { ENV } from './config/env.js';
import apiRoutes from './routes/index.js';
import { notFoundHandler, errorHandler } from './middleware/errorHandler.js';
import { generalApiLimiter } from './middleware/rateLimiter.js';

const app = express();

// Security headers with Helmet
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        connectSrc: ["'self'", 'https://*.supabase.co', 'https://*.onrender.com'],
        imgSrc: ["'self'", 'data:', 'blob:', 'https://*.supabase.co'],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"]
      }
    },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' }
  })
);
app.use(morgan(ENV.NODE_ENV === 'production' ? 'combined' : 'dev'));

// CORS configuration: Strictly whitelisted production domains and local development
const allowedOrigins = [
  ENV.CLIENT_ORIGIN,
  'https://aimlstudent.vercel.app',
  'https://aimlhodpanel.vercel.app',
  'https://hodpanel.vercel.app',
  'https://aiml-hod.vercel.app',
  'https://aiml-students.vercel.app',
  'http://localhost:5173',
  'http://127.0.0.1:5173'
].filter(Boolean);

// Exact regex pattern for authorized project deployments on Vercel
const AUTHORIZED_VERCEL_REGEX = /^https:\/\/(aimlstudent|aimlhodpanel|hodpanel|aiml-hod|aiml-students)(-[a-z0-9-]+)?\.vercel\.app$/;

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (like mobile apps, curl, or server-to-server)
      if (!origin || allowedOrigins.includes(origin) || AUTHORIZED_VERCEL_REGEX.test(origin)) {
        callback(null, true);
      } else {
        callback(new Error(`Blocked by CORS policy: origin ${origin} not allowed`));
      }
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Accept', 'X-Requested-With', 'Cache-Control', 'Pragma', 'RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset', 'Retry-After']
  })
);

// Payload size limits: Hardened to 1MB to prevent Denial of Service via memory exhaustion
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// Apply general API rate limiting across all API endpoints
app.use('/api', generalApiLimiter);

// Middleware to normalize duplicate /api/api prefix if encountered
app.use((req, res, next) => {
  if (req.url.startsWith('/api/api/')) {
    req.url = req.url.replace('/api/api/', '/api/');
  }
  next();
});

// Root route
app.get('/', (req, res) => {
  res.json({
    message: 'AIML Department Student Academic Management System API is running',
    institution: 'DVR & Dr. HS MIC College of Technology',
    healthCheck: '/api/health'
  });
});

// Direct health check alias at /health
app.get('/health', (req, res) => {
  res.redirect(307, '/api/health');
});

// Mount API routes
app.use('/api', apiRoutes);

// Error handling middleware
app.use(notFoundHandler);
app.use(errorHandler);

export default app;

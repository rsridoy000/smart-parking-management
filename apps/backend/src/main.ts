import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { json, urlencoded, type NextFunction, type Request, type Response } from 'express';
import * as cookieParser from 'cookie-parser';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { isDirectLoopbackRequest } from './common/local-request';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  // Only a same-machine proxy (Cloudflare tunnel) may name the real client IP; direct clients cannot spoof x-forwarded-for.
  app.getHttpAdapter().getInstance().set('trust proxy', 'loopback');

  app.setGlobalPrefix('api');

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'", 'http://localhost:4200'],
        },
      },
      crossOriginEmbedderPolicy: false,
    })
  );

  // Settings: 10MB body limit leaves room for a 6MB profile photo sent as base64.
  app.use(json({ limit: '10mb' }));
  app.use(urlencoded({ extended: true, limit: '10mb' }));
  app.use(cookieParser());

  // Exact origins only: ALLOWED_ORIGIN (one) or ALLOWED_ORIGINS (comma list, e.g. one tunnel URL); no wildcard LAN/tunnel origin gets credentials.
  const exactOrigins = new Set<string>();
  for (const raw of [process.env.ALLOWED_ORIGIN, ...(process.env.ALLOWED_ORIGINS || '').split(',')]) {
    const value = raw?.trim().replace(/\/+$/, '');
    if (!value) continue;
    try {
      exactOrigins.add(new URL(value).origin);
    } catch {
      throw new Error(`Invalid allowed origin: ${value}`);
    }
  }
  if (process.env.NODE_ENV === 'production' && exactOrigins.size === 0) {
    throw new Error('ALLOWED_ORIGIN or ALLOWED_ORIGINS must be set in production.');
  }
  // Dev default is this machine only; LAN/tunnel phones use same-origin /api through the frontend proxy, so they need no CORS entry.
  if (process.env.NODE_ENV !== 'production') {
    exactOrigins.add('http://localhost:4200');
    exactOrigins.add('http://127.0.0.1:4200');
  }
  app.enableCors({
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
      callback(null, !origin || exactOrigins.has(origin));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-csrf-token'],
  });

  // Public pass verify needs no cookie, so echo only an exact allowed origin and never credentials.
  app.use('/api/public/pass', (req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin || '';
    if (req.method === 'GET' && exactOrigins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    return next();
  });


  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const method = req.method;
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
      return next();
    }
    const url = req.originalUrl || '';

    if (
      url === '/api/auth/login' ||
      url.startsWith('/api/auth/login?') ||
      url === '/api/auth/refresh' ||
      url.startsWith('/api/auth/refresh?') ||
      url === '/api/auth/forgot-password' ||
      url.startsWith('/api/auth/forgot-password?') ||
      url === '/api/auth/reset-password' ||
      url.startsWith('/api/auth/reset-password?') ||
      // Tunnel script on this PC has no browser cookie; direct loopback only, proxied LAN or tunnel visitors keep CSRF.
      (url === '/api/parking/public-origin/local' && isDirectLoopbackRequest(req))
    ) {
      return next();
    }
    const cookieToken = req.cookies?.['sp_csrf'];
    const headerToken = req.headers['x-csrf-token'];
    if (!cookieToken || !headerToken || cookieToken !== headerToken) {
      return res.status(403).json({
        statusCode: 403,
        message: 'CSRF token missing or invalid',
      });
    }
    return next();
  });

  const authLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 15,
    skipSuccessfulRequests: true,
    message: {
      statusCode: 429,
      error: 'Too Many Requests',
      message: 'Too many login attempts. Please try again after 1 minute.',
    },
    standardHeaders: true,
    legacyHeaders: false,
  });

  const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 1000,
    standardHeaders: true,
    legacyHeaders: false,
  });

  const otpLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 10,
    message: {
      statusCode: 429,
      error: 'Too Many Requests',
      message: 'Too many password reset requests. Please try again after 1 minute.',
    },
    standardHeaders: true,
    legacyHeaders: false,
  });

  // Logout is public, so it gets its own cap instead of only the wide API limiter.
  const logoutLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 30,
    message: {
      statusCode: 429,
      error: 'Too Many Requests',
      message: 'Too many logout requests. Please try again after 1 minute.',
    },
    standardHeaders: true,
    legacyHeaders: false,
  });

  app.use('/api/auth/login', authLimiter);
  app.use('/api/auth/logout', logoutLimiter);
  app.use('/api/auth/forgot-password', otpLimiter);
  app.use('/api/auth/reset-password', otpLimiter);
  app.use('/api', apiLimiter);

  // Known DB/body failures become clear 400/409/503 messages, never a bare Internal Server Error.
  app.useGlobalFilters(new AllExceptionsFilter());

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    })
  );

  const port = Number(process.env.PORT) || 3001;
  await app.listen(port);
}

bootstrap();

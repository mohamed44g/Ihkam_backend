import { json, urlencoded, type NextFunction, type Request, type Response } from 'express';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { API_GLOBAL_PREFIX, isDevelopmentEnvironment } from './config/api.config.js';
import { configureSwagger } from './docs/swagger.js';

type RateBucket = { count: number; resetAt: number };
const rateBuckets = new Map<string, RateBucket>();

const parseCookie = (header: string | undefined, name: string) => header?.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1);

const rateLimit = (req: Request, res: Response, next: NextFunction) => {
  const path = req.path;
  const isAuth = ['/api/v1/auth/login', '/api/v1/auth/register', '/api/v1/auth/verify-otp'].includes(path);
  const isRequestIntake = path === '/api/v1/service-requests' && req.method === 'POST';
  const limit = isAuth ? 10 : isRequestIntake ? 20 : 300;
  const windowMs = isAuth ? 15 * 60_000 : isRequestIntake ? 60 * 60_000 : 60_000;
  const key = `${req.ip}:${isAuth || isRequestIntake ? path : 'global'}`;
  const now = Date.now();
  if (rateBuckets.size >= 10_000) {
    for (const [bucketKey, value] of rateBuckets) {
      if (value.resetAt <= now) rateBuckets.delete(bucketKey);
    }
    if (rateBuckets.size >= 10_000 && !rateBuckets.has(key)) {
      res.status(503).json({ statusCode: 503, message: 'الخدمة مشغولة مؤقتاً. حاول مرة أخرى لاحقاً.' });
      return;
    }
  }
  const current = rateBuckets.get(key);
  const bucket = !current || current.resetAt <= now ? { count: 0, resetAt: now + windowMs } : current;
  bucket.count += 1;
  rateBuckets.set(key, bucket);
  res.setHeader('RateLimit-Limit', String(limit));
  res.setHeader('RateLimit-Remaining', String(Math.max(0, limit - bucket.count)));
  res.setHeader('RateLimit-Reset', String(Math.ceil(bucket.resetAt / 1000)));
  if (bucket.count > limit) {
    res.setHeader('Retry-After', String(Math.ceil((bucket.resetAt - now) / 1000)));
    res.status(429).json({ statusCode: 429, message: 'عدد المحاولات كبير. حاول مرة أخرى لاحقاً.' });
    return;
  }
  next();
};

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  const expressApp = app.getHttpAdapter().getInstance();
  expressApp.disable('x-powered-by');
  if (process.env.TRUST_PROXY === 'true') expressApp.set('trust proxy', 1);

  app.use(json({ limit: '64kb', strict: true }));
  app.use(urlencoded({ limit: '32kb', extended: false }));
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
    if (req.path.startsWith('/api/v1/auth') || req.path.startsWith('/api/v1/admin')) res.setHeader('Cache-Control', 'no-store');
    if (process.env.NODE_ENV === 'production') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
      res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    }
    next();
  });
  app.use(rateLimit);

  const configuredOrigins = process.env.CORS_ORIGIN?.split(',').map((origin) => origin.trim()).filter(Boolean) ?? [];
  const allowedOrigins = configuredOrigins.length ? configuredOrigins : isDevelopmentEnvironment() ? ['http://localhost:3000'] : [];
  app.use((req: Request, res: Response, next: NextFunction) => {
    const unsafe = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    const publicAuth = ['/api/v1/auth/login', '/api/v1/auth/register', '/api/v1/auth/verify-otp'].includes(req.path);
    const sessionName = process.env.NODE_ENV === 'production' ? '__Host-ehkam_session' : 'ehkam_session';
    const hasCookieSession = Boolean(parseCookie(req.headers.cookie, sessionName));
    if (unsafe && !publicAuth && hasCookieSession) {
      const origin = req.get('origin');
      const csrfCookie = parseCookie(req.headers.cookie, 'ehkam_csrf');
      const csrfHeader = req.get('x-csrf-token');
      if ((origin && !allowedOrigins.includes(origin)) || !csrfCookie || !csrfHeader || csrfCookie !== csrfHeader) {
        res.status(403).json({ statusCode: 403, message: 'فشل التحقق الأمني للطلب.' });
        return;
      }
    }
    next();
  });

  app.setGlobalPrefix(API_GLOBAL_PREFIX);
  app.enableCors({
    origin: allowedOrigins.length ? allowedOrigins : false,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Accept', 'Content-Type', 'Authorization', 'X-CSRF-Token'],
    maxAge: 600,
  });
  if (isDevelopmentEnvironment()) configureSwagger(app);
  app.enableShutdownHooks();
  await app.listen(process.env.PORT ?? 5100, process.env.HOST ?? '127.0.0.1');
}
await bootstrap();

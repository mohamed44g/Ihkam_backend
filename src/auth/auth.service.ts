import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';

const scrypt = promisify(scryptCallback);
const SESSION_HOURS = 12;
const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;
const DUMMY_PASSWORD_HASH = `${'0'.repeat(32)}:${'0'.repeat(128)}`;

type OtpPurpose = 'email_verification' | 'phone_verification' | 'password_reset' | 'login';
export type AuthenticatedUser = { id: string; name: string; email: string; phone: string | null; passwordHash: string; role: string; isActive: boolean };
type UserRow = AuthenticatedUser & { isVerified: boolean; failedLoginAttempts: number; lockedUntil: string | null };
export type RegisterDto = { name: string; email: string; phone?: string; password: string };
export type LoginDto = { identifier: string; password: string };
export type VerifyOtpDto = { identifier: string; code: string; purpose?: OtpPurpose };
export type RequestSecurityContext = { ip?: string; userAgent?: string };

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  constructor(private readonly database: DatabaseService) {}

  async register(input: RegisterDto) {
    const name = typeof input?.name === 'string' ? input.name.trim() : '';
    const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
    const phone = typeof input?.phone === 'string' ? input.phone.trim() || null : null;
    if (!name || name.length > 255 || !this.isEmail(email) || !this.isPassword(input.password)) {
      throw new BadRequestException('يرجى إدخال اسم صحيح وبريد صالح وكلمة مرور من 12 إلى 128 حرفاً.');
    }
    if (phone && !/^\+?[0-9 ()-]{8,32}$/.test(phone)) throw new BadRequestException('رقم الجوال غير صالح.');
    try {
      const passwordHash = await this.hashPassword(input.password);
      const result = await this.database.query<UserRow>(`
        INSERT INTO users (name, email, phone, password_hash)
        VALUES ($1, $2, $3, $4)
        RETURNING id::text, name, email::text, phone, password_hash AS "passwordHash", role,
          is_active AS "isActive", is_verified AS "isVerified",
          failed_login_attempts AS "failedLoginAttempts", locked_until AS "lockedUntil"
      `, [name, email, phone, passwordHash]);
      const user = result.rows[0];
      if (!user) throw new Error('Could not create account.');
      await this.createOtp(user.email, 'email_verification');
      return { data: { identifier: user.email, purpose: 'email_verification', message: 'تم إنشاء الحساب. أدخل رمز التحقق المرسل إليك.' } };
    } catch (error) {
      if (this.isUniqueViolation(error)) throw new ConflictException('البريد الإلكتروني أو رقم الجوال مستخدم بالفعل.');
      throw error;
    }
  }

  async login(input: LoginDto, context: RequestSecurityContext = {}) {
    const identifier = typeof input?.identifier === 'string' ? input.identifier.trim().toLowerCase() : '';
    const password = typeof input?.password === 'string' ? input.password : '';
    if (!identifier || identifier.length > 255 || !password || password.length > 128) throw new UnauthorizedException('بيانات الدخول غير صحيحة.');
    const user = await this.findUser(identifier);
    const passwordMatches = await this.verifyPassword(password, user?.passwordHash ?? DUMMY_PASSWORD_HASH);
    const isLocked = Boolean(user?.lockedUntil && new Date(user.lockedUntil) > new Date());

    if (!user || !passwordMatches || !user.isActive || !user.isVerified || isLocked) {
      if (user && !isLocked) {
        const failedAttempts = user.failedLoginAttempts + 1;
        const lockAccount = failedAttempts >= MAX_FAILED_LOGINS;
        await this.database.query(`
          UPDATE users SET failed_login_attempts=$2, locked_until=CASE WHEN $3 THEN now() + interval '${LOCK_MINUTES} minutes' ELSE locked_until END WHERE id=$1
        `, [user.id, failedAttempts, lockAccount]);
        if (lockAccount) await this.securityEvent('account_locked', context, user.id, identifier, { minutes: LOCK_MINUTES });
      }
      await this.securityEvent('login_failed', context, user?.id, identifier);
      throw new UnauthorizedException('بيانات الدخول غير صحيحة أو الحساب غير متاح مؤقتاً.');
    }

    await this.database.query('UPDATE users SET last_login_at=now(),failed_login_attempts=0,locked_until=NULL WHERE id=$1', [user.id]);
    const accessToken = await this.createSessionForUser(user, context);
    await this.securityEvent('login_succeeded', context, user.id, identifier);
    return { data: { accessToken, user: { name: user.name, email: user.email, role: user.role } } };
  }

  async verifyOtp(input: VerifyOtpDto, context: RequestSecurityContext = {}) {
    const identifier = typeof input?.identifier === 'string' ? input.identifier.trim().toLowerCase() : '';
    const purpose = input.purpose ?? 'login';
    if (!['email_verification', 'phone_verification', 'password_reset', 'login'].includes(purpose) || !identifier || identifier.length > 255 || typeof input?.code !== 'string' || !/^\d{6}$/.test(input.code)) throw new BadRequestException('رمز التحقق يجب أن يتكون من 6 أرقام.');
    const otp = await this.database.query<{ id: string; otpHash: string; attempts: number }>(`
      SELECT id::text, otp_hash AS "otpHash", attempts FROM otp_verifications
      WHERE identifier=$1 AND purpose=$2 AND consumed_at IS NULL AND expires_at > now()
      ORDER BY created_at DESC LIMIT 1
    `, [identifier, purpose]);
    const record = otp.rows[0];
    const valid = record ? this.safeEqual(this.hashOtp(input.code), record.otpHash) : false;
    if (!record || record.attempts >= 5 || !valid) {
      if (record && record.attempts < 5) await this.database.query('UPDATE otp_verifications SET attempts=attempts+1 WHERE id=$1', [record.id]);
      await this.securityEvent('otp_failed', context, undefined, identifier, { purpose });
      throw new UnauthorizedException('رمز التحقق غير صالح أو منتهي.');
    }
    await this.database.query('UPDATE otp_verifications SET consumed_at=now() WHERE id=$1', [record.id]);
    const user = await this.findUser(identifier);
    if (!user || !user.isActive) throw new UnauthorizedException('تعذر التحقق من الحساب.');
    if (purpose === 'email_verification') await this.database.query('UPDATE users SET is_verified=TRUE,verified_at=now(),failed_login_attempts=0,locked_until=NULL WHERE id=$1', [user.id]);
    const accessToken = await this.createSessionForUser(user, context);
    await this.securityEvent('otp_verified', context, user.id, identifier, { purpose });
    return { data: { accessToken, user: { name: user.name, email: user.email, role: user.role } } };
  }

  async logout(authorization?: string, cookieHeader?: string, context: RequestSecurityContext = {}) {
    const token = this.extractToken(authorization, cookieHeader);
    if (token) {
      const tokenHash = this.hashToken(token);
      const result = await this.database.query<{ userId: string }>('UPDATE auth_sessions SET revoked_at=COALESCE(revoked_at,now()) WHERE token_hash=$1 RETURNING user_id::text AS "userId"', [tokenHash]);
      await this.securityEvent('logout', context, result.rows[0]?.userId);
    }
    return { data: { message: 'تم تسجيل الخروج.' } };
  }

  async profile(authorization?: string, cookieHeader?: string) {
    const user = await this.requireUser(authorization, cookieHeader);
    const summary = await this.database.query<{ total: string; pending: string; scheduled: string }>(`
      SELECT count(*)::text AS total,
        count(*) FILTER (WHERE request_status IN ('submitted','awaiting_requirements','quoted','awaiting_payment'))::text AS pending,
        count(*) FILTER (WHERE request_status='scheduled')::text AS scheduled
      FROM service_requests WHERE user_id=$1
    `, [user.id]);
    const requests = await this.database.query<{ requestNumber: string; serviceTitle: string; status: string; createdAt: string }>(`
      SELECT request_number AS "requestNumber", service_title_snapshot AS "serviceTitle", request_status AS status, created_at AS "createdAt"
      FROM service_requests WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50
    `, [user.id]);
    const appointments = await this.database.query<{ appointmentNumber: string; type: string; status: string; startsAt: string }>(`
      SELECT a.appointment_number AS "appointmentNumber", a.appointment_type AS type, a.status, a.starts_at AS "startsAt"
      FROM appointments a JOIN service_requests sr ON sr.id=a.service_request_id
      WHERE sr.user_id=$1 ORDER BY a.starts_at DESC LIMIT 50
    `, [user.id]);
    return { data: { user: { name: user.name, email: user.email, phone: user.phone, role: user.role }, summary: summary.rows[0] ?? { total: '0', pending: '0', scheduled: '0' }, requests: requests.rows, appointments: appointments.rows } };
  }

  async adminDashboard(authorization?: string, cookieHeader?: string) {
    const user = await this.requireAdmin(authorization, cookieHeader);
    const summary = await this.database.query<{ users: string; requests: string; appointments: string; paid: string }>(`SELECT (SELECT count(*) FROM users)::text users, (SELECT count(*) FROM service_requests)::text requests, (SELECT count(*) FROM appointments WHERE status IN ('pending','confirmed','rescheduled'))::text appointments, COALESCE((SELECT sum(amount) FROM payments WHERE status='paid'),0)::text paid`);
    const requests = await this.database.query(`SELECT request_number "requestNumber",client_name "clientName",client_email::text "clientEmail",service_title_snapshot "serviceTitle",request_status status,payment_status "paymentStatus",created_at "createdAt" FROM service_requests ORDER BY created_at DESC LIMIT 20`);
    const users = await this.database.query(`SELECT id::text,name,email::text,role,is_verified verified,created_at "createdAt" FROM users ORDER BY created_at DESC LIMIT 12`);
    const trend = await this.database.query(`SELECT series.bucket::date::text AS "day",count(sr.id)::text AS total FROM generate_series(current_date-interval '6 days',current_date,interval '1 day') AS series(bucket) LEFT JOIN service_requests sr ON sr.created_at>=series.bucket AND sr.created_at<series.bucket+interval '1 day' GROUP BY series.bucket ORDER BY series.bucket`);
    const statuses = await this.database.query(`SELECT request_status status,count(*)::text total FROM service_requests GROUP BY request_status ORDER BY count(*) DESC`);
    return { data: { admin: { name: user.name, email: user.email }, summary: summary.rows[0] ?? { users: '0', requests: '0', appointments: '0', paid: '0' }, requests: requests.rows, users: users.rows, trend: trend.rows, statuses: statuses.rows } };
  }

  async requireAdmin(authorization?: string, cookieHeader?: string): Promise<AuthenticatedUser> {
    const user = await this.requireUser(authorization, cookieHeader);
    if (user.role !== 'admin') throw new ForbiddenException('هذه العملية مخصصة للإدارة فقط.');
    return user;
  }

  async optionalUser(authorization?: string, cookieHeader?: string): Promise<AuthenticatedUser | undefined> {
    if (!this.extractToken(authorization, cookieHeader)) return undefined;
    return this.requireUser(authorization, cookieHeader);
  }

  async createSessionForUser(user: AuthenticatedUser, context: RequestSecurityContext = {}) {
    const token = randomBytes(32).toString('base64url');
    await this.database.query(`
      INSERT INTO auth_sessions (token_hash,user_id,expires_at,created_ip,user_agent)
      VALUES ($1,$2,now()+interval '${SESSION_HOURS} hours',$3::inet,$4)
    `, [this.hashToken(token), user.id, this.normalizeIp(context.ip), context.userAgent?.slice(0, 512) || null]);
    return token;
  }

  private async createOtp(identifier: string, purpose: OtpPurpose) {
    const code = randomBytes(4).readUInt32BE(0).toString().slice(-6).padStart(6, '0');
    await this.database.transaction(async (client) => {
      await client.query('UPDATE otp_verifications SET consumed_at=now() WHERE identifier=$1 AND purpose=$2 AND consumed_at IS NULL', [identifier, purpose]);
      await client.query(`INSERT INTO otp_verifications (identifier,purpose,otp_hash,expires_at) VALUES ($1,$2,$3,now()+interval '10 minutes')`, [identifier, purpose, this.hashOtp(code)]);
    });
    if (process.env.NODE_ENV === 'development') this.logger.warn(`[DEV OTP] ${purpose} for ${identifier}: ${code}`);
  }

  private async findUser(identifier: string) {
    const result = await this.database.query<UserRow>(`
      SELECT id::text,name,email::text,phone,password_hash AS "passwordHash",role,is_active AS "isActive",
        is_verified AS "isVerified",failed_login_attempts AS "failedLoginAttempts",locked_until AS "lockedUntil"
      FROM users WHERE email=$1 OR phone=$1 LIMIT 1
    `, [identifier]);
    return result.rows[0];
  }

  private async requireUser(authorization?: string, cookieHeader?: string): Promise<AuthenticatedUser> {
    const token = this.extractToken(authorization, cookieHeader);
    if (!token || token.length > 128) throw new UnauthorizedException('يلزم تسجيل الدخول.');
    const result = await this.database.query<AuthenticatedUser>(`
      UPDATE auth_sessions s SET last_used_at=now()
      FROM users u
      WHERE s.token_hash=$1 AND s.user_id=u.id AND s.revoked_at IS NULL AND s.expires_at>now() AND u.is_active=TRUE
      RETURNING u.id::text,u.name,u.email::text,u.phone,u.password_hash AS "passwordHash",u.role,u.is_active AS "isActive"
    `, [this.hashToken(token)]);
    const user = result.rows[0];
    if (!user) throw new UnauthorizedException('الجلسة غير صالحة أو منتهية.');
    return user;
  }

  private async hashPassword(password: string) { const salt = randomBytes(16).toString('hex'); const key = await scrypt(password, salt, 64) as Buffer; return `${salt}:${key.toString('hex')}`; }
  private async verifyPassword(password: string, stored: string) { try { const [salt, hash] = stored.split(':'); if (!salt || !/^[a-f0-9]{128}$/.test(hash ?? '')) return false; const key = await scrypt(password, salt, 64) as Buffer; return this.safeEqual(key.toString('hex'), hash); } catch { return false; } }
  private hashOtp(code: string) { return createHash('sha256').update(code).digest('hex'); }
  private hashToken(token: string) { return createHash('sha256').update(token).digest('hex'); }
  private extractToken(authorization?: string, cookieHeader?: string) {
    const bearer = authorization?.match(/^Bearer\s+([^\s]+)$/i)?.[1];
    if (bearer) return bearer;
    const cookieName = process.env.NODE_ENV === 'production' ? '__Host-ehkam_session' : 'ehkam_session';
    return cookieHeader?.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
  }
  private safeEqual(left: string, right: string) { const a = Buffer.from(left); const b = Buffer.from(right); return a.length === b.length && timingSafeEqual(a, b); }
  private isEmail(value?: string) { return Boolean(value && value.length <= 254 && /^\S+@\S+\.\S+$/.test(value)); }
  private isPassword(value?: string) { return Boolean(value && value.length >= 12 && value.length <= 128); }
  private normalizeIp(value?: string) { const ip = value?.replace(/^::ffff:/, '').trim(); return ip && /^[0-9a-f:.]+$/i.test(ip) ? ip : null; }
  private async securityEvent(eventType: string, context: RequestSecurityContext, userId?: string, identifier?: string, details: Record<string, unknown> = {}) {
    await this.database.query(`INSERT INTO auth_security_events (user_id,identifier_hash,event_type,ip_address,user_agent,details) VALUES ($1,$2,$3,$4::inet,$5,$6::jsonb)`, [userId ?? null, identifier ? createHash('sha256').update(identifier).digest('hex') : null, eventType, this.normalizeIp(context.ip), context.userAgent?.slice(0, 512) || null, JSON.stringify(details)]);
  }
  private isUniqueViolation(error: unknown) { return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505'; }
}

import { randomBytes, scrypt as scryptCallback } from 'node:crypto';
import { promisify } from 'node:util';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import type { AuthenticatedUser } from '../auth/auth.service.js';

const scrypt = promisify(scryptCallback);
const roles = ['client', 'lawyer', 'staff', 'admin'] as const;
const requestStatuses = ['draft', 'submitted', 'awaiting_requirements', 'quoted', 'awaiting_payment', 'paid', 'scheduled', 'in_progress', 'completed', 'cancelled', 'rejected', 'refunded'] as const;
const paymentStatuses = ['unpaid', 'pending', 'paid', 'failed', 'partially_refunded', 'refunded'] as const;
const appointmentStatuses = ['pending', 'confirmed', 'rescheduled', 'completed', 'cancelled', 'no_show'] as const;
const scanStatuses = ['pending', 'clean', 'rejected', 'quarantined', 'deleted'] as const;
const serviceCategories = ['consultation', 'legal_review', 'legal_drafting'] as const;
const pricingTypes = ['fixed', 'starting_from', 'quote_on_request'] as const;

export type CreateManagedUserDto = { name: string; email: string; phone?: string; password: string; role: string; isVerified?: boolean };
export type UpdateManagedUserDto = { name?: string; phone?: string | null; role?: string; isVerified?: boolean; isActive?: boolean };
export type ManagedServiceDto = {
  category: string; title: string; slug: string; shortDescription?: string; fullDescription?: string;
  pricingType: string; basePrice?: number | null; executionMethod?: string; location?: string;
  deliverables?: string; durationLabel?: string; scopeLimit?: string; includes?: string[]; excludes?: string[];
  notes?: string; requiresAppointment?: boolean; allowsAttachments?: boolean; allowsOnlinePayment?: boolean;
  ctaLabel?: string; isActive?: boolean; sortOrder?: number;
};
export type ServiceOptionDto = { label: string; durationMinutes?: number | null; price: number; isActive?: boolean };
export type UpdateRequestDto = { requestStatus?: string; paymentStatus?: string; totalAmount?: number | null; adminNotes?: string | null };
export type UpdateAppointmentDto = { status?: string; startsAt?: string; endsAt?: string; meetingUrl?: string | null; location?: string | null; assignedLawyerId?: number | null; internalNotes?: string | null };

@Injectable()
export class AdminService {
  constructor(private readonly database: DatabaseService) {}

  async overview() {
    const [summary, trend, statuses, recent] = await Promise.all([
      this.database.query<{ users: string; activeServices: string; requests: string; openRequests: string; appointments: string; paid: string }>(`
        SELECT
          (SELECT count(*) FROM users)::text AS users,
          (SELECT count(*) FROM services WHERE is_active = TRUE)::text AS "activeServices",
          (SELECT count(*) FROM service_requests)::text AS requests,
          (SELECT count(*) FROM service_requests WHERE request_status NOT IN ('completed','cancelled','rejected','refunded'))::text AS "openRequests",
          (SELECT count(*) FROM appointments WHERE status IN ('pending','confirmed','rescheduled'))::text AS appointments,
          COALESCE((SELECT sum(amount) FROM payments WHERE status = 'paid'), 0)::text AS paid
      `),
      this.database.query<{ day: string; total: string }>(`
        SELECT series.bucket::date::text AS "day", count(sr.id)::text AS total
        FROM generate_series(current_date - interval '13 days', current_date, interval '1 day') AS series(bucket)
        LEFT JOIN service_requests sr ON sr.created_at >= series.bucket AND sr.created_at < series.bucket + interval '1 day'
        GROUP BY series.bucket ORDER BY series.bucket
      `),
      this.database.query<{ status: string; total: string }>(`SELECT request_status AS status, count(*)::text AS total FROM service_requests GROUP BY request_status ORDER BY count(*) DESC`),
      this.database.query<{ requestNumber: string; clientName: string; serviceTitle: string; status: string; createdAt: string }>(`
        SELECT request_number AS "requestNumber", client_name AS "clientName", service_title_snapshot AS "serviceTitle", request_status AS status, created_at AS "createdAt"
        FROM service_requests ORDER BY created_at DESC LIMIT 8
      `),
    ]);
    return { data: { summary: summary.rows[0], trend: trend.rows, statuses: statuses.rows, recentRequests: recent.rows } };
  }

  async users(search?: string) {
    const term = search?.trim() || null;
    const result = await this.database.query(`
      SELECT id::text, name, email::text, phone, role, is_verified AS "isVerified", is_active AS "isActive",
        verified_at AS "verifiedAt", last_login_at AS "lastLoginAt", created_at AS "createdAt"
      FROM users
      WHERE $1::text IS NULL OR name ILIKE '%' || $1 || '%' OR email::text ILIKE '%' || $1 || '%' OR phone ILIKE '%' || $1 || '%'
      ORDER BY created_at DESC LIMIT 250
    `, [term]);
    return { data: result.rows };
  }

  async createUser(actor: AuthenticatedUser, input: CreateManagedUserDto) {
    if (!input.name?.trim() || input.name.trim().length > 255 || !/^\S+@\S+\.\S+$/.test(input.email?.trim() ?? '') || input.email.trim().length > 254 || (input.password?.length ?? 0) < 12 || input.password.length > 128) {
      throw new BadRequestException('الاسم والبريد وكلمة مرور من 12 إلى 128 حرفاً مطلوبة.');
    }
    this.assertAllowed(input.role, roles, 'الدور');
    try {
      const passwordHash = await this.hashPassword(input.password);
      const verified = input.isVerified ?? true;
      const result = await this.database.query<{ id: string }>(`
        INSERT INTO users (name, email, phone, password_hash, role, is_verified, verified_at)
        VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $6 THEN now() ELSE NULL END)
        RETURNING id::text
      `, [input.name.trim(), input.email.trim().toLowerCase(), input.phone?.trim() || null, passwordHash, input.role, verified]);
      const id = result.rows[0]?.id;
      await this.audit(actor.id, 'user.created', 'user', id, { role: input.role, email: input.email.trim().toLowerCase() });
      return { data: { id, message: 'تم إنشاء المستخدم بنجاح.' } };
    } catch (error) {
      if (this.isUniqueViolation(error)) throw new ConflictException('البريد أو رقم الجوال مستخدم بالفعل.');
      throw error;
    }
  }

  async updateUser(actor: AuthenticatedUser, id: string, input: UpdateManagedUserDto) {
    const current = await this.one<any>('SELECT * FROM users WHERE id = $1', [id], 'المستخدم غير موجود.');
    if (input.name !== undefined && (typeof input.name !== 'string' || !input.name.trim() || input.name.trim().length > 255)) throw new BadRequestException('اسم المستخدم غير صالح.');
    if (input.phone !== undefined && input.phone !== null && (typeof input.phone !== 'string' || !/^\+?[0-9 ()-]{8,32}$/.test(input.phone.trim()))) throw new BadRequestException('رقم الجوال غير صالح.');
    const role = input.role ?? current.role;
    const isActive = input.isActive ?? current.is_active;
    this.assertAllowed(role, roles, 'الدور');
    if (id === actor.id && (role !== 'admin' || !isActive)) throw new BadRequestException('لا يمكنك سحب صلاحية الأدمن أو إيقاف حسابك الحالي.');
    const verified = input.isVerified ?? current.is_verified;
    try {
      await this.database.query(`
        UPDATE users SET name = $2, phone = $3, role = $4, is_verified = $5,
          verified_at = CASE WHEN $5 THEN COALESCE(verified_at, now()) ELSE NULL END, is_active = $6
        WHERE id = $1
      `, [id, input.name?.trim() || current.name, input.phone === undefined ? current.phone : input.phone?.trim() || null, role, verified, isActive]);
      await this.audit(actor.id, 'user.updated', 'user', id, { role, isActive, isVerified: verified });
      return { data: { message: 'تم تحديث المستخدم.' } };
    } catch (error) {
      if (this.isUniqueViolation(error)) throw new ConflictException('رقم الجوال مستخدم بالفعل.');
      throw error;
    }
  }

  async services() {
    const result = await this.database.query(`
      SELECT s.id::text, s.category, s.title, s.slug, s.short_description AS "shortDescription",
        s.full_description AS "fullDescription", s.pricing_type AS "pricingType", s.base_price::text AS "basePrice",
        s.currency, s.execution_method AS "executionMethod", s.location, s.deliverables,
        s.duration_label AS "durationLabel", s.scope_limit AS "scopeLimit", s.includes, s.excludes, s.notes,
        s.requires_appointment AS "requiresAppointment", s.allows_attachments AS "allowsAttachments",
        s.allows_online_payment AS "allowsOnlinePayment", s.cta_label AS "ctaLabel", s.is_active AS "isActive",
        s.sort_order AS "sortOrder", s.created_at AS "createdAt",
        COALESCE(json_agg(json_build_object('id', o.id::text, 'label', o.label, 'durationMinutes', o.duration_minutes, 'price', o.price::text, 'isActive', o.is_active) ORDER BY o.id) FILTER (WHERE o.id IS NOT NULL), '[]'::json) AS options
      FROM services s LEFT JOIN service_options o ON o.service_id = s.id
      GROUP BY s.id ORDER BY s.sort_order, s.id
    `);
    return { data: result.rows };
  }

  async createService(actor: AuthenticatedUser, input: ManagedServiceDto) {
    const service = this.validateService(input);
    try {
      const result = await this.database.query<{ id: string }>(`
        INSERT INTO services (category, title, slug, short_description, full_description, pricing_type, base_price,
          execution_method, location, deliverables, duration_label, scope_limit, includes, excludes, notes,
          requires_appointment, allows_attachments, allows_online_payment, cta_label, is_active, sort_order)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb,$15,$16,$17,$18,$19,$20,$21)
        RETURNING id::text
      `, this.serviceValues(service));
      const id = result.rows[0]?.id;
      await this.audit(actor.id, 'service.created', 'service', id, { title: service.title, price: service.basePrice });
      return { data: { id, message: 'تمت إضافة الخدمة.' } };
    } catch (error) {
      if (this.isUniqueViolation(error)) throw new ConflictException('رابط الخدمة مستخدم بالفعل.');
      throw error;
    }
  }

  async updateService(actor: AuthenticatedUser, id: string, input: Partial<ManagedServiceDto>) {
    const current = await this.one<any>('SELECT * FROM services WHERE id = $1', [id], 'الخدمة غير موجودة.');
    const service = this.validateService({
      category: input.category ?? current.category, title: input.title ?? current.title, slug: input.slug ?? current.slug,
      shortDescription: input.shortDescription ?? current.short_description, fullDescription: input.fullDescription ?? current.full_description,
      pricingType: input.pricingType ?? current.pricing_type, basePrice: input.basePrice === undefined ? current.base_price : input.basePrice,
      executionMethod: input.executionMethod ?? current.execution_method, location: input.location ?? current.location,
      deliverables: input.deliverables ?? current.deliverables, durationLabel: input.durationLabel ?? current.duration_label,
      scopeLimit: input.scopeLimit ?? current.scope_limit, includes: input.includes ?? current.includes, excludes: input.excludes ?? current.excludes,
      notes: input.notes ?? current.notes, requiresAppointment: input.requiresAppointment ?? current.requires_appointment,
      allowsAttachments: input.allowsAttachments ?? current.allows_attachments, allowsOnlinePayment: input.allowsOnlinePayment ?? current.allows_online_payment,
      ctaLabel: input.ctaLabel ?? current.cta_label, isActive: input.isActive ?? current.is_active, sortOrder: input.sortOrder ?? current.sort_order,
    });
    try {
      await this.database.query(`
        UPDATE services SET category=$2,title=$3,slug=$4,short_description=$5,full_description=$6,pricing_type=$7,base_price=$8,
          execution_method=$9,location=$10,deliverables=$11,duration_label=$12,scope_limit=$13,includes=$14::jsonb,excludes=$15::jsonb,
          notes=$16,requires_appointment=$17,allows_attachments=$18,allows_online_payment=$19,cta_label=$20,is_active=$21,sort_order=$22
        WHERE id=$1
      `, [id, ...this.serviceValues(service)]);
      await this.audit(actor.id, 'service.updated', 'service', id, { title: service.title, price: service.basePrice, isActive: service.isActive });
      return { data: { message: 'تم تحديث الخدمة والأسعار.' } };
    } catch (error) {
      if (this.isUniqueViolation(error)) throw new ConflictException('رابط الخدمة مستخدم بالفعل.');
      throw error;
    }
  }

  async createOption(actor: AuthenticatedUser, serviceId: string, input: ServiceOptionDto) {
    await this.one('SELECT id FROM services WHERE id = $1', [serviceId], 'الخدمة غير موجودة.');
    this.validateOption(input);
    const result = await this.database.query<{ id: string }>(`
      INSERT INTO service_options (service_id, label, duration_minutes, price, is_active) VALUES ($1,$2,$3,$4,$5) RETURNING id::text
    `, [serviceId, input.label.trim(), input.durationMinutes ?? null, input.price, input.isActive ?? true]);
    const id = result.rows[0]?.id;
    await this.audit(actor.id, 'service_option.created', 'service_option', id, { serviceId, price: input.price });
    return { data: { id, message: 'تمت إضافة باقة السعر.' } };
  }

  async updateOption(actor: AuthenticatedUser, id: string, input: Partial<ServiceOptionDto>) {
    const current = await this.one<any>('SELECT * FROM service_options WHERE id = $1', [id], 'باقة السعر غير موجودة.');
    const option = { label: input.label ?? current.label, durationMinutes: input.durationMinutes === undefined ? current.duration_minutes : input.durationMinutes, price: input.price ?? Number(current.price), isActive: input.isActive ?? current.is_active };
    this.validateOption(option);
    await this.database.query('UPDATE service_options SET label=$2,duration_minutes=$3,price=$4,is_active=$5 WHERE id=$1', [id, option.label.trim(), option.durationMinutes ?? null, option.price, option.isActive]);
    await this.audit(actor.id, 'service_option.updated', 'service_option', id, { price: option.price, isActive: option.isActive });
    return { data: { message: 'تم تحديث باقة السعر.' } };
  }

  async requests() {
    const result = await this.database.query(`
      SELECT sr.id::text, sr.request_number AS "requestNumber", sr.client_name AS "clientName", sr.client_email::text AS "clientEmail",
        sr.client_phone AS "clientPhone", sr.service_title_snapshot AS "serviceTitle", sr.subject_title AS "subjectTitle",
        sr.request_status AS "requestStatus", sr.payment_status AS "paymentStatus", sr.total_amount::text AS "totalAmount",
        sr.currency, sr.admin_notes AS "adminNotes", sr.preferred_appointment_at AS "preferredAppointmentAt", sr.created_at AS "createdAt"
      FROM service_requests sr ORDER BY sr.created_at DESC LIMIT 500
    `);
    return { data: result.rows };
  }

  async updateRequest(actor: AuthenticatedUser, id: string, input: UpdateRequestDto) {
    const current = await this.one<any>('SELECT * FROM service_requests WHERE id = $1', [id], 'الطلب غير موجود.');
    const requestStatus = input.requestStatus ?? current.request_status;
    const paymentStatus = input.paymentStatus ?? current.payment_status;
    this.assertAllowed(requestStatus, requestStatuses, 'حالة الطلب');
    this.assertAllowed(paymentStatus, paymentStatuses, 'حالة الدفع');
    const totalAmount = input.totalAmount === undefined ? current.total_amount : input.totalAmount;
    if (totalAmount !== null && (!Number.isFinite(Number(totalAmount)) || Number(totalAmount) < 0)) throw new BadRequestException('قيمة الطلب غير صالحة.');
    if (input.adminNotes !== undefined && input.adminNotes !== null && (typeof input.adminNotes !== 'string' || input.adminNotes.length > 10_000)) throw new BadRequestException('ملاحظات الإدارة تتجاوز الحد المسموح.');
    await this.database.query('UPDATE service_requests SET request_status=$2,payment_status=$3,total_amount=$4,admin_notes=$5 WHERE id=$1', [id, requestStatus, paymentStatus, totalAmount, input.adminNotes === undefined ? current.admin_notes : input.adminNotes?.trim() || null]);
    await this.audit(actor.id, 'request.updated', 'service_request', id, { requestStatus, paymentStatus, totalAmount });
    return { data: { message: 'تم تحديث الطلب.' } };
  }

  async appointments() {
    const result = await this.database.query(`
      SELECT a.id::text, a.appointment_number AS "appointmentNumber", sr.request_number AS "requestNumber",
        sr.client_name AS "clientName", sr.client_phone AS "clientPhone", a.appointment_type AS "appointmentType",
        a.status, a.starts_at AS "startsAt", a.ends_at AS "endsAt", a.timezone, a.meeting_url AS "meetingUrl",
        a.location, a.assigned_lawyer_id::text AS "assignedLawyerId", u.name AS "lawyerName", a.internal_notes AS "internalNotes"
      FROM appointments a JOIN service_requests sr ON sr.id=a.service_request_id
      LEFT JOIN users u ON u.id=a.assigned_lawyer_id ORDER BY a.starts_at DESC LIMIT 500
    `);
    return { data: result.rows };
  }

  async updateAppointment(actor: AuthenticatedUser, id: string, input: UpdateAppointmentDto) {
    const current = await this.one<any>('SELECT * FROM appointments WHERE id = $1', [id], 'الموعد غير موجود.');
    const status = input.status ?? current.status;
    this.assertAllowed(status, appointmentStatuses, 'حالة الموعد');
    const startsAt = input.startsAt ? new Date(input.startsAt) : current.starts_at;
    const endsAt = input.endsAt ? new Date(input.endsAt) : current.ends_at;
    if (Number.isNaN(new Date(startsAt).getTime()) || Number.isNaN(new Date(endsAt).getTime()) || new Date(endsAt) <= new Date(startsAt)) throw new BadRequestException('موعد البداية أو النهاية غير صالح.');
    if (input.meetingUrl && !this.isAllowedMeetingUrl(input.meetingUrl)) throw new BadRequestException('رابط الاجتماع يجب أن يكون HTTPS صالحاً.');
    if ((input.location?.length ?? 0) > 1000 || (input.internalNotes?.length ?? 0) > 10_000) throw new BadRequestException('أحد حقول الموعد يتجاوز الحد المسموح.');
    if (input.assignedLawyerId) await this.one('SELECT id FROM users WHERE id=$1 AND role IN (\'lawyer\',\'admin\') AND is_active=TRUE', [input.assignedLawyerId], 'المحامي المختار غير متاح.');
    await this.database.query(`UPDATE appointments SET status=$2::varchar,starts_at=$3,ends_at=$4,meeting_url=$5,location=$6,assigned_lawyer_id=$7,internal_notes=$8,cancelled_at=CASE WHEN $2::varchar='cancelled' THEN COALESCE(cancelled_at,now()) ELSE NULL END WHERE id=$1`, [id, status, startsAt, endsAt, input.meetingUrl === undefined ? current.meeting_url : input.meetingUrl?.trim() || null, input.location === undefined ? current.location : input.location?.trim() || null, input.assignedLawyerId === undefined ? current.assigned_lawyer_id : input.assignedLawyerId, input.internalNotes === undefined ? current.internal_notes : input.internalNotes?.trim() || null]);
    await this.audit(actor.id, 'appointment.updated', 'appointment', id, { status, startsAt, endsAt });
    return { data: { message: 'تم تحديث الموعد.' } };
  }

  async payments() {
    const result = await this.database.query(`
      SELECT p.id::text, sr.request_number AS "requestNumber", sr.client_name AS "clientName", p.gateway,
        p.gateway_transaction_id AS "transactionId", p.payment_method AS "paymentMethod", p.amount::text, p.currency,
        p.status, p.paid_at AS "paidAt", p.created_at AS "createdAt"
      FROM payments p JOIN service_requests sr ON sr.id=p.service_request_id ORDER BY p.created_at DESC LIMIT 500
    `);
    return { data: result.rows };
  }

  async attachments() {
    const result = await this.database.query(`
      SELECT a.id::text, sr.request_number AS "requestNumber", sr.client_name AS "clientName", a.original_filename AS "filename",
        a.mime_type AS "mimeType", a.byte_size::text AS "byteSize", a.scan_status AS "scanStatus", a.scanned_at AS "scannedAt", a.created_at AS "createdAt"
      FROM attachments a JOIN service_requests sr ON sr.id=a.service_request_id ORDER BY a.created_at DESC LIMIT 500
    `);
    return { data: result.rows };
  }

  async updateAttachment(actor: AuthenticatedUser, id: string, scanStatus: string) {
    this.assertAllowed(scanStatus, scanStatuses, 'حالة فحص الملف');
    const result = await this.database.query('UPDATE attachments SET scan_status=$2,scanned_at=CASE WHEN $2=\'pending\' THEN NULL ELSE now() END WHERE id=$1', [id, scanStatus]);
    if (!result.rowCount) throw new NotFoundException('المرفق غير موجود.');
    await this.audit(actor.id, 'attachment.updated', 'attachment', id, { scanStatus });
    return { data: { message: 'تم تحديث حالة المرفق.' } };
  }

  async settings() {
    const result = await this.database.query('SELECT key, value, label, updated_at AS "updatedAt" FROM site_settings ORDER BY key');
    return { data: result.rows };
  }

  async updateSettings(actor: AuthenticatedUser, values: Record<string, string>) {
    const entries = Object.entries(values ?? {});
    if (!entries.length) throw new BadRequestException('لا توجد إعدادات للحفظ.');
    if (entries.some(([key, value]) => key.length > 100 || String(value ?? '').length > 5000)) throw new BadRequestException('أحد الإعدادات يتجاوز الحد المسموح.');
    await this.database.transaction(async (client) => {
      for (const [key, value] of entries) {
        const result = await client.query('UPDATE site_settings SET value=$2,updated_by_user_id=$3,updated_at=now() WHERE key=$1', [key, String(value ?? '').trim(), actor.id]);
        if (!result.rowCount) throw new BadRequestException(`الإعداد ${key} غير معروف.`);
      }
      await client.query(`INSERT INTO admin_audit_logs (actor_user_id,action,entity_type,details) VALUES ($1,'settings.updated','site_settings',$2::jsonb)`, [actor.id, JSON.stringify({ keys: entries.map(([key]) => key) })]);
    });
    return { data: { message: 'تم حفظ إعدادات الموقع.' } };
  }

  async auditLogs() {
    const result = await this.database.query(`
      SELECT l.id::text, l.action, l.entity_type AS "entityType", l.entity_id AS "entityId", l.details,
        l.created_at AS "createdAt", u.name AS "actorName", u.email::text AS "actorEmail"
      FROM admin_audit_logs l LEFT JOIN users u ON u.id=l.actor_user_id ORDER BY l.created_at DESC LIMIT 300
    `);
    return { data: result.rows };
  }

  private validateService(input: ManagedServiceDto) {
    this.assertAllowed(input.category, serviceCategories, 'فئة الخدمة');
    this.assertAllowed(input.pricingType, pricingTypes, 'نوع السعر');
    if (!input.title?.trim() || input.title.trim().length > 255 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(input.slug ?? '') || input.slug.length > 255) throw new BadRequestException('اسم الخدمة والرابط الإنجليزي الصحيح مطلوبان وفي الحدود المسموحة.');
    const longText = [input.shortDescription, input.fullDescription, input.deliverables, input.notes].filter(Boolean) as string[];
    if (longText.some((value) => value.length > 20_000)) throw new BadRequestException('محتوى الخدمة يتجاوز الحد المسموح.');
    const price = input.basePrice === null || input.basePrice === undefined ? null : Number(input.basePrice);
    if (input.pricingType === 'quote_on_request' && price !== null) throw new BadRequestException('خدمة عرض السعر لا تقبل سعراً أساسياً.');
    if (input.pricingType !== 'quote_on_request' && (price === null || !Number.isFinite(price) || price < 0)) throw new BadRequestException('السعر الأساسي مطلوب ويجب ألا يكون سالباً.');
    return { ...input, title: input.title.trim(), slug: input.slug.trim(), basePrice: price, includes: input.includes ?? [], excludes: input.excludes ?? [], isActive: input.isActive ?? true, sortOrder: Math.max(0, Number(input.sortOrder ?? 0)), requiresAppointment: input.requiresAppointment ?? false, allowsAttachments: input.allowsAttachments ?? true, allowsOnlinePayment: input.allowsOnlinePayment ?? true };
  }

  private serviceValues(input: ReturnType<AdminService['validateService']>) {
    const nullable = (value?: string) => value?.trim() || null;
    return [input.category, input.title, input.slug, nullable(input.shortDescription), nullable(input.fullDescription), input.pricingType, input.basePrice,
      nullable(input.executionMethod), nullable(input.location), nullable(input.deliverables), nullable(input.durationLabel), nullable(input.scopeLimit),
      JSON.stringify(input.includes), JSON.stringify(input.excludes), nullable(input.notes), input.requiresAppointment, input.allowsAttachments,
      input.allowsOnlinePayment, nullable(input.ctaLabel), input.isActive, input.sortOrder];
  }

  private validateOption(input: ServiceOptionDto) {
    if (typeof input.label !== 'string' || !input.label.trim() || input.label.trim().length > 255 || !Number.isFinite(Number(input.price)) || Number(input.price) < 0) throw new BadRequestException('اسم الباقة وسعر صحيح مطلوبان.');
    if (input.durationMinutes !== null && input.durationMinutes !== undefined && (!Number.isInteger(Number(input.durationMinutes)) || Number(input.durationMinutes) <= 0)) throw new BadRequestException('مدة الباقة غير صالحة.');
  }

  private assertAllowed<T extends string>(value: string, allowed: readonly T[], label: string): asserts value is T {
    if (!allowed.includes(value as T)) throw new BadRequestException(`${label} غير صالح.`);
  }

  private async one<Row>(query: string, values: unknown[], message: string): Promise<Row> {
    const result = await this.database.query<Row & Record<string, unknown>>(query, values);
    const row = result.rows[0];
    if (!row) throw new NotFoundException(message);
    return row as Row;
  }

  private async audit(actorId: string, action: string, entityType: string, entityId?: string, details: Record<string, unknown> = {}) {
    await this.database.query('INSERT INTO admin_audit_logs (actor_user_id,action,entity_type,entity_id,details) VALUES ($1,$2,$3,$4,$5::jsonb)', [actorId, action, entityType, entityId ?? null, JSON.stringify(details)]);
  }

  private async hashPassword(password: string) {
    const salt = randomBytes(16).toString('hex');
    const key = await scrypt(password, salt, 64) as Buffer;
    return `${salt}:${key.toString('hex')}`;
  }

  private isUniqueViolation(error: unknown) { return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505'; }
  private isAllowedMeetingUrl(value: string) { try { return new URL(value).protocol === 'https:'; } catch { return false; } }
}

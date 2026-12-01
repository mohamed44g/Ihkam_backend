import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service.js';

type ClientType = 'individual' | 'company';

export type CreateServiceRequestDto = {
  serviceId: number;
  serviceOptionId?: number;
  clientType: ClientType;
  organizationName?: string;
  clientName: string;
  clientPhone: string;
  clientEmail: string;
  subjectTitle: string;
  subjectDescription: string;
  conflictParties: string[];
  preferredAppointmentAt?: string;
  consultationDurationMinutes?: number;
  termsVersion: string;
  cancellationPolicyVersion: string;
  privacyPolicyVersion: string;
  dataAccuracyAccepted: boolean;
  scopeAndPricingAccepted: boolean;
  consentIp?: string;
};

type RequestOwner = { id: string; email: string };

type ServiceForRequest = {
  id: string;
  title: string;
  category: 'consultation' | 'legal_review' | 'legal_drafting';
  pricingType: 'fixed' | 'starting_from' | 'quote_on_request';
  basePrice: string | null;
  requiresAppointment: boolean;
  optionId: string | null;
  optionLabel: string | null;
  optionPrice: string | null;
};

@Injectable()
export class ServiceRequestsService {
  constructor(private readonly database: DatabaseService) {}

  async create(input: CreateServiceRequestDto, owner?: RequestOwner): Promise<{ data: { requestNumber: string; status: string; nextStep: string } }> {
    this.validate(input);
    if (owner && owner.email.toLowerCase() !== input.clientEmail.trim().toLowerCase()) {
      throw new BadRequestException('البريد الإلكتروني في الطلب يجب أن يطابق الحساب المسجل.');
    }

    return this.database.transaction(async (client) => {
      const service = await this.findService(client, input.serviceId, input.serviceOptionId);
      if (!service) throw new NotFoundException('الخدمة المطلوبة غير متاحة.');
      if (input.serviceOptionId && !service.optionId) throw new BadRequestException('الباقة المختارة غير متاحة لهذه الخدمة.');
      if (service.requiresAppointment && (!input.preferredAppointmentAt || !input.consultationDurationMinutes)) {
        throw new BadRequestException('يرجى اختيار موعد مناسب ومدة الاستشارة.');
      }
      if (!service.requiresAppointment && (input.preferredAppointmentAt || input.consultationDurationMinutes)) {
        throw new BadRequestException('الموعد ومدة الاستشارة متاحان لخدمات الاستشارات فقط.');
      }

      const userId = owner?.id ?? null;

      const sequenceResult = await client.query<{ id: string }>(
        "SELECT nextval(pg_get_serial_sequence('service_requests', 'id'))::text AS id",
      );
      const id = sequenceResult.rows[0]?.id;
      if (!id) throw new Error('Could not allocate a service request identifier.');

      const requestNumber = `EH-${new Date().getUTCFullYear()}-${id.padStart(6, '0')}`;
      const snapshotPrice = service.optionPrice ?? service.basePrice;
      const totalAmount = service.pricingType === 'fixed' ? snapshotPrice : null;
      const now = new Date();
      const appointmentAt = input.preferredAppointmentAt ? new Date(input.preferredAppointmentAt) : null;

      await client.query(
        `INSERT INTO service_requests (
          id, request_number, user_id, service_id, service_option_id,
          service_title_snapshot, service_category_snapshot, pricing_type_snapshot,
          service_option_label_snapshot, unit_price_snapshot, total_amount,
          client_type, organization_name, client_name, client_phone, client_email,
          subject_title, subject_description, conflict_parties,
          preferred_appointment_at, consultation_duration_minutes,
          terms_version, terms_accepted_at, cancellation_policy_version, cancellation_policy_accepted_at,
          privacy_policy_version, privacy_policy_accepted_at,
          data_accuracy_accepted_at, scope_and_pricing_accepted_at, consent_ip
        ) VALUES (
          $1, $2, $3, $4, $5,
          $6, $7, $8,
          $9, $10, $11,
          $12, $13, $14, $15, $16,
          $17, $18, $19,
          $20, $21,
          $22, $23, $24, $25,
          $26, $27,
          $28, $29, $30::inet
        )`,
        [
          id, requestNumber, userId, service.id, service.optionId,
          service.title, service.category, service.pricingType,
          service.optionLabel, snapshotPrice, totalAmount,
          input.clientType, this.nullIfBlank(input.organizationName), input.clientName.trim(), input.clientPhone.trim(), input.clientEmail.trim(),
          input.subjectTitle.trim(), input.subjectDescription.trim(), input.conflictParties.map((party) => party.trim()),
          appointmentAt, input.consultationDurationMinutes ?? null,
          input.termsVersion.trim(), now, input.cancellationPolicyVersion.trim(), now,
          input.privacyPolicyVersion.trim(), now,
          now, now, input.consentIp ?? null,
        ],
      );

      if (service.requiresAppointment && appointmentAt && input.consultationDurationMinutes) {
        const appointmentNumber = `AP-${new Date().getUTCFullYear()}-${id.padStart(6, '0')}`;
        const endsAt = new Date(appointmentAt.getTime() + input.consultationDurationMinutes * 60_000);
        await client.query(
          `INSERT INTO appointments (
            appointment_number, service_request_id, appointment_type, starts_at, ends_at, client_notes
          ) VALUES ($1, $2, $3, $4, $5, $6)`,
          [appointmentNumber, id, this.appointmentType(service.title), appointmentAt, endsAt, input.subjectDescription.trim()],
        );
      }

      return {
        data: {
          requestNumber,
          status: 'submitted',
          nextStep: 'سيُراجع فريقنا أطراف الموضوع أولاً، ثم يتواصل معك لتأكيد النطاق والمدة والسعر النهائي قبل تفعيل الدفع أو طلب المرفقات.',
        },
      };
    });
  }

  private async findService(client: PoolClient, serviceId: number, serviceOptionId?: number): Promise<ServiceForRequest | undefined> {
    const result = await client.query<ServiceForRequest>(
      `SELECT
        s.id::text AS id,
        s.title,
        s.category,
        s.pricing_type AS "pricingType",
        s.base_price::text AS "basePrice",
        s.requires_appointment AS "requiresAppointment",
        option.id::text AS "optionId",
        option.label AS "optionLabel",
        option.price::text AS "optionPrice"
      FROM services s
      LEFT JOIN service_options option
        ON option.service_id = s.id
        AND option.is_active = TRUE
        AND $2::bigint IS NOT NULL
        AND option.id = $2
      WHERE s.id = $1 AND s.is_active = TRUE`,
      [serviceId, serviceOptionId ?? null],
    );
    return result.rows[0];
  }

  private validate(input: CreateServiceRequestDto): void {
    const textFields = [
      ['الاسم الكامل', input.clientName], ['رقم الجوال', input.clientPhone], ['البريد الإلكتروني', input.clientEmail],
      ['موضوع الطلب', input.subjectTitle], ['وصف الطلب', input.subjectDescription], ['إصدار الشروط', input.termsVersion],
      ['إصدار سياسة الإلغاء', input.cancellationPolicyVersion], ['إصدار سياسة الخصوصية', input.privacyPolicyVersion],
    ];
    for (const [label, value] of textFields) {
      if (typeof value !== 'string' || !value.trim()) throw new BadRequestException(`${label} مطلوب.`);
    }
    if (input.clientName.trim().length > 255 || input.clientEmail.trim().length > 254 || input.subjectTitle.trim().length > 255) throw new BadRequestException('أحد الحقول النصية يتجاوز الحد المسموح.');
    if (input.subjectDescription.trim().length > 10_000) throw new BadRequestException('وصف الطلب يتجاوز 10000 حرف.');
    if ((input.organizationName?.length ?? 0) > 255) throw new BadRequestException('اسم المنشأة يتجاوز الحد المسموح.');
    if (!Number.isInteger(input.serviceId) || input.serviceId <= 0) throw new BadRequestException('الخدمة المختارة غير صالحة.');
    if (input.serviceOptionId !== undefined && (!Number.isInteger(input.serviceOptionId) || input.serviceOptionId <= 0)) throw new BadRequestException('الباقة المختارة غير صالحة.');
    if (input.clientType !== 'individual' && input.clientType !== 'company') throw new BadRequestException('نوع العميل غير صالح.');
    if (input.clientType === 'company' && !input.organizationName?.trim()) throw new BadRequestException('اسم المنشأة مطلوب.');
    if (!/^\+?[0-9 ()-]{8,32}$/.test(input.clientPhone.trim())) throw new BadRequestException('رقم الجوال غير صالح.');
    if (!/^\S+@\S+\.\S+$/.test(input.clientEmail.trim())) throw new BadRequestException('البريد الإلكتروني غير صالح.');
    if (!Array.isArray(input.conflictParties) || input.conflictParties.length === 0 || input.conflictParties.length > 20 || input.conflictParties.some((party) => typeof party !== 'string' || !party.trim() || party.trim().length > 255)) throw new BadRequestException('أطراف الموضوع مطلوبة وبحد أقصى 20 طرفاً و255 حرفاً لكل اسم.');
    if (input.termsVersion.length > 64 || input.cancellationPolicyVersion.length > 64 || input.privacyPolicyVersion.length > 64) throw new BadRequestException('إصدار السياسة غير صالح.');
    if (!input.dataAccuracyAccepted || !input.scopeAndPricingAccepted) throw new BadRequestException('يلزم قبول الإقرارات قبل إرسال الطلب.');
    if (input.preferredAppointmentAt) {
      const appointment = new Date(input.preferredAppointmentAt);
      const now = Date.now();
      if (Number.isNaN(appointment.getTime()) || appointment.getTime() < now + 30 * 60_000 || appointment.getTime() > now + 366 * 24 * 60 * 60_000) throw new BadRequestException('موعد الاستشارة يجب أن يكون مستقبلياً وخلال عام واحد.');
    }
    if (input.consultationDurationMinutes !== undefined && input.consultationDurationMinutes !== 30 && input.consultationDurationMinutes !== 60) throw new BadRequestException('مدة الاستشارة يجب أن تكون 30 أو 60 دقيقة.');
  }

  private nullIfBlank(value?: string): string | null {
    return value?.trim() || null;
  }

  private appointmentType(serviceTitle: string): 'phone' | 'video' | 'in_person' {
    if (serviceTitle.includes('هاتف')) return 'phone';
    if (serviceTitle.includes('مرئية')) return 'video';
    return 'in_person';
  }
}

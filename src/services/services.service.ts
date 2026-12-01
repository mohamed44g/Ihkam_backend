import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';

const serviceCategories = ['consultation', 'legal_review', 'legal_drafting'] as const;
type ServiceCategory = (typeof serviceCategories)[number];

type ServiceRow = {
  id: string;
  category: ServiceCategory;
  title: string;
  slug: string;
  shortDescription: string | null;
  fullDescription: string | null;
  pricingType: 'fixed' | 'starting_from' | 'quote_on_request';
  basePrice: string | null;
  currency: 'SAR';
  executionMethod: string | null;
  location: string | null;
  deliverables: string | null;
  durationLabel: string | null;
  scopeLimit: string | null;
  includes: string[];
  excludes: string[];
  notes: string | null;
  requiresAppointment: boolean;
  allowsAttachments: boolean;
  allowsOnlinePayment: boolean;
  ctaLabel: string | null;
  options: Array<{
    id: string;
    label: string;
    durationMinutes: number | null;
    price: string;
    currency: 'SAR';
  }>;
};

@Injectable()
export class ServicesService {
  constructor(private readonly database: DatabaseService) {}

  async findAll(category?: string): Promise<{ data: ServiceRow[] }> {
    const normalizedCategory = this.normalizeCategory(category);
    const result = await this.database.query<ServiceRow>(this.catalogueQuery, [normalizedCategory ?? null, null]);

    return { data: result.rows };
  }

  async findOne(slug: string): Promise<{ data: ServiceRow }> {
    const result = await this.database.query<ServiceRow>(this.catalogueQuery, [null, slug]);
    const service = result.rows[0];

    if (!service) {
      throw new NotFoundException('الخدمة المطلوبة غير متاحة.');
    }

    return { data: service };
  }

  private normalizeCategory(category?: string): ServiceCategory | undefined {
    if (!category) {
      return undefined;
    }

    if (!serviceCategories.includes(category as ServiceCategory)) {
      throw new BadRequestException('فئة الخدمة غير صالحة.');
    }

    return category as ServiceCategory;
  }

  private readonly catalogueQuery = `
    SELECT
      s.id::text AS "id",
      s.category,
      s.title,
      s.slug,
      s.short_description AS "shortDescription",
      s.full_description AS "fullDescription",
      s.pricing_type AS "pricingType",
      s.base_price::text AS "basePrice",
      s.currency,
      s.execution_method AS "executionMethod",
      s.location,
      s.deliverables,
      s.duration_label AS "durationLabel",
      s.scope_limit AS "scopeLimit",
      s.includes,
      s.excludes,
      s.notes,
      s.requires_appointment AS "requiresAppointment",
      s.allows_attachments AS "allowsAttachments",
      s.allows_online_payment AS "allowsOnlinePayment",
      s.cta_label AS "ctaLabel",
      COALESCE(
        json_agg(
          json_build_object(
            'id', option.id::text,
            'label', option.label,
            'durationMinutes', option.duration_minutes,
            'price', option.price::text,
            'currency', option.currency
          )
          ORDER BY option.id
        ) FILTER (WHERE option.id IS NOT NULL),
        '[]'::json
      ) AS "options"
    FROM services s
    LEFT JOIN service_options option
      ON option.service_id = s.id
      AND option.is_active = TRUE
    WHERE s.is_active = TRUE
      AND ($1::text IS NULL OR s.category = $1)
      AND ($2::text IS NULL OR s.slug = $2)
    GROUP BY s.id
    ORDER BY
      CASE s.category
        WHEN 'consultation' THEN 1
        WHEN 'legal_review' THEN 2
        WHEN 'legal_drafting' THEN 3
      END,
      s.sort_order;
  `;
}

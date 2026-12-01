import { Body, Controller, Headers, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import { ApiBody, ApiCreatedResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthService } from '../auth/auth.service.js';
import { ServiceRequestsService } from './service-requests.service.js';
import type { CreateServiceRequestDto } from './service-requests.service.js';

@ApiTags('Service requests')
@Controller('service-requests')
export class ServiceRequestsController {
  constructor(private readonly serviceRequestsService: ServiceRequestsService, private readonly auth: AuthService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Submit a legal-service request for conflict review' })
  @ApiBody({
    schema: {
      example: {
        serviceId: 1,
        clientType: 'individual',
        clientName: 'اسم العميل',
        clientPhone: '+9665XXXXXXXX',
        clientEmail: 'client@example.com',
        subjectTitle: 'مراجعة عقد إيجار',
        subjectDescription: 'وصف مختصر للموضوع',
        conflictParties: ['اسم الطرف الآخر'],
        preferredAppointmentAt: '2026-12-01T10:00:00.000Z',
        consultationDurationMinutes: 30,
        termsVersion: '2026-11',
        cancellationPolicyVersion: '2026-11',
        privacyPolicyVersion: '2026-11',
        dataAccuracyAccepted: true,
        scopeAndPricingAccepted: true,
      },
    },
  })
  @ApiCreatedResponse({ description: 'Request was received and awaits conflict review.' })
  async create(@Body() body: CreateServiceRequestDto, @Req() request: Request, @Headers('authorization') authorization?: string, @Headers('cookie') cookie?: string) {
    const user = await this.auth.optionalUser(authorization, cookie);
    return this.serviceRequestsService.create({ ...body, consentIp: request.ip }, user ? { id: user.id, email: user.email } : undefined);
  }
}

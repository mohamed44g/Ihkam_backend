import { Injectable } from '@nestjs/common';
import { HealthResponseDto } from './health/dto/health-response.dto.js';

@Injectable()
export class AppService {
  getHealth(): HealthResponseDto {
    return {
      status: 'ok',
      service: 'ehkam-api',
      timestamp: new Date().toISOString(),
    };
  }
}

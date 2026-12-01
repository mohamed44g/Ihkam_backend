import { ApiProperty } from '@nestjs/swagger';

export class HealthResponseDto {
  @ApiProperty({ example: 'ok', enum: ['ok'] })
  status!: 'ok';

  @ApiProperty({ example: 'ehkam-api' })
  service!: string;

  @ApiProperty({ example: '2026-11-23T09:30:00.000Z', format: 'date-time' })
  timestamp!: string;
}

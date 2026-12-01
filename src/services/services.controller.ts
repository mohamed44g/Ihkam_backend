import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { ServicesService } from './services.service.js';

@ApiTags('Services')
@Controller('services')
export class ServicesController {
  constructor(private readonly servicesService: ServicesService) {}

  @Get()
  @ApiOperation({ summary: 'List active legal services' })
  @ApiQuery({
    name: 'category',
    required: false,
    enum: ['consultation', 'legal_review', 'legal_drafting'],
  })
  @ApiOkResponse({ description: 'Active services ordered by category and display order.' })
  findAll(@Query('category') category?: string) {
    return this.servicesService.findAll(category);
  }

  @Get(':slug')
  @ApiOperation({ summary: 'Get one active legal service and its scope' })
  @ApiOkResponse({ description: 'Service details, scope, and active price options.' })
  findOne(@Param('slug') slug: string) {
    return this.servicesService.findOne(slug);
  }
}

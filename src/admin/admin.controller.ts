import { Body, Controller, Get, Headers, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthService } from '../auth/auth.service.js';
import { AdminService, type CreateManagedUserDto, type ManagedServiceDto, type ServiceOptionDto, type UpdateAppointmentDto, type UpdateManagedUserDto, type UpdateRequestDto } from './admin.service.js';

@ApiTags('Administration')
@ApiBearerAuth()
@Controller('admin')
export class AdminController {
  constructor(private readonly auth: AuthService, private readonly admin: AdminService) {}

  private actor(authorization?: string, cookie?: string) { return this.auth.requireAdmin(authorization, cookie); }

  @Get('overview') @ApiOperation({ summary: 'Administration summary, charts, and recent requests' })
  async overview(@Headers('authorization') authorization?: string, @Headers('cookie') cookie?: string) { await this.actor(authorization, cookie); return this.admin.overview(); }

  @Get('users') @ApiOperation({ summary: 'List and search managed users' })
  async users(@Headers('authorization') authorization?: string, @Headers('cookie') cookie?: string, @Query('search') search?: string) { await this.actor(authorization, cookie); return this.admin.users(search); }

  @Post('users') @ApiOperation({ summary: 'Create a client, employee, lawyer, or administrator' })
  async createUser(@Body() body: CreateManagedUserDto, @Headers('authorization') authorization?: string, @Headers('cookie') cookie?: string) { return this.admin.createUser(await this.actor(authorization, cookie), body); }

  @Patch('users/:id') @ApiOperation({ summary: 'Update role, verification, activation, and user data' })
  async updateUser(@Param('id') id: string, @Body() body: UpdateManagedUserDto, @Headers('authorization') authorization?: string, @Headers('cookie') cookie?: string) { return this.admin.updateUser(await this.actor(authorization, cookie), id, body); }

  @Get('services') @ApiOperation({ summary: 'List all services, including inactive services and price options' })
  async services(@Headers('authorization') authorization?: string, @Headers('cookie') cookie?: string) { await this.actor(authorization, cookie); return this.admin.services(); }

  @Post('services') @ApiOperation({ summary: 'Create a legal service' })
  async createService(@Body() body: ManagedServiceDto, @Headers('authorization') authorization?: string, @Headers('cookie') cookie?: string) { return this.admin.createService(await this.actor(authorization, cookie), body); }

  @Patch('services/:id') @ApiOperation({ summary: 'Update service content, price, and publication state' })
  async updateService(@Param('id') id: string, @Body() body: Partial<ManagedServiceDto>, @Headers('authorization') authorization?: string, @Headers('cookie') cookie?: string) { return this.admin.updateService(await this.actor(authorization, cookie), id, body); }

  @Post('services/:id/options') @ApiOperation({ summary: 'Add a duration or pricing option to a service' })
  async createOption(@Param('id') id: string, @Body() body: ServiceOptionDto, @Headers('authorization') authorization?: string, @Headers('cookie') cookie?: string) { return this.admin.createOption(await this.actor(authorization, cookie), id, body); }

  @Patch('service-options/:id') @ApiOperation({ summary: 'Update a service pricing option' })
  async updateOption(@Param('id') id: string, @Body() body: Partial<ServiceOptionDto>, @Headers('authorization') authorization?: string, @Headers('cookie') cookie?: string) { return this.admin.updateOption(await this.actor(authorization, cookie), id, body); }

  @Get('requests') @ApiOperation({ summary: 'List all service requests' })
  async requests(@Headers('authorization') authorization?: string, @Headers('cookie') cookie?: string) { await this.actor(authorization, cookie); return this.admin.requests(); }

  @Patch('requests/:id') @ApiOperation({ summary: 'Update request status, quote, payment status, and internal notes' })
  async updateRequest(@Param('id') id: string, @Body() body: UpdateRequestDto, @Headers('authorization') authorization?: string, @Headers('cookie') cookie?: string) { return this.admin.updateRequest(await this.actor(authorization, cookie), id, body); }

  @Get('appointments') @ApiOperation({ summary: 'List all appointments' })
  async appointments(@Headers('authorization') authorization?: string, @Headers('cookie') cookie?: string) { await this.actor(authorization, cookie); return this.admin.appointments(); }

  @Patch('appointments/:id') @ApiOperation({ summary: 'Update appointment schedule, lawyer, location, and meeting link' })
  async updateAppointment(@Param('id') id: string, @Body() body: UpdateAppointmentDto, @Headers('authorization') authorization?: string, @Headers('cookie') cookie?: string) { return this.admin.updateAppointment(await this.actor(authorization, cookie), id, body); }

  @Get('payments') @ApiOperation({ summary: 'List payment transactions' })
  async payments(@Headers('authorization') authorization?: string, @Headers('cookie') cookie?: string) { await this.actor(authorization, cookie); return this.admin.payments(); }

  @Get('attachments') @ApiOperation({ summary: 'List request attachments and scan state' })
  async attachments(@Headers('authorization') authorization?: string, @Headers('cookie') cookie?: string) { await this.actor(authorization, cookie); return this.admin.attachments(); }

  @Patch('attachments/:id') @ApiOperation({ summary: 'Update attachment security scan state' })
  async updateAttachment(@Param('id') id: string, @Body('scanStatus') scanStatus: string, @Headers('authorization') authorization?: string, @Headers('cookie') cookie?: string) { return this.admin.updateAttachment(await this.actor(authorization, cookie), id, scanStatus); }

  @Get('settings') @ApiOperation({ summary: 'Get editable website settings' })
  async settings(@Headers('authorization') authorization?: string, @Headers('cookie') cookie?: string) { await this.actor(authorization, cookie); return this.admin.settings(); }

  @Patch('settings') @ApiOperation({ summary: 'Update website settings' })
  async updateSettings(@Body() body: Record<string, string>, @Headers('authorization') authorization?: string, @Headers('cookie') cookie?: string) { return this.admin.updateSettings(await this.actor(authorization, cookie), body); }

  @Get('audit-logs') @ApiOperation({ summary: 'List administration audit trail' })
  async auditLogs(@Headers('authorization') authorization?: string, @Headers('cookie') cookie?: string) { await this.actor(authorization, cookie); return this.admin.auditLogs(); }
}

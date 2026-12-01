import { randomBytes } from 'node:crypto';
import { Body, Controller, Get, Headers, Post, Req, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { AuthService, type LoginDto, type RegisterDto, type VerifyOtpDto } from './auth.service.js';

const SESSION_MAX_AGE_MS = 12 * 60 * 60 * 1000;

@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('register') @ApiOperation({ summary: 'Create a client account and initiate verification' })
  register(@Body() body: RegisterDto) { return this.auth.register(body); }

  @Post('login') @ApiOperation({ summary: 'Validate credentials and create a protected server-side session' })
  async login(@Body() body: LoginDto, @Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const result = await this.auth.login(body, this.context(request));
    this.setSessionCookies(response, result.data.accessToken);
    return { data: { user: result.data.user } };
  }

  @Post('verify-otp') @ApiOperation({ summary: 'Verify one-time code and create a protected server-side session' })
  async verifyOtp(@Body() body: VerifyOtpDto, @Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const result = await this.auth.verifyOtp(body, this.context(request));
    this.setSessionCookies(response, result.data.accessToken);
    return { data: { user: result.data.user } };
  }

  @Post('logout') @ApiOperation({ summary: 'Revoke the current session and clear authentication cookies' })
  async logout(@Headers('authorization') authorization: string | undefined, @Headers('cookie') cookie: string | undefined, @Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const result = await this.auth.logout(authorization, cookie, this.context(request));
    const secure = process.env.NODE_ENV === 'production';
    response.clearCookie(secure ? '__Host-ehkam_session' : 'ehkam_session', { httpOnly: true, sameSite: 'strict', secure, path: '/' });
    response.clearCookie('ehkam_csrf', { sameSite: 'strict', secure, path: '/' });
    return result;
  }

  @Get('profile') @ApiOperation({ summary: 'Get authenticated client profile, requests, and appointments' })
  profile(@Headers('authorization') authorization?: string, @Headers('cookie') cookie?: string) { return this.auth.profile(authorization, cookie); }

  @Get('admin-dashboard') @ApiOperation({ summary: 'Get management dashboard; admin role only' })
  adminDashboard(@Headers('authorization') authorization?: string, @Headers('cookie') cookie?: string) { return this.auth.adminDashboard(authorization, cookie); }

  private setSessionCookies(response: Response, token: string) {
    const secure = process.env.NODE_ENV === 'production';
    response.cookie(secure ? '__Host-ehkam_session' : 'ehkam_session', token, {
      httpOnly: true, secure, sameSite: 'strict', path: '/', maxAge: SESSION_MAX_AGE_MS,
    });
    response.cookie('ehkam_csrf', randomBytes(24).toString('base64url'), {
      httpOnly: false, secure, sameSite: 'strict', path: '/', maxAge: SESSION_MAX_AGE_MS,
    });
  }

  private context(request: Request) { return { ip: request.ip, userAgent: request.get('user-agent') }; }
}

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";
import type { Request, Response } from "express";
import * as crypto from "crypto";
import {
  AUTH_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  JwtAuthGuard,
  type AuthUser,
} from "../common/guards/jwt-auth.guard";
import { Permissions, PermissionsGuard, getPermissionsForRole } from "../common/permissions";
import { Public } from "../common/decorators/public.decorator";
import { CurrentUser } from "../common/decorators/current-user.decorator";
import {
  ChangePasswordDto,
  ForgotPasswordDto,
  LoginDto,
  ResetPasswordDto,
} from "./auth.dto";
import { AuthService } from "./auth.service";

// CSRF cookie is readable by JS on purpose (double-submit); its value is random, not a secret.
export const CSRF_COOKIE_NAME = "sp_csrf";

@Controller("auth")
export class AuthController {
  constructor(private readonly authService: AuthService) { }

  private setAuthCookies(
    res: Response,
    accessToken: string,
    refreshToken: string,
    rememberMe: boolean,
  ): void {
    const isProd = process.env.NODE_ENV === "production";
    res.cookie(AUTH_COOKIE_NAME, accessToken, {
      httpOnly: true,
      secure: isProd,
      sameSite: "lax",
      path: "/",
      maxAge: 15 * 60 * 1000,
    });

    res.cookie(REFRESH_COOKIE_NAME, refreshToken, {
      httpOnly: true,
      secure: isProd,
      sameSite: "lax",
      path: "/api/auth",
      maxAge: rememberMe
        ? 30 * 24 * 60 * 60 * 1000
        : 7 * 24 * 60 * 60 * 1000,
    });

    res.cookie(CSRF_COOKIE_NAME, crypto.randomBytes(24).toString("base64url"), {
      httpOnly: false,
      secure: isProd,
      sameSite: "lax",
      path: "/",
      maxAge: rememberMe ? 30 * 24 * 60 * 60 * 1000 : 7 * 24 * 60 * 60 * 1000,
    });
  }

  private clearAuthCookies(res: Response): void {
    const isProd = process.env.NODE_ENV === "production";
    // clearCookie must repeat the set attributes, or the browser keeps the Secure cookie.
    res.clearCookie(AUTH_COOKIE_NAME, {
      httpOnly: true,
      secure: isProd,
      sameSite: "lax",
      path: "/",
    });

    res.clearCookie(REFRESH_COOKIE_NAME, {
      httpOnly: true,
      secure: isProd,
      sameSite: "lax",
      path: "/api/auth",
    });

    res.clearCookie(CSRF_COOKIE_NAME, {
      httpOnly: false,
      secure: isProd,
      sameSite: "lax",
      path: "/",
    });
  }

  @Public()
  @Post("login")
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() dto: LoginDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { accessToken, refreshToken, rememberMe, user } =
      await this.authService.login(
        dto.email,
        dto.password,
        dto.rememberMe === true,
      );

    this.setAuthCookies(res, accessToken, refreshToken, rememberMe);

    return {
      success: true,
      message: "Login successful",
      user,
    };
  }

  @Public()
  @Post("refresh")
  @HttpCode(HttpStatus.OK)
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const refreshToken = req.cookies?.[REFRESH_COOKIE_NAME];
    if (!refreshToken) {
      // Throw instead of res.status(401).json(...): Nest would JSON-encode the passthrough Response again.
      throw new UnauthorizedException("No refresh token provided");
    }

    const { accessToken, newRefreshToken, rememberMe, user } =
      await this.authService.refreshAccessToken(refreshToken);

    this.setAuthCookies(res, accessToken, newRefreshToken, rememberMe);

    return {
      success: true,
      user,
    };
  }

  @Public()
  @Post("logout")
  @HttpCode(HttpStatus.OK)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    // No guard here: logout must work after the 15-min access token expires, or the refresh token would survive.
    const refreshToken = req.cookies?.[REFRESH_COOKIE_NAME];
    const accessToken = req.cookies?.[AUTH_COOKIE_NAME];
    // The service verifies both signatures before revoking; forged tokens revoke nothing.
    await this.authService.revokeToken(accessToken, refreshToken);
    this.clearAuthCookies(res);

    return { success: true, message: "Logged out successfully" };
  }

  @Get("me")
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions("profile.view")
  async me(@CurrentUser() user: AuthUser) {
    if (!user) {
      return { authenticated: false, user: null };
    }
    const fullUser = await this.authService.findUserById(user.sub);
    if (!fullUser) {
      // A deleted user's token must not report "authenticated: true".
      throw new UnauthorizedException(
        "User account not found. Please log in again.",
      );
    }
    return {
      authenticated: true,
      user: this.authService.toPublicUser(fullUser),
    };
  }

  // Settings page loads its saved profile from the database, not stale session state.
  @Get("settings")
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions("profile.view")
  async settings(@CurrentUser() user: AuthUser) {
    const fullUser = await this.authService.findUserById(user.sub);
    if (!fullUser) {
      throw new UnauthorizedException("User account not found. Please log in again.");
    }
    return { success: true, user: this.authService.toPublicUser(fullUser) };
  }

  @Get("permissions")
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions("profile.view")
  async myPermissions(@CurrentUser() user: AuthUser) {
    return {
      role: user.role,
      permissions: getPermissionsForRole(user.role),
    };
  }

  @Post("change-password")
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions("profile.change-password")
  @HttpCode(HttpStatus.OK)
  async changePassword(
    @CurrentUser() user: AuthUser,
    @Body() dto: ChangePasswordDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.authService.changePassword(
      user.sub,
      dto.currentPassword,
      dto.newPassword,
    );
    this.clearAuthCookies(res);
    return { success: true, message: "Password changed. Please log in again." };
  }

  @Public()
  @Post("forgot-password")
  @HttpCode(HttpStatus.OK)
  async forgotPassword(@Body() dto: ForgotPasswordDto) {
    // No SMTP yet: the OTP goes only to the server log, never the response; the reply never reveals whether the account exists.
    const result = await this.authService.requestPasswordReset(dto.email);
    return { success: true, message: result.message };
  }

  @Public()
  @Post("reset-password")
  @HttpCode(HttpStatus.OK)
  async resetPassword(@Body() dto: ResetPasswordDto) {
    await this.authService.resetPassword(dto.email, dto.otp, dto.newPassword);
    return {
      success: true,
      message:
        "Password reset successful. Please log in with your new password.",
    };
  }
}

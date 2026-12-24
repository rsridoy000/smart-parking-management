import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService } from '../../../core/auth/auth.service';
import { RoleService } from '../../../core/services/role.service';
import { LoadingService } from '../../../core/services/loading.service';
import { UserRole } from '../../../shared/models/user.model';

@Component({
  selector: 'app-login',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './login.component.html',
  styleUrl: './login.component.scss',
})
export class LoginComponent implements OnInit {
  private authService = inject(AuthService);
  private roleService = inject(RoleService);
  private loadingService = inject(LoadingService);
  private router = inject(Router);

  emailOrPhone = signal<string>('');
  password = signal<string>('');
  rememberMe = signal<boolean>(false);
  showPassword = signal<boolean>(false);

  errorMessage = signal<string | null>(null);
  successMessage = signal<string | null>(null);
  isSubmitting = signal<boolean>(false);
  private loginRetried = false;

  // Forgot-password modal state: step 1 sends the code, step 2 sets the new password.
  showForgotModal = signal<boolean>(false);
  forgotStep = signal<1 | 2>(1);
  forgotIdentifier = signal<string>('');
  resetCode = signal<string>('');
  newPassword = signal<string>('');
  confirmPassword = signal<string>('');
  forgotError = signal<string | null>(null);
  forgotInfo = signal<string | null>(null);
  isSendingCode = signal<boolean>(false);
  isResettingPassword = signal<boolean>(false);
  showNewPassword = signal<boolean>(false);
  showConfirmPassword = signal<boolean>(false);

  ngOnInit(): void {
    // Pre-warm backend+DB while user types so first login is not cold.
    fetch('/api/health').catch(() => {});
    this.authService.checkSession().subscribe((isAuth) => {
      if (isAuth && this.authService.currentUser()) {
        this.roleService.setCurrentUserFromAuth(this.authService.currentUser()!);
        this.redirectByRole(this.authService.currentUser()!.role);
      }
    });

    if (typeof window !== 'undefined' && window.localStorage) {
      const saved = localStorage.getItem('sp_remember_email');
      if (saved) {
        this.emailOrPhone.set(saved);
        this.rememberMe.set(true);
      }
    }
  }

  onSubmit(): void {
    this.errorMessage.set(null);
    this.successMessage.set(null);

    const identifier = this.emailOrPhone().trim();
    // Trim edge spaces: the backend trims too, so an edge space can never cause a mismatch.
    const pass = this.password().trim();

    if (!identifier || !pass) {
      this.errorMessage.set('Please enter both your email/phone and password.');
      return;
    }

    if (pass.length < 8) {
      this.errorMessage.set('Password must be at least 8 characters.');
      return;
    }

    this.isSubmitting.set(true);
    this.loadingService.show();

    this.authService.login(identifier, pass, this.rememberMe()).subscribe({
      next: (res) => {
        this.loadingService.hide();
        this.isSubmitting.set(false);

        if (res.success && res.user) {
          this.roleService.setCurrentUserFromAuth(res.user);

          if (typeof window !== 'undefined' && window.localStorage) {
            if (this.rememberMe()) {
              localStorage.setItem('sp_remember_email', identifier);
            } else {
              localStorage.removeItem('sp_remember_email');
            }
          }

          this.redirectByRole(res.user.role);
          return;
        }

        this.errorMessage.set(res.message || 'Invalid email/phone or password.');
      },
      error: (err) => { const msg = err?.error?.message || err?.message || ''; if (!this.loginRetried && (err?.status === 503 || String(msg).includes('did not start'))) { this.loginRetried = true; this.errorMessage.set('Server starting, retrying...'); setTimeout(() => this.onSubmit(), 1000); return; }
        this.loadingService.hide();
        this.isSubmitting.set(false);
        this.errorMessage.set(
          err?.error?.message || 'Login failed. Server unreachable.'
        );
      },
    });
  }

  togglePasswordVisibility(): void {
    this.showPassword.update((val) => !val);
  }

  // Open step 1, prefilled with whatever identifier is already typed on the login form.
  onForgotPassword(): void {
    this.resetForgotState();
    this.forgotIdentifier.set(this.emailOrPhone().trim());
    this.showForgotModal.set(true);
  }

  closeForgotPasswordModal(): void {
    this.showForgotModal.set(false);
    this.resetForgotState();
  }

  // Step 1: ask the backend to issue a code to the account Gmail (server log until SMTP is added).
  sendResetCode(): void {
    const identifier = this.forgotIdentifier().trim();
    this.forgotError.set(null);
    this.forgotInfo.set(null);

    if (identifier.length < 3) {
      this.forgotError.set('Please enter your Gmail or username.');
      return;
    }
    // A value with @ must be a valid email; anything else is treated as a username.
    if (identifier.includes('@') && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identifier)) {
      this.forgotError.set('Please enter a valid Gmail address, or your username without @.');
      return;
    }
    if (/\s/.test(identifier)) {
      this.forgotError.set('Gmail or username cannot contain spaces.');
      return;
    }

    this.isSendingCode.set(true);
    this.authService.forgotPassword(identifier).subscribe((res) => {
      this.isSendingCode.set(false);
      if (!res.ok) {
        this.forgotError.set(res.message || 'Could not send the reset code. Please try again.');
        return;
      }
      this.forgotStep.set(2);
      this.forgotInfo.set(
        'If an account exists for this Gmail or username, a 6-digit code has been sent to the Gmail on that account. The code expires in 10 minutes.'
      );
    });
  }

  // Keep only digits in the code box, at most 6.
  onResetCodeChange(value: string): void {
    this.resetCode.set(value.replace(/\D/g, '').slice(0, 6));
  }

  // Back to step 1 so a wrong Gmail or username can be corrected.
  backToForgotStep1(): void {
    this.forgotStep.set(1);
    this.resetCode.set('');
    this.forgotError.set(null);
    this.forgotInfo.set(null);
  }

  // Step 2: verify the code and set the new password, then return to the login form.
  submitResetPassword(): void {
    const identifier = this.forgotIdentifier().trim();
    const code = this.resetCode().trim();
    const next = this.newPassword().trim();
    const confirm = this.confirmPassword().trim();
    this.forgotError.set(null);

    if (!/^\d{6}$/.test(code)) {
      this.forgotError.set('Please enter the 6-digit code sent to your Gmail.');
      return;
    }
    // Same password policy the backend enforces, checked here for a clear message.
    if (!/^(?=.*[A-Z])(?=.*[a-z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/.test(next)) {
      this.forgotError.set(
        'New password must be at least 8 characters with an uppercase letter, a lowercase letter, a number and a symbol.'
      );
      return;
    }
    if (next !== confirm) {
      this.forgotError.set('New password and confirm password do not match.');
      return;
    }

    this.isResettingPassword.set(true);
    this.authService.resetPassword(identifier, code, next).subscribe((res) => {
      this.isResettingPassword.set(false);
      if (!res.ok) {
        this.forgotError.set(
          res.message || 'Invalid or expired code. Please check the code or request a new one.'
        );
        return;
      }
      this.closeForgotPasswordModal();
      this.errorMessage.set(null);
      this.successMessage.set('Password reset successful. Please log in with your new password.');
      this.emailOrPhone.set(identifier);
      this.password.set('');
    });
  }

  // Clear every forgot-password field so the modal always opens fresh.
  private resetForgotState(): void {
    this.forgotStep.set(1);
    this.forgotIdentifier.set('');
    this.resetCode.set('');
    this.newPassword.set('');
    this.confirmPassword.set('');
    this.forgotError.set(null);
    this.forgotInfo.set(null);
    this.isSendingCode.set(false);
    this.isResettingPassword.set(false);
    this.showNewPassword.set(false);
    this.showConfirmPassword.set(false);
  }

  // Every role lands on the dashboard after login, including guards.
  private redirectByRole(role: UserRole): void {
    switch (role) {
      case 'super-admin':
      case 'owner':
      case 'manager':
      case 'guard':
      default:
        this.router.navigate(['/dashboard']);
    }
  }
}

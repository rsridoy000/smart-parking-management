import { Component, OnInit, inject, signal, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormBuilder, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { RoleService } from '../../core/services/role.service';
import { OwnerService } from '../../core/services/owner.service';
import { AuthService } from '../../core/auth/auth.service';
import { Router } from '@angular/router';
import { ROLE_LABELS, User } from '../../shared/models/user.model';

@Component({
  selector: 'app-settings',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule],
  templateUrl: './settings.component.html',
  styleUrl: './settings.component.scss',
})
export class SettingsComponent implements OnInit {
  private roleService = inject(RoleService);
  private ownerService = inject(OwnerService);
  private authService = inject(AuthService);
  private router = inject(Router);
  private fb = inject(FormBuilder);

  currentUser = this.roleService.currentUser;
  currentRole = this.roleService.currentRole;

  activeTab = signal<'profile' | 'security'>('profile');

  avatarPreview = signal<string | null>(null);

  toastMessage = signal<string | null>(null);
  toastType = signal<'success' | 'error'>('success');

  // Profile edit: every field optional, format checks only apply to filled fields.
  profileForm: FormGroup = this.fb.group({
    name: ['', [Validators.minLength(3)]],
    email: ['', [Validators.email]],
    username: ['', [Validators.minLength(3)]],
    phone: [''],
    bio: [''],
  });

  passwordForm: FormGroup = this.fb.group({
    currentPassword: ['', [Validators.required]],
    newPassword: ['', [Validators.required, Validators.minLength(8)]],
    confirmPassword: ['', [Validators.required]],
  });

  showForgotModal = signal<boolean>(false);

  showCurrentPassword = signal<boolean>(false);
  showNewPassword = signal<boolean>(false);
  showConfirmPassword = signal<boolean>(false);

  currentPasswordValue = signal<string>('');
  newPasswordValue = signal<string>('');
  confirmPasswordValue = signal<string>('');

  hasMinLength = computed(() => this.newPasswordValue().trim().length >= 8);
  hasUppercase = computed(() => /[A-Z]/.test(this.newPasswordValue()));
  hasLowercase = computed(() => /[a-z]/.test(this.newPasswordValue()));
  hasNumber = computed(() => /\d/.test(this.newPasswordValue()));
  hasSymbol = computed(() => /[^A-Za-z0-9]/.test(this.newPasswordValue()));

  passwordsMatch = computed(() => {
    const newPwd = this.newPasswordValue().trim();
    const confPwd = this.confirmPasswordValue().trim();
    return newPwd.length > 0 && confPwd.length > 0 && newPwd === confPwd;
  });

  passwordsMismatch = computed(() => {
    const newPwd = this.newPasswordValue().trim();
    const confPwd = this.confirmPasswordValue().trim();
    return confPwd.length > 0 && newPwd !== confPwd;
  });

  isSameAsCurrentPassword = computed(() => {
    const curr = this.currentPasswordValue().trim();
    const next = this.newPasswordValue().trim();
    return curr.length > 0 && next.length > 0 && curr === next;
  });

  isPasswordCriteriaMet = computed(() => {
    return (
      this.hasMinLength() &&
      this.hasUppercase() &&
      this.hasLowercase() &&
      this.hasNumber() &&
      this.hasSymbol()
    );
  });

  isPasswordSubmittable = computed(() => {
    const hasCurrent = this.currentPasswordValue().trim().length > 0;
    return (
      hasCurrent &&
      !this.isSameAsCurrentPassword() &&
      this.isPasswordCriteriaMet() &&
      this.passwordsMatch()
    );
  });

  savingProfile = signal<boolean>(false);

  ngOnInit(): void {
    this.passwordForm.get('currentPassword')?.valueChanges.subscribe((val) => {
      this.currentPasswordValue.set(val || '');
    });
    this.passwordForm.get('newPassword')?.valueChanges.subscribe((val) => {
      this.newPasswordValue.set(val || '');
    });
    this.passwordForm.get('confirmPassword')?.valueChanges.subscribe((val) => {
      this.confirmPasswordValue.set(val || '');
    });

    const user = this.authService.currentUser() || this.currentUser();
    if (user) this.applySavedUser(user);

    // Reload/login restore: the database row is the source of truth for every settings field.
    this.authService.getSettings().subscribe((res) => {
      if (res.ok && res.user) {
        const cur = this.authService.currentUser();
        if (cur) this.authService.currentUser.set({ ...cur, ...res.user, avatarUrl: res.user.avatarUrl });
        this.roleService.updateCurrentUser({ ...res.user, avatarUrl: res.user.avatarUrl });
        this.applySavedUser(res.user);
      } else {
        this.showToast(res.message || 'Could not load saved settings.', 'error');
      }
    });
  }

  // Only real saved values fill the form: no fake phone/bio/username defaults that fail or overwrite data.
  private applySavedUser(user: User): void {
    this.avatarPreview.set(user.avatarUrl || null);
    this.profileForm.patchValue({
      name: user.name || '',
      email: user.email || '',
      username: user.username || '',
      phone: user.phone || '',
      bio: user.bio || '',
    });
  }

  cancelPassword(): void {
    this.passwordForm.reset();
    this.currentPasswordValue.set('');
    this.newPasswordValue.set('');
    this.confirmPasswordValue.set('');
  }

  cancelProfile(): void {
    const user = this.authService.currentUser() || this.currentUser();
    if (!user) return;
    this.applySavedUser(user);
  }

  getRoleName(): string {
    const role = this.currentRole();
    return role ? ROLE_LABELS[role] : '';
  }

  onFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files[0]) {
      const file = input.files[0];

      if (file.size > 6 * 1024 * 1024) {
        this.showToast('Image size should be less than 6MB', 'error');
        return;
      }

      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result as string;
        this.avatarPreview.set(result);
        this.showToast('Profile image selected! Click "Save Changes" to apply.', 'success');
      };
      reader.readAsDataURL(file);
    }
  }

  removePhoto(): void {
    this.avatarPreview.set(null);
    this.showToast('Profile photo removed. Initials will be displayed.', 'success');
  }

  // Accept +880/880/spaced numbers and send the plain 01... form the database stores.
  private normalizePhone(raw: string): string {
    const digits = (raw || '').replace(/[\s\-()]/g, '');
    if (digits.startsWith('+880')) return `0${digits.slice(4)}`;
    if (digits.startsWith('880')) return `0${digits.slice(3)}`;
    return digits;
  }

  saveProfile(): void {
    if (this.profileForm.invalid) {
      this.profileForm.markAllAsTouched();
      this.showToast('Please fix the filled profile fields correctly.', 'error');
      return;
    }
    const val = this.profileForm.value;
    const current = this.authService.currentUser() || this.currentUser();
    if (!current) {
      this.showToast('Session expired. Please log in again.', 'error');
      return;
    }

    // Only changed fields are sent: a photo-only save never sends phone/email, so it can never hit a duplicate error.
    const changed = (next: string, prev?: string) => {
      const value = (next || '').trim();
      return value && value !== (prev || '').trim() ? value : undefined;
    };
    const name = changed(val.name, current.name);
    const email = changed((val.email || '').toLowerCase(), (current.email || '').toLowerCase());
    const phoneRaw = this.normalizePhone((val.phone || '').trim());
    const phone =
      phoneRaw && phoneRaw !== this.normalizePhone(current.phone || '') ? phoneRaw : undefined;
    // Bio is clearable: blanking a saved bio sends explicit null; other blank fields still mean unchanged.
    const bio = !(val.bio || '').trim() && (current.bio || '').trim() ? null : changed(val.bio, current.bio);
    const avatarUrl =
      (this.avatarPreview() || null) !== (current.avatarUrl || null)
        ? this.avatarPreview()
        : undefined;
    if (phone && !/^01\d{9}$/.test(phone)) {
      this.showToast('Phone number must be a valid 11-digit BD mobile number (e.g. 01712345678).', 'error');
      return;
    }
    if (!name && !email && !phone && bio === undefined && avatarUrl === undefined) {
      this.showToast('No changes to save.', 'success');
      return;
    }

    this.savingProfile.set(true);
    this.ownerService
      .syncProfileFromUser({
        id: current.id,
        username: current.username || val.username,
        role: current.role,
        name,
        email,
        phone,
        bio,
        avatarUrl,
      })
      .subscribe((res) => {
        this.savingProfile.set(false);
        if (res.ok) {
          // Local state changes only after the database save succeeds.
          const saved = res.user;
          this.roleService.updateCurrentUser(
            saved
              ? { ...saved, avatarUrl: saved.avatarUrl }
              : { name: name || current.name, email: email || current.email, phone: phone || current.phone, bio: bio === undefined ? current.bio : (bio ?? undefined), avatarUrl: this.avatarPreview() || undefined }
          );
          if (saved) this.applySavedUser(saved);
          this.showToast('Profile saved to database.', 'success');
        } else {
          this.showToast(res.message || 'Profile was not saved. Please try again.', 'error');
        }
      });
  }

  savePassword(): void {
    if (this.passwordForm.invalid) {
      this.passwordForm.markAllAsTouched();
      this.showToast('Please fill in all required password fields.', 'error');
      return;
    }

    // Login trims the password, so trim here too or the new password could never log in.
    const currentPassword = (this.passwordForm.value.currentPassword || '').trim();
    const newPassword = (this.passwordForm.value.newPassword || '').trim();
    const confirmPassword = (this.passwordForm.value.confirmPassword || '').trim();

    if (!this.hasMinLength()) {
      this.showToast('Password must be at least 8 characters long.', 'error');
      return;
    }

    if (!this.hasUppercase()) {
      this.showToast('Password must contain at least one uppercase letter (A-Z).', 'error');
      return;
    }

    if (!this.hasLowercase()) {
      this.showToast('Password must contain at least one lowercase letter (a-z).', 'error');
      return;
    }

    if (!this.hasNumber()) {
      this.showToast('Password must contain at least one number (0-9).', 'error');
      return;
    }

    if (!this.hasSymbol()) {
      this.showToast('Password must contain at least one special symbol (!@#$%^&*).', 'error');
      return;
    }

    if (currentPassword === newPassword) {
      this.showToast('New password cannot be the same as current password.', 'error');
      return;
    }

    if (newPassword !== confirmPassword) {
      this.showToast('New passwords do not match!', 'error');
      return;
    }

    this.authService.changePassword(currentPassword, newPassword).subscribe((res) => {
      if (res.ok) {
        this.passwordForm.reset();
        this.currentPasswordValue.set('');
        this.newPasswordValue.set('');
        this.confirmPasswordValue.set('');
        this.showToast('Password changed. Please log in again.', 'success');
        // The backend already cleared the cookies and bumped the token version, so go straight to login.
        void this.router.navigate(['/login']);
      } else {
        this.showToast(res.message || 'Failed to update password. Check your current password.', 'error');
      }
    });
  }

  // No self-service reset exists yet: a super-admin resets passwords through owner/staff management.
  openForgotPasswordModal(): void {
    this.showForgotModal.set(true);
  }

  closeForgotPasswordModal(): void {
    this.showForgotModal.set(false);
  }

  showToast(msg: string, type: 'success' | 'error' = 'success'): void {
    this.toastMessage.set(msg);
    this.toastType.set(type);
    setTimeout(() => {
      this.toastMessage.set(null);
    }, 3500);
  }
}

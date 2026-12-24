// Shared password policy: one rule for backend validation, frontend hints and tests.
export const PASSWORD_MIN_LENGTH = 8;

export const PASSWORD_COMPLEXITY_REGEX =
  /^(?=.*[A-Z])(?=.*[a-z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/;

export const PASSWORD_POLICY_MESSAGE =
  'Password must be at least 8 characters and contain an uppercase letter, a lowercase letter, a number and a symbol';

// Returns the policy error message, or null when the password is acceptable.
export function getPasswordPolicyError(password: string): string | null {
  if (!password || password.length < PASSWORD_MIN_LENGTH) {
    return 'Password must be at least 8 characters';
  }
  if (!PASSWORD_COMPLEXITY_REGEX.test(password)) {
    return PASSWORD_POLICY_MESSAGE;
  }
  return null;
}

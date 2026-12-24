import { BadRequestException } from '@nestjs/common';
import { getPasswordPolicyError } from '@smart-parking/shared-types';

// The policy itself lives in shared-types; the backend only turns a failure into an HTTP error.
export {
  PASSWORD_COMPLEXITY_REGEX,
  PASSWORD_MIN_LENGTH,
  PASSWORD_POLICY_MESSAGE,
  getPasswordPolicyError,
} from '@smart-parking/shared-types';

export function assertPasswordPolicy(password: string): void {
  const error = getPasswordPolicyError(password);
  if (error) {
    throw new BadRequestException(error);
  }
}

import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'isPublic';
// Mark a route public so the global guards skip it (login, health check).
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

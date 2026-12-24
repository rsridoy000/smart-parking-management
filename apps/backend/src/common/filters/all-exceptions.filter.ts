import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';

export interface MappedError {
  statusCode: number;
  message: string | string[];
  error: string;
}

// Duplicate-key constraint names become a field the user can actually fix.
function duplicateMessage(constraint: string): string {
  const name = constraint.toLowerCase();
  if (name.includes('username')) return 'This username is already taken. Choose a different username.';
  if (name.includes('email')) return 'This Gmail is already used by another account. Use a different Gmail.';
  if (name.includes('token')) return 'This token is already used by another vehicle. Use a different token.';
  if (name.includes('transaction')) return 'This transaction ID is already recorded. Check the transaction ID and try again.';
  if (name.includes('invoice')) return 'This invoice number already exists. Reload the page and try again.';
  if (name.includes('vehicle')) return 'This vehicle already has an active registration. Check the vehicle number.';
  if (name.includes('slot')) return 'This slot is already taken. Choose a different slot.';
  if (name.includes('serial')) return 'A registration with this serial already exists. Reload the page and try again.';
  if (name.includes('owner_code') || name.includes('staff_code')) return 'This user code already exists. Reload the page and try again.';
  return 'This record already exists (duplicate value). Change the value and try again.';
}

// Every known failure becomes a clear, actionable message; only a truly unknown bug stays 500.
export function mapExceptionToResponse(exception: unknown): MappedError {
  if (exception instanceof HttpException) {
    const statusCode = exception.getStatus();
    const body = exception.getResponse();
    if (typeof body === 'string') {
      return { statusCode, message: body, error: HttpStatus[statusCode] ?? 'Error' };
    }
    const record = (body ?? {}) as { message?: string | string[]; error?: string };
    return {
      statusCode,
      message: record.message ?? exception.message,
      error: record.error ?? HttpStatus[statusCode] ?? 'Error',
    };
  }

  const err = (exception ?? {}) as {
    code?: string;
    constraint?: string;
    type?: string;
    status?: number;
    statusCode?: number;
    name?: string;
  };

  // Express body-parser failures arrive before Nest validation, so map them here too.
  if (err.type === 'entity.too.large' || err.status === 413 || err.statusCode === 413) {
    return {
      statusCode: 413,
      message: 'The uploaded data is too large. Use a smaller photo/file and try again.',
      error: 'Payload Too Large',
    };
  }
  if (err.type === 'entity.parse.failed' || (err.name === 'SyntaxError' && 'body' in err)) {
    return {
      statusCode: 400,
      message: 'The request data is invalid. Reload the page and try again.',
      error: 'Bad Request',
    };
  }

  switch (err.code) {
    case '23505': // unique_violation
      return { statusCode: 409, message: duplicateMessage(err.constraint ?? ''), error: 'Conflict' };
    case '23503': // foreign_key_violation
      return {
        statusCode: 400,
        message:
          'This could not be saved because a related record no longer exists, or this record is still in use. Reload the page, select the record again, and try again.',
        error: 'Bad Request',
      };
    case '23502': // not_null_violation
    case '23514': // check_violation
      return {
        statusCode: 400,
        message: 'A required value is missing or not allowed. Check every field and try again.',
        error: 'Bad Request',
      };
    case '22001': // string_data_right_truncation
      return {
        statusCode: 400,
        message: 'One of the values is too long. Shorten it and try again.',
        error: 'Bad Request',
      };
    case '22P02': // invalid_text_representation, e.g. a non-UUID id in the URL
    case '22023': // invalid_parameter_value
      return {
        statusCode: 400,
        message: 'The record id or one of the values has an invalid format. Reload the page and select the record again.',
        error: 'Bad Request',
      };
    case '22003': // numeric_value_out_of_range
      return {
        statusCode: 400,
        message: 'The amount is too large. Enter a smaller amount and try again.',
        error: 'Bad Request',
      };
    case '22007': // invalid_datetime_format
    case '22008': // datetime_field_overflow
      return {
        statusCode: 400,
        message: 'The date is invalid. Check the date and try again.',
        error: 'Bad Request',
      };
    case '40001': // serialization_failure
    case '40P01': // deadlock_detected
      return {
        statusCode: 409,
        message: 'Another request changed this record at the same time. Please try again.',
        error: 'Conflict',
      };
    case '42703': // undefined_column
    case '42P01': // undefined_table
      return {
        statusCode: 503,
        message:
          'The database on this PC is not updated yet. Restart the backend once so it updates the database, then try again.',
        error: 'Service Unavailable',
      };
    case '57014': // query_canceled (statement timeout)
    case '57P03': // cannot_connect_now
    case '08001':
    case '08004':
    case '08006':
    case 'ECONNREFUSED':
    case 'ENOTFOUND':
    case 'ETIMEDOUT':
    case 'ECONNRESET':
      return {
        statusCode: 503,
        message: 'Database connection failed on this PC. Check PostgreSQL is running, then try again.',
        error: 'Service Unavailable',
      };
    default:
      return {
        statusCode: 500,
        message: 'Something went wrong on the server. Please try again; if it keeps happening, restart the backend.',
        error: 'Internal Server Error',
      };
  }
}

// Global safety net: no raw PostgreSQL error ever reaches the user as a bare Internal Server Error.
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();
    const mapped = mapExceptionToResponse(exception);
    const where = `${request?.method ?? '?'} ${request?.originalUrl ?? request?.url ?? '?'}`;

    if (mapped.statusCode >= 500) {
      const stack = exception instanceof Error ? exception.stack : String(exception);
      this.logger.error(`${where} -> ${mapped.statusCode}: ${stack}`);
    } else if (!(exception instanceof HttpException)) {
      // Mapped database/body errors are logged with the endpoint so the cause is findable later.
      const code = (exception as { code?: string } | null)?.code ?? 'no-code';
      this.logger.warn(`${where} -> ${mapped.statusCode} (db/body code ${code}): ${String(mapped.message)}`);
    }

    response.status(mapped.statusCode).json({
      statusCode: mapped.statusCode,
      message: mapped.message,
      error: mapped.error,
    });
  }
}

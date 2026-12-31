import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import type { Request } from 'express';
import { rm } from 'node:fs/promises';
import { catchError, from, mergeMap, type Observable, throwError } from 'rxjs';

/** Multer's files on a request: a list, or a list per field. */
type WithFiles = Request & {
  files?: { path: string }[] | Record<string, { path: string }[]>;
};

/**
 * Deletes a request's uploaded files when it fails before its service took
 * them (Nayaka fork): a field or parameter that breaks a rule fails in a pipe,
 * after multer stored the files. Goes after the file interceptor.
 */
@Injectable()
export class RemoveUploadsOnError implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<WithFiles>();
    return next.handle().pipe(
      catchError((error: unknown) => {
        const files = request.files;
        const paths = (
          Array.isArray(files) ? files : Object.values(files ?? {}).flat()
        ).map((file) => file.path);
        return from(
          Promise.all(paths.map((path) => rm(path, { force: true }))),
        ).pipe(mergeMap(() => throwError(() => error)));
      }),
    );
  }
}

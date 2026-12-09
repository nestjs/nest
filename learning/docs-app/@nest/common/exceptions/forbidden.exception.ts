import { HttpException } from './http.exception.js';

export class ForbiddenException extends HttpException {
  constructor() {
    super({ statusCode: 403, message: 'Forbidden resource', error: 'Forbidden' }, 403);
  }
}

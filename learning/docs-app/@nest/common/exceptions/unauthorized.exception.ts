import { HttpException } from './http.exception.js';

export class UnauthorizedException extends HttpException {
  constructor() {
    super({ statusCode: 401, message: 'Unauthorized' }, 401);
  }
}

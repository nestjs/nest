import {
  type CallHandler,
  type NestInterceptor,
  UseInterceptors,
} from '@nestjs/common';
import {
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
  type WsResponse,
} from '@nestjs/websockets';
import { from, map } from 'rxjs';

class AsyncMapInterceptor implements NestInterceptor {
  intercept(_: unknown, next: CallHandler<WsResponse<number>>) {
    return next.handle().pipe(
      map(async ({ event, data }) => {
        await new Promise(resolve => setTimeout(resolve, 20 / data));
        if (data === 3) {
          throw new Error('Lookup failed');
        }
        return { event, data: data * 10 };
      }),
    );
  }
}

@WebSocketGateway(8080)
@UseInterceptors(AsyncMapInterceptor)
export class AsyncMapGateway {
  @SubscribeMessage('push')
  onPush(@MessageBody() values: number[]) {
    return from(values.map(data => ({ event: 'pop', data })));
  }
}

import {
  BeforeApplicationShutdown,
  Controller,
  Get,
  MessageEvent,
  Sse,
} from '@nestjs/common';
import { Observable, Subject } from 'rxjs';

@Controller()
export class AppController implements BeforeApplicationShutdown {
  private readonly events$ = new Subject<MessageEvent>();

  @Get('slow')
  async slow() {
    // Simulate work
    await new Promise(resolve => setTimeout(resolve, 500));
    return 'ok';
  }

  @Sse('events')
  events(): Observable<MessageEvent> {
    return this.events$;
  }

  beforeApplicationShutdown() {
    this.events$.complete();
  }
}

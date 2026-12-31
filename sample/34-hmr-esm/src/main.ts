import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';

async function bootstrap() {
  if (import.meta.webpackHot?.data?.closePromise) {
    // wait for the previous application instance to fully shut down
    await import.meta.webpackHot.data.closePromise;
  }

  const app = await NestFactory.create(AppModule, {
    forceCloseConnections: !!import.meta.webpackHot,
  });
  app.useGlobalPipes(new ValidationPipe());

  await app.listen(process.env.PORT ?? 3000);
  console.log(`Application is running on: ${await app.getUrl()}`);

  return app;
}
const appPromise = bootstrap();

// Accept updates right away, and not when the application has started: Rspack
// can't recover from an update that arrives before this call.
if (import.meta.webpackHot) {
  import.meta.webpackHot.accept();
  import.meta.webpackHot.dispose(data => {
    data.closePromise = appPromise.then(
      app => app.close(),
      () => undefined,
    );
  });
}

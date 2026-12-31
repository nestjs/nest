import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

declare const module: any;

async function bootstrap() {
  if (module.hot?.data?.closePromise) {
    // wait for the previous application instance to fully shut down
    await module.hot.data.closePromise;
  }

  const app = await NestFactory.create(AppModule, {
    forceCloseConnections: !!module.hot,
  });
  await app.listen(3000);
  console.log(`Application is running on: ${await app.getUrl()}`);

  return app;
}
const appPromise = bootstrap();

// Accept updates right away, and not when the application has started: webpack
// can't recover from an update that arrives before this call.
if (module.hot) {
  module.hot.accept();
  module.hot.dispose((data: any) => {
    data.closePromise = appPromise.then(
      app => app.close(),
      () => undefined,
    );
  });
}

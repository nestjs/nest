import { INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test, TestingModule } from '@nestjs/testing';
import express from 'express';
import { AppModule } from '../src/app.module.js';

describe('Listen (Express Application)', () => {
  let testModule: TestingModule;
  let app: INestApplication;

  beforeEach(async () => {
    testModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = testModule.createNestApplication(new ExpressAdapter(express()));
  });

  afterEach(async () => {
    await app.close();
  });

  it('should resolve with httpServer on success', async () => {
    const response = await app.listen(3000);
    expect(response).toEqual(app.getHttpServer());
  });

  it('should reject a busy port and only call the successful retry callback', async () => {
    const server = await app.listen(0, '127.0.0.1');
    const port = server.address().port;
    const secondApp = testModule.createNestApplication(
      new ExpressAdapter(express()),
    );
    const callbacks: string[] = [];
    try {
      await expect(
        secondApp.listen(port, '127.0.0.1', () => callbacks.push('busy')),
      ).rejects.toMatchObject({ code: 'EADDRINUSE' });

      await secondApp.listen(0, '127.0.0.1', () => callbacks.push('retry'));
      expect(callbacks).toEqual(['retry']);
    } finally {
      await secondApp.close();
    }
  });

  it('should reject if there is an invalid host', async () => {
    await expect(app.listen(3000, '1')).rejects.toMatchObject({
      code: 'EADDRNOTAVAIL',
    });
  });
});

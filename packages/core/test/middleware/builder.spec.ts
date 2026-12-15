import {
  Controller,
  Delete,
  Get,
  Head,
  Options,
  Patch,
  Post,
  Put,
  RequestMethod,
  Version,
  VERSION_NEUTRAL,
  VersioningType,
} from '../../../common/index.js';
import { MiddlewareConfigProxy } from '../../../common/interfaces/index.js';
import { ApplicationConfig } from '../../application-config.js';
import { InvalidMiddlewareConfigurationException } from '../../errors/exceptions/invalid-middleware-configuration.exception.js';
import { NestContainer } from '../../injector/container.js';
import { MiddlewareBuilder } from '../../middleware/builder.js';
import { RouteInfoPathExtractor } from '../../middleware/route-info-path-extractor.js';
import { RoutesMapper } from '../../middleware/routes-mapper.js';
import { mapToExcludeRoute } from '../../middleware/utils.js';
import { NoopHttpAdapter } from './../utils/noop-adapter.js';

describe('MiddlewareBuilder', () => {
  let builder: MiddlewareBuilder;

  beforeEach(() => {
    const container = new NestContainer();
    const appConfig = new ApplicationConfig();
    appConfig.enableVersioning({ type: VersioningType.URI });
    builder = new MiddlewareBuilder(
      new RoutesMapper(container, appConfig),
      new NoopHttpAdapter({}),
      new RouteInfoPathExtractor(appConfig),
    );
  });
  describe('apply', () => {
    it('should return configuration proxy', () => {
      const configProxy = builder.apply([]);
      const metatype = (MiddlewareBuilder as any).ConfigProxy;
      expect(configProxy instanceof metatype).toBe(true);
    });

    describe('configuration proxy', () => {
      describe('when "forRoutes()" called', () => {
        let configProxy: MiddlewareConfigProxy;
        beforeEach(() => {
          configProxy = builder.apply([]);
        });
        @Controller('path')
        class Test {
          @Get('route')
          public getAll() {}

          @Version('1')
          @Get('versioned')
          public getAllVersioned() {}
        }
        const route = { path: '/test', method: RequestMethod.GET };

        it('should store configuration passed as argument', () => {
          configProxy.forRoutes(route, Test);

          expect(builder.build()).toEqual([
            {
              middleware: [],
              forRoutes: [
                {
                  method: RequestMethod.GET,
                  path: route.path,
                },
                {
                  method: RequestMethod.GET,
                  path: '/path/route',
                },
                {
                  method: RequestMethod.GET,
                  path: '/path/versioned',
                  version: '1',
                },
              ],
            },
          ]);
        });

        it('should throw when a middleware is neither a class nor a function', () => {
          class AuthMiddleware {
            use(req: unknown, res: unknown, next: () => void) {}
          }
          const invalidMiddleware: any[] = [
            new AuthMiddleware(),
            { default: (req: unknown, res: unknown, next: () => void) => {} },
            [[AuthMiddleware]],
          ];
          for (const middleware of invalidMiddleware) {
            expect(() => builder.apply(middleware).forRoutes(Test)).toThrow(
              InvalidMiddlewareConfigurationException,
            );
          }
          expect(builder.build()).toEqual([]);

          builder.apply(AuthMiddleware, undefined!, [null!]).forRoutes(route);
          expect(builder.build()).toEqual([
            { middleware: [AuthMiddleware], forRoutes: [route] },
          ]);
        });

        @Controller('users')
        class UsersController {
          @Head('rsvp')
          hRsvp() {}

          @Options('rsvp')
          oRsvp() {}

          @Get('rsvp')
          gRsvp() {}

          @Post('rsvp')
          pRsvp() {}

          @Put('rsvp')
          puRsvp() {}

          @Patch('rsvp')
          ptRsvp() {}

          @Delete('rsvp')
          dRsvp() {}

          @Post()
          create() {}

          @Get()
          findAll() {}

          @Get(':id')
          findOne() {}

          @Patch(':id')
          update() {}

          @Delete(':id')
          remove() {}
        }

        it('should remove overlapping routes', () => {
          configProxy.forRoutes(UsersController);

          expect(builder.build()).toEqual([
            {
              middleware: [],
              forRoutes: [
                {
                  method: RequestMethod.HEAD,
                  path: '/users/rsvp',
                },
                {
                  method: RequestMethod.OPTIONS,
                  path: '/users/rsvp',
                },
                {
                  method: RequestMethod.POST,
                  path: '/users/rsvp',
                },
                {
                  method: RequestMethod.PUT,
                  path: '/users/rsvp',
                },
                {
                  method: RequestMethod.POST,
                  path: '/users/',
                },
                {
                  method: RequestMethod.GET,
                  path: '/users/',
                },
                {
                  method: RequestMethod.GET,
                  path: '/users/:id',
                },
                {
                  method: RequestMethod.PATCH,
                  path: '/users/:id',
                },
                {
                  method: RequestMethod.DELETE,
                  path: '/users/:id',
                },
                // Overlapping:
                // {
                //   method: RequestMethod.GET,
                //   path: '/users/rsvp',
                // },
                // {
                //   method: RequestMethod.PATCH,
                //   path: '/users/rsvp',
                // },
                // {
                //   method: RequestMethod.DELETE,
                //   path: '/users/rsvp',
                // },
              ],
            },
          ]);
        });

        it('should not remove a route the parameterized one is not mounted on', () => {
          const routes = [
            { path: '/docs/:id.json', method: RequestMethod.GET },
            { path: '/docs/admin', method: RequestMethod.GET },
            { path: '/files/:id', method: RequestMethod.GET },
            { path: '/files/{*path}', method: RequestMethod.GET },
            { path: '/files/*path', method: RequestMethod.GET },
            { path: '/projects/:id/files/*', method: RequestMethod.GET },
            { path: '/projects/:id/files', method: RequestMethod.GET },
            { path: '/reports/:id', method: RequestMethod.GET },
            { path: '/reports/:slug', method: RequestMethod.GET },
          ];
          configProxy.forRoutes(...routes);

          expect(builder.build()[0].forRoutes).toEqual(routes);
        });

        @Controller('invoices')
        class InvoicesController {
          @Get()
          findAll() {}
        }

        it.each(['{*page}', '*', '{:page}'])(
          'should not remove the root route of a controller next to ":tenant/%s"',
          tail => {
            // The root route is mounted on "/invoices/" and served at
            // "/invoices", which the parameterized route only matches with
            // the trailing slash
            @Controller(':tenant')
            class TenantPagesController {
              @Get(tail)
              findPage() {}
            }
            configProxy.forRoutes(InvoicesController, TenantPagesController);

            expect(
              builder.build()[0].forRoutes.map(({ path }: any) => path),
            ).toEqual(['/invoices/', `/:tenant/${tail}`]);
          },
        );

        it('should not remove the root route of a controller next to an optional parameter of its own', () => {
          @Controller('a')
          class AController {
            @Get()
            findAll() {}

            @Get('{:id}')
            findOne() {}
          }
          configProxy.forRoutes(AController);

          expect(builder.build()[0].forRoutes).toEqual([
            { path: '/a/', method: RequestMethod.GET },
            { path: '/a/{:id}', method: RequestMethod.GET },
          ]);
        });

        it('should remove the root route of a controller covered by the root route of a parameterized one', () => {
          @Controller(':tenant')
          class TenantController {
            @Get()
            findOne() {}
          }
          configProxy.forRoutes(InvoicesController, TenantController);

          expect(builder.build()[0].forRoutes).toEqual([
            { path: '/:tenant/', method: RequestMethod.GET },
          ]);
        });

        it.each(['{/:lang}', '{/:lang}{/:page}', '{/*path}'])(
          'should not remove the root route next to "%s"',
          path => {
            // An empty match of the route plus a trailing slash is all that
            // makes it reach "/", and the root route is served at "//" as well
            const routes = [
              { path: '/', method: RequestMethod.GET },
              { path, method: RequestMethod.GET },
            ];
            configProxy.forRoutes(...routes);

            expect(builder.build()[0].forRoutes).toEqual(routes);
          },
        );

        it('should not remove the root route of a controller next to a controller at an optional parameter', () => {
          @Controller()
          class RootController {
            @Get()
            findAll() {}
          }

          @Controller('{/:lang}')
          class LocalizedController {
            @Get()
            findPage() {}
          }
          configProxy.forRoutes(RootController, LocalizedController);

          expect(builder.build()[0].forRoutes).toEqual([
            { path: '/', method: RequestMethod.GET },
            { path: '{/:lang}/', method: RequestMethod.GET },
          ]);
        });

        it('should remove the root route covered by a route that matches it without a trailing slash', () => {
          configProxy.forRoutes(
            { path: '/', method: RequestMethod.GET },
            { path: '/{:lang}', method: RequestMethod.GET },
          );

          expect(builder.build()[0].forRoutes).toEqual([
            { path: '/{:lang}', method: RequestMethod.GET },
          ]);
        });

        it('should not remove a route of another version than the parameterized one', () => {
          const routes = [
            { path: '/accounts/:id', method: RequestMethod.GET, version: '1' },
            { path: '/accounts/me', method: RequestMethod.GET, version: '2' },
            {
              path: '/accounts/:uuid',
              method: RequestMethod.GET,
              version: '3',
            },
          ];
          configProxy.forRoutes(...routes);

          expect(builder.build()[0].forRoutes).toEqual(routes);
        });

        it('should not remove a route excluded from the global prefix, unlike the parameterized one', () => {
          const appConfig = new ApplicationConfig();
          appConfig.setGlobalPrefix('api');
          appConfig.setGlobalPrefixOptions({
            exclude: mapToExcludeRoute(['users/me']),
          });
          builder = new MiddlewareBuilder(
            new RoutesMapper(new NestContainer(), appConfig),
            new NoopHttpAdapter({}),
            new RouteInfoPathExtractor(appConfig),
          );
          const routes = [
            { path: '/users/:id', method: RequestMethod.GET },
            { path: '/users/me', method: RequestMethod.GET },
          ];
          builder.apply([]).forRoutes(...routes);

          expect(builder.build()[0].forRoutes).toEqual(routes);
        });

        it('should remove a route of a specific method covered by an all-methods parameterized one', () => {
          // A route passed to forRoutes() as a plain string is mounted for
          // every method, so it serves "cats/me" declared for GET too:
          // keeping both mounts would run the middleware twice for it
          configProxy.forRoutes('cats/:id', {
            path: 'cats/me',
            method: RequestMethod.GET,
          });

          expect(builder.build()).toEqual([
            {
              middleware: [],
              forRoutes: [
                {
                  method: -1,
                  path: '/cats/:id',
                },
              ],
            },
          ]);
        });

        it('should not remove a plain string covered only by a parameterized RequestMethod.ALL route', () => {
          // RequestMethod.ALL matches "cats/me" but not "cats/me/settings",
          // while a plain string is mounted with use() and matches both
          const routes = [
            { path: '/cats/:id', method: RequestMethod.ALL },
            { path: '/cats/me', method: -1 as any },
          ];
          configProxy.forRoutes(...routes);

          expect(builder.build()[0].forRoutes).toEqual(routes);
        });

        it('should remove a plain string covered by a parameterized plain string', () => {
          configProxy.forRoutes('cats/:id', 'cats/me');

          expect(builder.build()[0].forRoutes).toEqual([
            { path: '/cats/:id', method: -1 },
          ]);
        });

        it('should remove a route of a specific method covered by a parameterized RequestMethod.ALL route', () => {
          configProxy.forRoutes(
            { path: 'cats/:id', method: RequestMethod.ALL },
            { path: 'cats/me', method: RequestMethod.GET },
          );

          expect(builder.build()[0].forRoutes).toEqual([
            { path: '/cats/:id', method: RequestMethod.ALL },
          ]);
        });

        it('should not remove an all-methods route covered by a parameterized one of a specific method', () => {
          // The parameterized route only serves GET requests, while the
          // concrete route is mounted for every method: dropping it would
          // leave its other methods (e.g. POST "cats/me") without middleware
          const routes = [
            { path: '/cats/:id', method: RequestMethod.GET },
            { path: '/cats/me', method: -1 as any },
          ];
          configProxy.forRoutes(...routes);

          expect(builder.build()[0].forRoutes).toEqual(routes);
        });

        it('should remove every route overlapping the same parameterized one', () => {
          // The parameterized route's regex is reused for each candidate, so a
          // stateful (global) regex would leave `lastIndex` past the end of the
          // previous match and let every other concrete route through. #17334
          configProxy.forRoutes(
            { path: 'cats/:id', method: RequestMethod.GET },
            { path: 'cats/1', method: RequestMethod.GET },
            { path: 'cats/2', method: RequestMethod.GET },
            { path: 'cats/3', method: RequestMethod.GET },
          );

          expect(builder.build()).toEqual([
            {
              middleware: [],
              forRoutes: [
                {
                  method: RequestMethod.GET,
                  path: '/cats/:id',
                },
              ],
            },
          ]);
        });

        it.each(['*', '{*path}'])(
          'should remove a route covered by a wildcard route "%s" of the same method',
          wildcard => {
            @Controller('media')
            class MediaController {
              @Get('favicon.ico')
              favicon() {}

              @Get(wildcard)
              everything() {}
            }
            configProxy.forRoutes(MediaController);

            expect(builder.build()[0].forRoutes).toEqual([
              { path: `/media/${wildcard}`, method: RequestMethod.GET },
            ]);
          },
        );

        it('should remove a route of a specific method covered by an all-methods wildcard route', () => {
          configProxy.forRoutes(
            { path: 'media/*', method: RequestMethod.ALL },
            { path: 'media/favicon.ico', method: RequestMethod.GET },
          );

          expect(builder.build()[0].forRoutes).toEqual([
            { path: '/media/*', method: RequestMethod.ALL },
          ]);
        });

        it('should not remove a route covered by a wildcard route of another method', () => {
          // The wildcard route only serves POST requests, so it does not run
          // the middleware for "media/favicon.ico"
          const routes = [
            { path: '/media/*', method: RequestMethod.POST },
            { path: '/media/favicon.ico', method: RequestMethod.GET },
          ];
          configProxy.forRoutes(...routes);

          expect(builder.build()[0].forRoutes).toEqual(routes);
        });

        it.each(['*', '{*path}'])(
          'should not remove the root route of a controller next to a wildcard "%s" of its own',
          wildcard => {
            // The root route is mounted on "/media/" and served at "/media",
            // which the wildcard route only matches with the trailing slash
            @Controller('media')
            class MediaController {
              @Get()
              findAll() {}

              @Get(wildcard)
              everything() {}
            }
            configProxy.forRoutes(MediaController);

            expect(builder.build()[0].forRoutes).toEqual([
              { path: '/media/', method: RequestMethod.GET },
              { path: `/media/${wildcard}`, method: RequestMethod.GET },
            ]);
          },
        );
      });
    });
  });

  describe('exclude', () => {
    it('should map string to RouteInfo', () => {
      const path = '/test';
      const proxy: any = builder.apply().exclude(path);

      expect(proxy.getExcludedRoutes()).toEqual([
        {
          path,
          method: -1,
        },
      ]);
    });

    it('should also exclude the routes excluded from the global prefix that a route covers', () => {
      const appConfig = new ApplicationConfig();
      appConfig.setGlobalPrefix('api');
      appConfig.setGlobalPrefixOptions({
        exclude: mapToExcludeRoute(['health', 'health/ready']),
      });
      builder = new MiddlewareBuilder(
        new RoutesMapper(new NestContainer(), appConfig),
        new NoopHttpAdapter({}),
        new RouteInfoPathExtractor(appConfig),
      );
      const proxy: any = builder.apply().exclude('health/{*path}', 'health');

      expect(proxy.getExcludedRoutes()).toEqual([
        { path: '/api/health/{*path}', method: -1 },
        { path: '/health/ready', method: -1 },
        { path: '/health', method: -1 },
      ]);
    });

    it('should add the global prefix to a route that only starts with a wildcard', () => {
      const appConfig = new ApplicationConfig();
      appConfig.setGlobalPrefix('api');
      builder = new MiddlewareBuilder(
        new RoutesMapper(new NestContainer(), appConfig),
        new NoopHttpAdapter({}),
        new RouteInfoPathExtractor(appConfig),
      );
      const proxy: any = builder.apply().exclude('*tenant/status', '{*path}');

      // Left without the prefix, "*tenant" would swallow it and the exclusion
      // would match "/api/status" as well
      expect(proxy.getExcludedRoutes()).toEqual([
        { path: '/api/*tenant/status', method: -1 },
        { path: '/{*path}', method: -1 },
      ]);
    });

    it('should also exclude the route of the default version for a route without a version', () => {
      const appConfig = new ApplicationConfig();
      appConfig.enableVersioning({
        type: VersioningType.URI,
        defaultVersion: '1',
      });
      builder = new MiddlewareBuilder(
        new RoutesMapper(new NestContainer(), appConfig),
        new NoopHttpAdapter({}),
        new RouteInfoPathExtractor(appConfig),
      );
      const proxy: any = builder.apply().exclude(
        'cats',
        { path: 'dogs', method: RequestMethod.GET },
        {
          path: 'birds',
          method: RequestMethod.GET,
          version: VERSION_NEUTRAL,
        },
      );

      expect(proxy.getExcludedRoutes()).toEqual([
        { path: '/cats', method: -1 },
        { path: '/v1/cats', method: -1 },
        { path: '/dogs', method: RequestMethod.GET },
        { path: '/v1/dogs', method: RequestMethod.GET },
        { path: '/birds', method: RequestMethod.GET, version: VERSION_NEUTRAL },
      ]);
    });

    it('should not exclude the parent route of a wildcard, excluded from the global prefix with a trailing slash', () => {
      const appConfig = new ApplicationConfig();
      appConfig.setGlobalPrefix('api');
      appConfig.setGlobalPrefixOptions({
        exclude: mapToExcludeRoute(['webhooks/']),
      });
      builder = new MiddlewareBuilder(
        new RoutesMapper(new NestContainer(), appConfig),
        new NoopHttpAdapter({}),
        new RouteInfoPathExtractor(appConfig),
      );
      const proxy: any = builder.apply().exclude('webhooks/{*path}');

      expect(proxy.getExcludedRoutes()).toEqual([
        { path: '/api/webhooks/{*path}', method: -1 },
      ]);
    });

    it('should match the routes excluded from the global prefix with the case sensitivity of the router', () => {
      const appConfig = new ApplicationConfig();
      appConfig.setGlobalPrefix('api');
      appConfig.setGlobalPrefixOptions({
        exclude: mapToExcludeRoute(['health/ready']),
      });
      const createBuilder = (caseSensitive: boolean) => {
        const httpAdapter = new NoopHttpAdapter({});
        httpAdapter.getRouteMatchingOptions = () => ({
          caseSensitive,
          ignoreTrailingSlash: false,
        });
        return new MiddlewareBuilder(
          new RoutesMapper(new NestContainer(), appConfig),
          httpAdapter,
          new RouteInfoPathExtractor(appConfig),
        );
      };

      const sensitive: any = createBuilder(true)
        .apply()
        .exclude('HEALTH/:check');
      expect(sensitive.getExcludedRoutes()).toEqual([
        { path: '/api/HEALTH/:check', method: -1 },
      ]);

      const insensitive: any = createBuilder(false)
        .apply()
        .exclude('HEALTH/:check');
      expect(insensitive.getExcludedRoutes()).toEqual([
        { path: '/api/HEALTH/:check', method: -1 },
        { path: '/health/ready', method: -1 },
      ]);
    });
  });
});

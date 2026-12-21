import { type DynamicModule, Inject, Module, type Type } from '@nestjs/common';
import { Module as ModuleClass } from '../injector/module.js';
import { ModulesContainer } from '../injector/modules-container.js';
import { Routes, RouteTree } from './interfaces/index.js';
import { flattenRoutePaths } from './utils/index.js';
import { MODULE_PATH, normalizePath } from '@nestjs/common/internal';

export const ROUTES = Symbol('ROUTES');

export const targetModulesByContainer = new WeakMap<
  ModulesContainer,
  WeakSet<ModuleClass>
>();

/**
 * @publicApi
 */
@Module({})
export class RouterModule {
  constructor(
    private readonly modulesContainer: ModulesContainer,
    @Inject(ROUTES) private readonly routes: Routes,
  ) {
    this.routes = this.deepCloneRoutes(routes) as Routes;
    this.initialize();
  }

  static register(routes: Routes): DynamicModule {
    return {
      module: RouterModule,
      providers: [
        {
          provide: ROUTES,
          useValue: routes,
        },
      ],
    };
  }

  private deepCloneRoutes(
    routes: (RouteTree | Type<any>)[],
  ): (RouteTree | Type<any>)[] {
    return routes.map((routeOrType: Type<any> | RouteTree) => {
      if (typeof routeOrType === 'function') {
        return routeOrType;
      }
      if (routeOrType.children) {
        return {
          ...routeOrType,
          children: this.deepCloneRoutes(routeOrType.children),
        };
      }
      return { ...routeOrType };
    });
  }

  private initialize() {
    const flattenedRoutes = flattenRoutePaths(this.routes);
    const targets = new Set<Type<unknown>>();
    flattenedRoutes.forEach(route => {
      const modulePath = normalizePath(route.path);
      this.registerModulePathMetadata(route.module, modulePath);
      targets.add(route.module);
    });
    if (targets.size) {
      this.updateTargetModulesCache(targets);
    }
  }

  private registerModulePathMetadata(
    moduleCtor: Type<unknown>,
    modulePath: string,
  ) {
    Reflect.defineMetadata(
      MODULE_PATH + this.modulesContainer.applicationId,
      modulePath,
      moduleCtor,
    );
  }

  private updateTargetModulesCache(targets: Set<Type<unknown>>) {
    let moduleClassSet: WeakSet<ModuleClass>;
    if (targetModulesByContainer.has(this.modulesContainer)) {
      moduleClassSet = targetModulesByContainer.get(this.modulesContainer)!;
    } else {
      moduleClassSet = new WeakSet<ModuleClass>();
      targetModulesByContainer.set(this.modulesContainer, moduleClassSet);
    }
    if (targets.size === 1) {
      const [target] = targets;
      for (const moduleRef of this.modulesContainer.values()) {
        if (moduleRef?.metatype === target) {
          moduleClassSet.add(moduleRef);
          break;
        }
      }
      return;
    }
    // Several dynamic modules can share a metatype. Keep only the first
    // match for each route target, in container order.
    for (const moduleRef of this.modulesContainer.values()) {
      if (moduleRef && targets.delete(moduleRef.metatype)) {
        moduleClassSet.add(moduleRef);
        if (!targets.size) {
          break;
        }
      }
    }
  }
}

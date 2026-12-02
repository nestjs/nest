export type InjectionToken = Function | string | symbol;

export interface ValueProvider {
  provide: InjectionToken;
  useValue: unknown;
}

export interface ClassProvider {
  provide: InjectionToken;
  useClass: Function;
}

export type Provider = Function | ValueProvider | ClassProvider;

export interface ModuleMetadata {
  imports?: Array<Function | DynamicModule | Promise<DynamicModule>>;
  controllers?: Function[];
  providers?: Provider[];
  exports?: Function[];
}

export interface DynamicModule extends ModuleMetadata {
  module: Function;
  global?: boolean;
}

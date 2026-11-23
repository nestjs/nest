export type InjectionToken = Function | string | symbol;

export interface ValueProvider {
  provide: InjectionToken;
  useValue: unknown;
}

export type Provider = Function | ValueProvider;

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

import type { DynamicModule, ForwardReference, Type } from '@nestjs/common';
import {
  InjectorDependency,
  InjectorDependencyContext,
} from '../injector/injector.js';
import { Module } from '../injector/module.js';
import { isNil, isSymbol } from '@nestjs/common/internal';

/**
 * Returns the name of an instance or `undefined`
 * @param instance The instance which should get the name from
 */
const getInstanceName = (instance: unknown): string => {
  if ((instance as ForwardReference)?.forwardRef) {
    return (instance as ForwardReference).forwardRef()?.name;
  }

  if ((instance as DynamicModule)?.module) {
    return (instance as DynamicModule).module?.name;
  }

  return (instance as Type)?.name;
};

/**
 * Returns the name of the dependency.
 * Tries to get the class name, otherwise the string value
 * (= injection token). As fallback to any falsy value for `dependency`, it
 * returns `fallbackValue`
 * @param dependency The name of the dependency to be displayed
 * @param fallbackValue The fallback value if the dependency is falsy
 * @param disambiguated Whether dependency's name is disambiguated with double quotes
 */
const getDependencyName = (
  dependency: InjectorDependency | undefined,
  fallbackValue: string,
  disambiguated = true,
): string =>
  // use class name
  getInstanceName(dependency) ||
  // use injection token (symbol)
  (isSymbol(dependency) && dependency.toString()) ||
  // use string directly
  (dependency
    ? disambiguated
      ? `"${dependency as string}"`
      : (dependency as string)
    : undefined) ||
  // otherwise
  fallbackValue;

/**
 * Returns the name of the module
 * Tries to get the class name. As fallback it returns 'current'.
 * @param module The module which should get displayed
 */
const getModuleName = (module: Module | undefined) =>
  (module && getInstanceName(module.metatype)) || 'current';

const stringifyScope = (scope: any[]): string =>
  (scope || []).map(getInstanceName).join(' -> ');

export const UNKNOWN_DEPENDENCIES_MESSAGE = (
  type: string | symbol,
  unknownDependencyContext: InjectorDependencyContext,
  moduleRef: Module | undefined,
) => {
  const { index, name, dependencies, key } = unknownDependencyContext;
  const moduleName = getModuleName(moduleRef);
  const dependencyName = getDependencyName(name, 'dependency');

  const isImportTypeIssue =
    !isNil(index) &&
    dependencies &&
    (dependencies[index] === undefined ||
      dependencies[index] === Object ||
      (typeof dependencies[index] === 'function' &&
        (dependencies[index] as any).name === 'Object'));

  let potentialSolutions: string;

  if (isImportTypeIssue) {
    potentialSolutions = `\n
Potential solutions:
- The dependency at index [${index}] appears to be undefined at runtime
- This commonly occurs when using 'import type' instead of 'import' for injectable classes
- Check your imports and change:
  ❌ import type { SomeService } from './some.service';
  ✅ import { SomeService } from './some.service';
- Ensure the imported class is decorated with @Injectable() or is a valid provider
- If using dynamic imports, ensure the class is available at runtime, not just for type checking

For more common dependency resolution issues, see: https://docs.nestjs.com/faq/common-errors`;
  } else {
    potentialSolutions =
      // If module's name is well defined
      moduleName !== 'current'
        ? `\n
Potential solutions:
- Is ${moduleName} a valid NestJS module?
- If ${dependencyName} is a provider, is it part of the current ${moduleName}?
- If ${dependencyName} is exported from a separate @Module, is that module imported within ${moduleName}?
  @Module({
    imports: [ /* the Module containing ${dependencyName} */ ]
  })

For more common dependency resolution issues, see: https://docs.nestjs.com/faq/common-errors`
        : `\n
Potential solutions:
- If ${dependencyName} is a provider, is it part of the current Module?
- If ${dependencyName} is exported from a separate @Module, is that module imported within Module?
  @Module({
    imports: [ /* the Module containing ${dependencyName} */ ]
  })

For more common dependency resolution issues, see: https://docs.nestjs.com/faq/common-errors`;
  }

  let message = `Nest can't resolve dependencies of the ${type.toString()}`;

  if (isNil(index)) {
    message += `. Please make sure that the "${key!.toString()}" property is available in the current context.${potentialSolutions}`;
    return message;
  }
  const dependenciesName = (dependencies || []).map(dependencyName =>
    getDependencyName(dependencyName, '+', false),
  );
  dependenciesName[index] = '?';

  const tokenFragment =
    !isImportTypeIssue && name !== undefined ? ` ${dependencyName}` : '';
  const contextLabel = isImportTypeIssue ? 'current' : moduleName;

  message += ` (`;
  message += dependenciesName.join(', ');
  message += `). Please make sure that the argument${tokenFragment} at index [${index}]`;
  message += ` is available in the ${contextLabel} module.`;
  message += potentialSolutions;

  return message;
};

export const MISSING_DECORATOR_METADATA_MESSAGE = (
  type: string | symbol,
  index: number,
) => `The ${type.toString()} has no decorator metadata, so nothing says what to inject as the argument at index [${index}], and it will be undefined.

Potential solutions:
- Name the dependency with @Inject(), which needs no metadata:
  constructor(@Inject(SomeService) private readonly someService: SomeService) {}
- Or run the application with a compiler that emits the metadata, such as the Nest CLI, tsc or SWC, with "emitDecoratorMetadata" enabled in tsconfig.json. tsx and esbuild don't emit it.

For more common dependency resolution issues, see: https://docs.nestjs.com/faq/common-errors`;

export const DURABLE_REQUEST_WITHOUT_PAYLOAD_MESSAGE = (
  token: string,
) => `${token} is durable and injects "REQUEST", directly or through a transient provider, but attach() supplied no payload for this request, so it is built with whatever the entry point that first registered "REQUEST" for that request left there: that request itself when that entry point (a middleware, a controller, a message handler, ...) is not durable, and undefined when it is, until one that is not durable runs.

A durable instance is shared by every request mapped to its context. When it holds a request, that request outlives its own caller: every later caller of that context is served an instance reading the first caller's data.

Potential solutions:
- Return a payload from attach(), which is what a durable instance reads as "REQUEST":
  return { resolve: info => info.isTreeDurable ? tenantSubTreeId : contextId, payload: { tenantId } };
- Or do not inject "REQUEST" into a durable provider, and pass what the request decides as an argument instead.

Read more: https://docs.nestjs.com/fundamentals/injection-scopes#durable-providers`;

export const MISSING_HANDLER_METADATA_MESSAGE = (
  type: string,
  methodName: string,
) => `The ${type}.${methodName}() handler has no decorator metadata, so nothing tells ValidationPipe the types of its parameters, and it passes them on without validating them.

Potential solutions:
- Name the type for the pipe of the parameter, which needs no metadata:
  @Body(new ValidationPipe({ expectedType: SomeDto })) body: SomeDto
- Or run the application with a compiler that emits the metadata, such as the Nest CLI, tsc or SWC, with "emitDecoratorMetadata" enabled in tsconfig.json. tsx and esbuild don't emit it.`;

export const INVALID_ENHANCER_MESSAGE = (
  kind: string,
  method: string,
  description: string,
) =>
  `The ${kind} (${description}) doesn't provide the "${method}" method, so it can't run and the handlers it is bound to would run without it.

Potential solutions:
- Bind the class that implements the ${kind}. Nest instantiates the class given to the decorator itself, and doesn't look up a provider registered under it (e.g., an abstract class used as a token).
- Call a factory that returns a ${kind} class before binding the class it returns.
- Give app.useGlobal*() and the useValue or useFactory of an APP_* provider an instance, not a class, a promise or an array.`;

export const INVALID_FILTER_MESSAGE = (description: string) =>
  `The exception filter (${description}) doesn't provide the "catch" method, so it is skipped, and the exceptions it was meant to handle get the default response.

Potential solution:
- Give app.useGlobalFilters() and the useValue or useFactory of an APP_FILTER provider an instance, not a class, a promise or an array.`;

export const INVALID_MIDDLEWARE_MESSAGE = (
  text: TemplateStringsArray,
  name: string,
) => `The middleware doesn't provide the 'use' method (${name})`;

export const UNDEFINED_FORWARDREF_MESSAGE = (
  scope: Type<any>[],
) => `Nest cannot create the module instance. Often, this is because of a circular dependency between modules. Use forwardRef() to avoid it.

(Read more: https://docs.nestjs.com/fundamentals/circular-dependency)
Scope [${stringifyScope(scope)}]
`;

export const INVALID_MODULE_MESSAGE = (
  parentModule: any,
  index: number,
  scope: any[],
  receivedValue: unknown,
) => {
  const parentModuleName = getInstanceName(parentModule) || 'module';

  let formattedValue: string;
  let receivedType: string;
  if (receivedValue === null) {
    formattedValue = 'null';
    receivedType = 'null';
  } else if (typeof receivedValue === 'string') {
    formattedValue = `"${receivedValue}"`;
    receivedType = 'string';
  } else {
    formattedValue = String(receivedValue);
    receivedType = typeof receivedValue;
  }

  return `Nest cannot create the ${parentModuleName} instance.
Received an unexpected value at index [${index}] of the ${parentModuleName} "imports" array.
The received value \`${formattedValue}\` is of type "${receivedType}".

Scope [${stringifyScope(scope)}]`;
};

export const USING_INVALID_CLASS_AS_A_MODULE_MESSAGE = (
  metatypeUsedAsAModule: Type | ForwardReference,
  scope: any[],
  classKind: 'provider' | 'controller' | 'filter',
) => {
  const metatypeNameQuote = `"${getInstanceName(metatypeUsedAsAModule)}"`;

  let hint: string;
  switch (classKind) {
    case 'controller':
      hint = `${metatypeNameQuote} is decorated with @Controller() and cannot appear in the "imports" array of a module. Please move ${metatypeNameQuote} to the "controllers" array of the importing module instead.`;
      break;
    case 'provider':
      hint = `${metatypeNameQuote} is decorated with @Injectable() and cannot appear in the "imports" array of a module. Please move ${metatypeNameQuote} to the "providers" array of the importing module instead.`;
      break;
    case 'filter':
      hint = `${metatypeNameQuote} is decorated with @Catch() and cannot appear in the "imports" array of a module. Please move ${metatypeNameQuote} to the "providers" array (using the APP_FILTER token to apply it globally) or apply it via @UseFilters() instead.`;
      break;
  }

  return `${hint}

Scope [${stringifyScope(scope)}]
`;
};

export const UNDEFINED_MODULE_MESSAGE = (
  parentModule: any,
  index: number,
  scope: any[],
) => {
  const parentModuleName = getInstanceName(parentModule) || 'module';

  return `Nest cannot create the ${parentModuleName} instance.
The module at index [${index}] of the ${parentModuleName} "imports" array is undefined.

Potential causes:
- A circular dependency between modules. Use forwardRef() to avoid it. Read more: https://docs.nestjs.com/fundamentals/circular-dependency
- The module at index [${index}] is of type "undefined". Check your import statements and the type of the module.

Scope [${stringifyScope(scope)}]`;
};

export const UNDEFINED_MODULE_ENTRY_MESSAGE = (
  parentModule: any,
  metadataKey: 'providers' | 'controllers' | 'exports',
  index: number,
) => {
  const parentModuleName = getInstanceName(parentModule) || 'module';
  const entry = metadataKey.slice(0, -1);

  return `Nest cannot create the ${parentModuleName} instance.
The ${entry} at index [${index}] of the ${parentModuleName} "${metadataKey}" array is undefined.

Potential causes:
- A circular import between files, often through a barrel file (index.ts). Read more: https://docs.nestjs.com/fundamentals/circular-dependency
- The ${entry} at index [${index}] is of type "undefined". Check your import statements and the type of the ${entry}.`;
};

export const INVALID_PROVIDER_MESSAGE = (
  token: InjectorDependency,
  moduleName: string,
) => `Nest cannot create the ${moduleName} instance.
The provider ${getDependencyName(token, 'provider')} in the ${moduleName} "providers" array does not define a valid "useClass", "useValue", "useFactory" or "useExisting" property.

Potential causes:
- The value of "useClass", "useFactory" or "useExisting" is undefined at runtime, often because of a circular import between files. Check your import statements.
- None of these properties is set, or the one that is set is null.`;

export const UNKNOWN_EXPORT_MESSAGE = (
  token: string | symbol = 'item',
  module: string,
) => {
  token = isSymbol(token) ? token.toString() : token;

  return `Nest cannot export a provider/module that is not a part of the currently processed module (${module}). Please verify whether the exported ${token} is available in this particular context.

Possible Solutions:
- Is ${token} part of the relevant providers/imports within ${module}?

For more common dependency resolution issues, see: https://docs.nestjs.com/faq/common-errors
`;
};

export const INVALID_CLASS_MESSAGE = (text: TemplateStringsArray, value: any) =>
  `ModuleRef cannot instantiate class (${value} is not constructable).`;

export const INVALID_CLASS_SCOPE_MESSAGE = (
  text: TemplateStringsArray,
  name: string | undefined,
) =>
  `${
    name || 'This class'
  } is marked as a scoped provider. Request and transient-scoped providers can't be used in combination with "get()" method. Please, use "resolve()" instead.`;

export const REQUEST_SCOPED_CREATE_MESSAGE = (name: string) =>
  `${name} depends on a request-scoped provider, so it can't be created without a context id. Please, use "create(type, contextId)" instead.`;

export const REQUEST_SCOPED_GLOBAL_ENHANCER_MESSAGE = (
  enhancerToken: string,
  provider: string,
  kind: 'useClass' | 'useExisting' | 'useFactory',
) =>
  `The ${enhancerToken} provider (${provider}) depends on a request-scoped provider, ${
    {
      useClass: `so it would run with its dependencies undefined. Mark the class with @Injectable({ scope: Scope.REQUEST }), or set "scope: Scope.REQUEST" on the provider.`,
      useExisting: `so it would never run. Point "useExisting" at a class marked with @Injectable({ scope: Scope.REQUEST }), or use a factory provider with "scope: Scope.REQUEST".`,
      useFactory: `so it would never run. Set "scope: Scope.REQUEST" on the factory provider.`,
    }[kind]
  }`;

export const UNINSTANTIATED_GLOBAL_ENHANCER_MESSAGE = (
  enhancerToken: string,
  provider: string,
) =>
  `The ${enhancerToken} provider (${provider}) was not instantiated, as one of its dependencies was not, so it can't be applied.`;

export const UNKNOWN_REQUEST_MAPPING = (metatype: Type) => {
  const className = metatype.name;
  return className
    ? `An invalid controller has been detected. "${className}" does not have the @Controller() decorator but it is being listed in the "controllers" array of some module.`
    : `An invalid controller has been detected. Perhaps, one of your controllers is missing the @Controller() decorator.`;
};

export const ROUTE_CONFLICT_MESSAGE = (messages: string[]) =>
  [
    'Conflicting HTTP routes detected:',
    ...messages.map(message => `  - ${message}`),
    `Adjust route declarations or relax the 'routeConflictPolicy' option passed to NestFactory.create() to allow the application to start.`,
  ].join('\n');

export const DUPLICATE_ROUTE_MESSAGE = (
  method: string,
  path: string,
  firstHandlerLabel: string,
  secondHandlerLabel: string,
) =>
  `Duplicate route: ${method} ${path} is registered by both ${firstHandlerLabel} and ${secondHandlerLabel}.`;

export const SHADOWED_ROUTE_MESSAGE = (
  shadowedMethod: string,
  shadowedPath: string,
  shadowedHandlerLabel: string,
  winnerMethod: string,
  winnerPath: string,
  winnerHandlerLabel: string,
) =>
  `Route ${shadowedMethod} ${shadowedPath} (${shadowedHandlerLabel}) is shadowed by ${winnerMethod} ${winnerPath} (${winnerHandlerLabel}). The first-registered route will match all matching requests on order-sensitive adapters.`;

export const INVALID_MIDDLEWARE_CONFIGURATION = `An invalid middleware configuration has been passed inside the module 'configure()' method.`;
export const UNHANDLED_RUNTIME_EXCEPTION = `Unhandled Runtime Exception.`;
export const INVALID_EXCEPTION_FILTER = `Invalid exception filters (@UseFilters()).`;
export const MICROSERVICES_PACKAGE_NOT_FOUND_EXCEPTION = `Unable to load @nestjs/microservices package. (Please make sure that it's already installed.)`;

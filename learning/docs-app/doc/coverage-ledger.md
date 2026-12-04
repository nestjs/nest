# Nest 学习覆盖台账

本台账用于汇总各官方小节尚未实现或尚未验证的重要行为，便于后续章节学习时检查是否已经覆盖，并在主要学习路径结束后确认仍需补做的内容。

- 对应标题文档仍是学习进度和测试细节的准确信息源；本台账集中列出尚未完成事项及其关联标题，不重复完整用例和测试过程。
- 官方文档明确要求但尚未实现/验证的行为，以及源码对照或学习过程发现的重要差异，均应登记在本台账；已完成的项目不留在未完成清单中。
- 主线仍严格按用户提供的官方文档逐节推进。本台账中的事项不会自动加入当前标题或触发代码、测试修改。
- 阶段检查以官方文档陈述、官方源码执行路径、学习版源码和测试为证据；不声称穷尽所有 Nest 边界。

## 状态说明

- **待覆盖**：已确认重要，但尚无对应学习版用例或实现。
- **待评估**：学习过程中发现的潜在缺口，官方文档相关性或是否纳入学习版尚未确认；先保留记录，后续对照文档和官方源码再决定是否补用例与实现。
- **待验证**：有相关代码或用例，但尚未验证目标行为。
- **后续主题处理**：已关联到更合适的官方标题，暂不在当前标题展开。
- **已覆盖**：后续测试通过，并记录了实现与官方行为的对应证据。
- **暂缓 / 不做**：由用户决定暂缓或不覆盖。

完成某项后，先在关联标题文档记录实现和验证证据，再从本台账的未完成清单中移除；若用户决定暂缓或不做，则保留记录并注明决定。

## 当前未完成事项

| ID | 来源与关联主题 | 行为或差异 | 当前证据 | 状态与后续 |
|---|---|---|---|---|
| P-002 | 学习过程中发现；关联 [Providers - Dependency injection](./1_Overview/2_Providers/3.Dependency%20injection.md) | Provider 创建循环无进展时可能一直重复。针对缺失的字符串/Symbol token，学习版已添加抛错分支；如果无进展来自缺失的类依赖（例如依赖类未注册或不可见），或 Provider 构造依赖形成环，仍不会从该分支退出，可能继续死循环。 | 详见 [Dependency injection：当前未覆盖的 Provider 解析边界](./1_Overview/2_Providers/3.Dependency%20injection.md)。[dynamic-module-visibility.e2e-spec.ts](../test/1_Overview/3_Modules/7_Dynamic%20modules/dynamic-module-visibility.e2e-spec.ts) 的缺失 `FEATURE_FLAGS` 用例通过，验证字符串/Symbol token 分支会抛出预期错误；缺失类依赖和 Provider 构造依赖环尚无对应测试。 | **部分处理**：缺失字符串/Symbol token 的失败行为已验证；缺失类依赖是否纳入学习范围待对照官方文档和源码评估。Provider 环关联 C-001，留待循环依赖主题按具体用例处理。 |
| C-001 | 官方独立主题；[Fundamentals - Circular dependency](https://docs.nestjs.com/fundamentals/circular-dependency)；关联 [Providers - Dependency injection](./1_Overview/2_Providers/3.Dependency%20injection.md) | 循环依赖有三类来源：① Provider 之间互相依赖；② Module 之间互相导入；③ 文件/barrel import 循环。Provider 环可用双方都包 `forwardRef()` 的构造注入，或用 `ModuleRef` 延迟取依赖；Module 环在双方 `imports` 上使用 `forwardRef()`。官方还说明实例化顺序不确定、request-scoped 环可能得到 undefined，custom/factory Provider 环不支持。 | 目前没有独立循环依赖小节文档或对应学习版用例。学习版 [nest-factory.ts](../@nest/core/nest-factory.ts) 没有 `forwardRef()` 或 `ModuleRef` 解析；Provider 创建支持同一模块非循环构造依赖的顺序解析，但不能因此解析循环依赖。官方源码对应入口包括 [Scanner.insertImport](../../../packages/core/scanner.ts)、[Injector.resolveParamToken](../../../packages/core/injector/injector.ts)、[Injector.loadInstance](../../../packages/core/injector/injector.ts) 的 settlement/cycle 检查，以及 [CircularDependencyException](../../../packages/core/errors/exceptions/circular-dependency.exception.ts)。 | **后续主题处理**：尚未进入该官方独立主题，暂留总台账；开始学习时建立对应小节文档，再逐项确定模块环、Provider 构造注入环（双方 forwardRef）、ModuleRef 延迟解析、文件/barrel 环和 scope/factory 限制是否需要用例。 |
| M-001 | 官方文档明确行为；[Middleware - Dependency injection](./1_Overview/4_Middleware/2.Dependency%20injection.md)、[Applying middleware](./1_Overview/4_Middleware/3.Applying%20middleware.md) | 类 Middleware 应能通过构造函数注入同一模块中可用的 Provider，并在请求处理时使用依赖。 | 学习版目前无参实例化类 Middleware，尚未接入 Provider 解析；标题文档中的 Service 注入用例尚无测试。 | **待覆盖**：接入 Middleware 的模块 Provider 解析后，在 Dependency injection 标题实现并验证。 |
| M-002 | 官方文档明确行为；[Middleware - Applying middleware](./1_Overview/4_Middleware/3.Applying%20middleware.md) | 应用创建时支持 `bodyParser: false`，并允许通过 `MiddlewareConsumer` 配置 JSON / URL-encoded parser。 | 学习版尚未实现 body parser 开关及 Consumer parser 配置。 | **待覆盖**：在 Applying middleware 标题补测和实现。 |
| M-003 | 官方文档行为与学习版实现范围差异；[Middleware - Middleware consumer](./1_Overview/4_Middleware/5.Middleware%20consumer.md) | `forRoutes(Controller)` 应只匹配该 Controller 定义的路由；学习版目前按 Controller 路径前缀挂载，可能覆盖更宽的路径集合。 | Controller 类和多个 Controller 的前缀匹配用例已通过；具体路由/方法精确映射尚未实现或验证。 | **待覆盖**：完善 Controller 路由元数据映射，并在 Middleware consumer 标题验证边界。 |
| M-004 | 官方文档明确行为；[Middleware - Excluding routes](./1_Overview/4_Middleware/6.Excluding%20routes.md) | 排除路径支持官方路由器所用的完整通配符/路径模式语义。 | 学习版只实现命名通配符的简化匹配；现有通配符用例通过，但不代表完整 `path-to-regexp` 兼容。 | **待覆盖**：对照 Express 路由器语义，在 Excluding routes 标题补齐必要模式支持和验证。 |
| M-005 | 官方文档明确行为；[Middleware - Excluding routes](./1_Overview/4_Middleware/6.Excluding%20routes.md) | 全局前缀下排除路径按官方规则匹配；声明排除路径不包含全局前缀，并正确处理全局前缀排除的路由。 | 学习版尚无全局前缀能力，因而未实现或验证该行为。 | **后续主题处理**：待应用全局前缀能力实现后回到 Excluding routes 标题验证。 |
| M-006 | 官方文档明确行为；[Middleware - Excluding routes](./1_Overview/4_Middleware/6.Excluding%20routes.md) | 排除路由匹配应尊重 Express 路由器的大小写敏感设置。 | 大小写不敏感配置用例已通过；实现读取 `case sensitive routing` 设置，但开启大小写敏感时的分支尚未单独验证。 | **待验证**：在 Excluding routes 标题补充大小写敏感配置用例。 |
| M-007 | 官方文档明确行为；[Middleware - Global middleware](./1_Overview/4_Middleware/9.Global%20middleware.md) | 需要类 Middleware 全局生效时，可通过模块配置 `forRoutes('*')` 绑定。 | 全局函数 Middleware 的 `app.use()` 用例已通过；类 Middleware 的 Provider/DI 解析尚未实现，因此该形式未验证。 | **后续主题处理**：依赖 M-001 的类 Middleware Provider 解析，完成后在 Global middleware 标题验证。 |
| M-008 | 官方文档明确行为；[Middleware - Error handling](./1_Overview/4_Middleware/10.Error%20handling.md)、[Exception filters - Binding filters](./1_Overview/5_Exception%20filters/10.Binding%20filters.md) | Middleware 异常由全局异常过滤器处理；Controller/方法级过滤器不处理，Middleware 类上的 `@UseFilters()` 不生效。 | 同步异常、Promise rejection 和 `next(error)` 的 401 用例已通过；Middleware 错误现由注册回调转交全局过滤器，方法级/Controller 级不参与。 | **已验证**：[middleware-filter-scope.e2e-spec.ts](../test/1_Overview/5_Exception%20filters/10.Binding%20filters/middleware-filter-scope.e2e-spec.ts) 通过；带路径挂载会改写 `req.url`，执行过滤器期间以 `req.originalUrl` 还原。 |
| M-009 | 学习过程中发现的适配器范围限制；[Middleware - Route wildcards](./1_Overview/4_Middleware/4.Route%20wildcards.md) | 对照 Express、Fastify 和 Node adapter 的路由匹配差异。 | 学习版目前只有 Express adapter；其他 adapter 的行为没有对应实现或验证。 | **待评估**：确认是否纳入学习版范围；若纳入，建立相应 adapter 学习单元后再补测。 |
| E-001 | 官方文档明确行为；[Exception filters](./1_Overview/5_Exception%20filters/1.Exception%20filters.md) | 内置异常过滤器部分兼容 `http-errors`：识别其 `statusCode` 与 `message`；对 `expose: false` 的错误按官方规则返回状态短语而非错误消息；官方源码还识别 FastifyError 与带有效 `statusCode` 的普通对象（源码对照）。 | Controller 抛出普通 `Error` 的默认 500 响应已通过 [exception-unknown-error.e2e-spec.ts](../test/1_Overview/5_Exception%20filters/1.Exception%20filters/exception-unknown-error.e2e-spec.ts) 验证；学习版 [base-exception-filter.ts](../@nest/core/exceptions/base-exception-filter.ts) 的未知异常分支只返回固定 500，未实现 `http-errors`、FastifyError 或普通 `statusCode` 对象识别。 | **待覆盖**：作为正文 Hint 的扩展行为暂不纳入当前基础用例；待基础异常处理流程完成后决定是否补测兼容和 `expose` 规则。 |
| E-003 | 官方文档明确行为；[Exceptions logging](./1_Overview/5_Exception%20filters/3.Exceptions%20logging.md) | 内置异常过滤器默认不记录 `IntrinsicException` 实例（含 `HttpException`）；对不属于正常流程的异常写错误日志；需要记录内置异常时应使用自定义过滤器。 | 学习版已新增 `IntrinsicException` 并让 `HttpException` 继承它，[BaseExceptionFilter](../@nest/core/exceptions/base-exception-filter.ts) 仅在错误不是 `IntrinsicException` 时写日志；无匹配过滤器与继承基类的自定义过滤器共用该默认分支。[exceptions-logging-intrinsic.e2e-spec.ts](../test/1_Overview/5_Exception%20filters/3.Exceptions%20logging/exceptions-logging-intrinsic.e2e-spec.ts) 验证裸 `IntrinsicException` 返回 500 且不写日志；[exceptions-logging-error.e2e-spec.ts](../test/1_Overview/5_Exception%20filters/3.Exceptions%20logging/exceptions-logging-error.e2e-spec.ts) 验证普通 `Error` 返回 500 且写日志 1 次。`HttpException` 不写日志尚无直接日志断言；自定义过滤器记录内置异常仍无对应用例。 | **部分处理**：默认日志策略的两个方向已验证；直接断言 `HttpException` 日志与自定义过滤器记录内置异常仍待补。 |
| E-004 | 官方文档明确行为；[Custom exceptions](./1_Overview/5_Exception%20filters/5.Custom%20exceptions.md) | 自定义异常继承 `HttpException` 后应由内置异常处理识别，并保留其状态码与响应体；在异常过滤器层还需验证识别与日志策略。 | 路由层已验证：[forbidden-exception.e2e-spec.ts](../test/1_Overview/5_Exception%20filters/5.Custom%20exceptions/forbidden-exception.e2e-spec.ts) 通过（403 + 标准响应体）。学习版已有 `BaseExceptionFilter` 与过滤器执行路径；章节收尾回归确认自定义子类走默认路径时按 `HttpException` 识别，但过滤器层的日志策略仍未直接断言。 | **待验证**：补自定义子类经过滤器/默认路径的日志断言后关闭。 |
| E-005 | 官方文档明确行为；[Built-in HTTP exceptions](./1_Overview/5_Exception%20filters/6.Built-in%20HTTP%20exceptions.md) | 官方提供一组内置 HTTP 异常（均继承 `HttpException`，支持 `cause` 与 `description`）；学习版按需逐个实现。 | 已有 `UnauthorizedException`、`BadRequestException`，[bad-request-exception.e2e-spec.ts](../test/1_Overview/5_Exception%20filters/6.Built-in%20HTTP%20exceptions/bad-request-exception.e2e-spec.ts) 验证 message/description/cause 响应。其余内置异常未实现；无参 `BadRequestException()` 默认 body 与官方不同（有意简化）。 | **待评估**：仅按后续用例需要补子类；默认 body 差异待需要时对齐。 |
| E-006 | 官方源码对照；[Machine-readable error codes](./1_Overview/5_Exception%20filters/7.Machine-readable%20error%20codes.md)、[Built-in HTTP exceptions](./1_Overview/5_Exception%20filters/6.Built-in%20HTTP%20exceptions.md) | `BadRequestException` 收到对象作为 `objectOrError` 时，官方 `HttpException.createBody` 原样返回该对象（不并入 `message`/`statusCode`/`errorCode`）；学习版总是重建 `{ message, error, statusCode, errorCode }`，对象会被放进 `message`。 | 官方 [http.exception.ts](../../../packages/common/exceptions/http.exception.ts) `createBody` 的对象分支；学习版 [bad-request.exception.ts](../@nest/common/exceptions/bad-request.exception.ts) 无条件重建 body。现有用例只覆盖字符串消息。 | **待评估**：官方文档未直接描述“对象 + errorCode”组合，暂不扩展用例；待后续需要对齐对象 body 行为时确认。 |
| E-007 | 官方文档明确行为；Providers → Custom providers（未正式学习）；关联 [Binding filters](./1_Overview/5_Exception%20filters/10.Binding%20filters.md) | `useClass` Provider 仅作为 `APP_FILTER` 前置实现：支持构造注入并按 `provide` 注册；属性注入对 Provider 统一应用，但 `APP_FILTER` 过滤器的属性注入仍无用例；字符串/Symbol token 不能跨模块 exports 解析；`APP_FILTER` 目前只收集 `useClass`，`useValue` / `useFactory` / `useExisting` 未支持。 | [nest-factory.ts](../@nest/core/nest-factory.ts) 的 `isClassProvider` / `getProviderType` / `applyPropertyDependencies`；[use-class-provider.e2e-spec.ts](../test/1_Overview/5_Exception%20filters/10.Binding%20filters/use-class-provider.e2e-spec.ts) 通过；非根模块注册的 `APP_FILTER` 是否仍全局生效未验证。 | **待评估**：正式学习 Custom providers 时补属性注入验证、跨模块 token 与其余注册形式。 |
| E-009 | 官方文档明确行为；[Binding filters](./1_Overview/5_Exception%20filters/10.Binding%20filters.md) | 按类绑定 `@UseFilters(FilterClass)` 时，框架应实例化过滤器并支持依赖注入；官方 Hint 还建议按类绑定以复用同一类实例、降低内存。 | [class-binding-filter.e2e-spec.ts](../test/1_Overview/5_Exception%20filters/10.Binding%20filters/class-binding-filter.e2e-spec.ts) 只验证无构造依赖的类过滤器；[router-explorer.ts](../@nest/core/router/router-explorer.ts) 的 `pickFilter` 每次命中都 `new Filter(adapter)`，不解析构造依赖，也不缓存实例。 | **待覆盖**：确认类绑定过滤器是否纳入学习范围后，再补构造注入与实例复用用例。 |
| E-011 | 官方源码对照；[Inheritance](./1_Overview/5_Exception%20filters/12.Inheritance.md) | 官方 `BaseExceptionFilter` 在 `isHeadersSent(response)` 为真时调用 `end(response)`，避免重复写响应；学习版总是 `reply`。 | 官方 [base-exception-filter.ts](../../../packages/core/exceptions/base-exception-filter.ts#L46-L51) 与 `handleUnknownError`；学习版 [base-exception-filter.ts](../@nest/core/exceptions/base-exception-filter.ts) 无该分支，[ExpressAdapter](../@nest/platform-express/adapters/express-adapter.ts) 也未抽象 `isHeadersSent` / `end`。 | **待评估**：响应已发送场景（如 `@Res()` 手写响应后抛错）是否纳入学习范围待确认。 |
| E-012 | 官方源码对照 + 学习过程中发现；[Catch everything](./1_Overview/5_Exception%20filters/11.Catch%20everything.md) | `APP_FILTER` 与 `useGlobalFilters` 同时注册多个全局过滤器时，学习版整体 `reverse()` 会反转两类来源的相对顺序；官方也在同一处整体反转，但学习版缺少多全局过滤器用例。 | [router-explorer.ts](../@nest/core/router/router-explorer.ts) 的 `selectFilter` 拼接后 `reverse()`；现有用例均为单个全局过滤器。 | **待验证**：补多全局过滤器顺序用例前需确认预期基准。 |
| E-013 | 官方文档明确行为；[Arguments host](./1_Overview/5_Exception%20filters/9.Arguments%20host.md)、[Binding filters](./1_Overview/5_Exception%20filters/10.Binding%20filters.md) | `ArgumentsHost` 应支持 ws / rpc 上下文（`switchToRpc` / `switchToWs`），`HttpArgumentsHost` 还提供 `getNext()`；`useGlobalFilters()` 不覆盖 gateways / hybrid 应用。 | 学习版 [arguments-host.interface.ts](../@nest/common/interfaces/features/arguments-host.interface.ts) 只有 HTTP 接口，无 `getNext` / 其他 `switchTo*`；学习版无 gateway、hybrid 与其他 adapter。 | **后续主题处理 / 待评估**：等 Execution context、gateways 或独立 adapter 主题再按需实现。 |

## 已记录差异（不计入未完成清单）

| ID | 关联主题 | 差异 | 状态 |
|---|---|---|---|
| E-002 | [Throwing standard exceptions](./1_Overview/5_Exception%20filters/2.Throwing%20standard%20exceptions.md) | 学习版按官方文档目标处理 `Error` 型 response：返回该状态码默认响应且不泄露 Error 属性；仓库官方 [BaseExceptionFilter](../../../packages/core/exceptions/base-exception-filter.ts) 将对象型 response 原样交给 adapter，Express 下序列化为 `{}`。 | **保留差异，不视为已解决**：Error response 行为已由 [http-exception-error-response.e2e-spec.ts](../test/1_Overview/5_Exception%20filters/2.Throwing%20standard%20exceptions/http-exception-error-response.e2e-spec.ts) 验证；不把学习版改回仓库实现。 |

> 备注：本标题五项（字符串、对象、Error response、cause、HttpStatus）已随章节收尾回归（29 文件 / 31 用例）重跑通过。

## 检查节奏

1. **每个官方小标题结束时**：逐条对照用户提供的官方内容、当前测试和学习版实现；把该标题尚未实现或尚未验证的重要行为汇总到本台账，并在标题文档保留具体进度。
2. **每个大章节结束时**：检查跨标题依赖和串行调用路径，确认登记事项是否已在后续标题覆盖；更新证据和状态，完全覆盖的事项从未完成清单移除。
3. **完成主要官方学习路径后**：汇总仍未覆盖的事项，区分官方明确要求、官方源码行为差异和未核实推测，再由用户决定是否开展补充专题。

每次检查的输出应说明检查范围和依据。发现事项不等于立即加用例：必须先选定关联主题、写清用例映射并取得用户确认，再开始新的 TDD 步骤。

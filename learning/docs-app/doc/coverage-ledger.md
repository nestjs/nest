# Nest 学习覆盖台账

本台账用于记录官方文档没有明确列为学习用例、但经源码对照或学习过程发现并评估后认为重要的行为和实现差异，防止这些问题遗失。

- 用户提供的官方内容所要求的用例、实现和验证状态，必须列在对应标题文档中；本台账不重复登记这些官方用例。
- 本台账只记录官方文档未明确要求、但通过源码对照或学习过程发现并评估后认为重要的事项；关联标题文档记录具体测试进度。
- 主线仍严格按用户提供的官方文档逐节推进。本台账中的事项不会自动加入当前标题或触发代码、测试修改。
- 阶段检查以官方文档陈述、官方源码执行路径、学习版源码和测试为证据；不声称穷尽所有 Nest 边界。

## 状态说明

- **待覆盖**：已确认重要，但尚无对应学习版用例或实现。
- **待评估**：学习过程中发现的潜在缺口，官方文档相关性或是否纳入学习版尚未确认；先保留记录，后续对照文档和官方源码再决定是否补用例与实现。
- **待验证**：有相关代码或用例，但尚未验证目标行为。
- **后续主题处理**：已关联到更合适的官方标题，暂不在当前标题展开。
- **已覆盖**：后续测试通过，并记录了实现与官方行为的对应证据。
- **暂缓 / 不做**：由用户决定暂缓或不覆盖。

## 已登记事项

| ID | 来源与关联主题 | 行为或差异 | 当前证据 | 状态与后续 |
|---|---|---|---|---|
| P-001 | 与官方源码对照发现；[Providers - Dependency injection](./1_Overview/2_Providers/3.Dependency%20injection.md) | Provider 构造函数依赖不应依赖 `providers` 数组顺序；还应能按模块可见性解析所导入模块导出的 Provider。 | 学习版 [nest-factory.ts](../@nest/core/nest-factory.ts) 按导入关系反向创建 Provider，并通过 `resolveProvider()` 解析本模块及导入模块 exports；[provider-constructor-order.e2e-spec.ts](../test/1_Overview/2_Providers/3_dependency_injection/provider-constructor-order.e2e-spec.ts) 验证同模块注册顺序无关，[provider-constructor-import.e2e-spec.ts](../test/1_Overview/2_Providers/3_dependency_injection/provider-constructor-import.e2e-spec.ts) 验证直接导入模块导出的 Provider 可注入，两个测试均由用户报告通过。官方通过 [Injector.resolveConstructorParams](../../../packages/core/injector/injector.ts) 和 [lookupComponentInImports](../../../packages/core/injector/injector.ts) 支持按模块可见性查找导出 Provider。 | **已覆盖**：台账登记的同模块顺序无关与直接导入 exports 构造注入均已实现并验证。 |
| P-002 | 学习过程中发现；关联 [Providers - Dependency injection](./1_Overview/2_Providers/3.Dependency%20injection.md)，官方文档相关性待核对 | Provider 创建循环无进展时可能一直重复。针对缺失的字符串/Symbol token，学习版已添加抛错分支；如果无进展来自缺失的类依赖（例如依赖类未注册或不可见），或 Provider 构造依赖形成环，仍不会从该分支退出，可能继续死循环。 | 学习版 [nest-factory.ts](../@nest/core/nest-factory.ts) 只检查首个未解决 Provider 中未注册的非函数 token；[dynamic-module-visibility.e2e-spec.ts](../test/1_Overview/3_Modules/7_Dynamic%20modules/dynamic-module-visibility.e2e-spec.ts) 的缺失 `FEATURE_FLAGS` 用例通过，验证该分支会抛出预期错误。缺失类依赖和 Provider 构造依赖环尚无对应测试。 | **部分处理**：缺失字符串/Symbol token 的失败行为已验证；缺失类依赖是否纳入学习范围待对照官方文档和源码评估。Provider 环关联 C-001，留待循环依赖主题按具体用例处理。 |
| C-001 | 官方独立主题；[Fundamentals - Circular dependency](https://docs.nestjs.com/fundamentals/circular-dependency) | 循环依赖有三类来源：① Provider 之间互相依赖；② Module 之间互相导入；③ 文件/barrel import 循环。Provider 环可用双方都包 `forwardRef()` 的构造注入，或用 `ModuleRef` 延迟取依赖；Module 环在双方 `imports` 上使用 `forwardRef()`。官方还说明实例化顺序不确定、request-scoped 环可能得到 undefined，custom/factory Provider 环不支持。 | 学习版 [nest-factory.ts](../@nest/core/nest-factory.ts) 目前没有 `forwardRef()` 或 `ModuleRef` 解析；Provider 创建已支持同一模块非循环构造依赖的顺序解析，但不能因此解析循环依赖。学习版无循环依赖相关用例。官方源码对应入口包括 [Scanner.insertImport](../../../packages/core/scanner.ts)、[Injector.resolveParamToken](../../../packages/core/injector/injector.ts)、[Injector.loadInstance](../../../packages/core/injector/injector.ts) 的 settlement/cycle 检查，以及 [CircularDependencyException](../../../packages/core/errors/exceptions/circular-dependency.exception.ts)。 | **后续主题处理**：建立独立循环依赖学习单元；逐项决定模块环、Provider 构造注入环（双方 forwardRef）、ModuleRef 延迟解析、文件/barrel 环和 scope/factory 限制是否需要用例。 |
| D-001 | 与官方源码对照发现；[Modules - Dynamic modules](./1_Overview/3_Modules/7.Dynamic%20modules.md) | 动态模块对象中的 `imports` 应与模块类 `@Module()` 上的 `imports` 一起参与模块图收集。 | 学习版 [collectModuleContexts()](../@nest/core/nest-factory.ts) 将 `readModuleImports(moduleType)` 与 `dynamicMetadata.imports` 合并；[dynamic-module-imports.e2e-spec.ts](../test/1_Overview/3_Modules/7_Dynamic%20modules/dynamic-module-imports.e2e-spec.ts) 验证动态模块导入的模块所导出的 Provider 可注入，用户报告 1 个测试通过。官方 [Scanner.scanForModules](../../../packages/core/scanner.ts) 和 [Scanner.reflectImports](../../../packages/core/scanner.ts) 也将动态对象的 imports 纳入扫描。 | **已覆盖**：动态模块 imports 用例及实现已通过验证。 |

## 检查节奏

1. **每个官方小标题结束时**：逐条对照用户提供的官方内容、当前测试和学习版实现；只把重要未覆盖行为或实现差异登记在本台账。
2. **每个大章节结束时**：检查跨标题依赖和串行调用路径，确认登记事项是否已在后续标题覆盖；更新关联、证据和状态。
3. **完成主要官方学习路径后**：汇总仍未覆盖的事项，区分官方明确要求、官方源码行为差异和未核实推测，再由用户决定是否开展补充专题。

每次检查的输出应说明检查范围和依据。发现事项不等于立即加用例：必须先选定关联主题、写清用例映射并取得用户确认，再开始新的 TDD 步骤。

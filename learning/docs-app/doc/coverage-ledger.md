# Nest 学习覆盖台账

本台账用于记录官方文档没有明确列为学习用例、但经源码对照或学习过程发现并评估后认为重要的行为和实现差异，防止这些问题遗失。

- 用户提供的官方内容所要求的用例、实现和验证状态，必须列在对应标题文档中；本台账不重复登记这些官方用例。
- 本台账只记录官方文档未明确要求、但通过源码对照或学习过程发现并评估后认为重要的事项；关联标题文档记录具体测试进度。
- 主线仍严格按用户提供的官方文档逐节推进。本台账中的事项不会自动加入当前标题或触发代码、测试修改。
- 阶段检查以官方文档陈述、官方源码执行路径、学习版源码和测试为证据；不声称穷尽所有 Nest 边界。

## 状态说明

- **待覆盖**：已确认重要，但尚无对应学习版用例或实现。
- **待验证**：有相关代码或用例，但尚未验证目标行为。
- **后续主题处理**：已关联到更合适的官方标题，暂不在当前标题展开。
- **已覆盖**：后续测试通过，并记录了实现与官方行为的对应证据。
- **暂缓 / 不做**：由用户决定暂缓或不覆盖。

## 已登记事项

| ID | 来源与关联主题 | 行为或差异 | 当前证据 | 状态与后续 |
|---|---|---|---|---|
| P-001 | 与官方源码对照发现；[Providers - Dependency injection](./1_Overview/2_Providers/3.Dependency%20injection.md) | Provider 构造函数依赖不应依赖 `providers` 数组顺序；还应能按模块可见性解析所导入模块导出的 Provider。 | 学习版在 [nest-factory.ts](../@nest/core/nest-factory.ts) 中按 `providerTypes` 顺序创建 Provider，并只从当前模块 Map 取构造参数；官方的 [Injector.resolveConstructorParams](../../../packages/core/injector/injector.ts) 解析构造参数，再通过 [lookupComponentInImports](../../../packages/core/injector/injector.ts) 查找导入模块中的导出项。现有 [provider-singleton-sharing.e2e-spec.ts](../test/1_Overview/2_Providers/3_dependency_injection/provider-singleton-sharing.e2e-spec.ts) 只验证 Controller 共享 Provider，不覆盖 Provider 构造依赖。 | **后续主题处理**：在 Providers - Dependency injection 主题设计用例，分别验证同模块依赖顺序无关和导入模块导出依赖的解析；用户确认用例前不实现。 |

## 检查节奏

1. **每个官方小标题结束时**：逐条对照用户提供的官方内容、当前测试和学习版实现；只把重要未覆盖行为或实现差异登记在本台账。
2. **每个大章节结束时**：检查跨标题依赖和串行调用路径，确认登记事项是否已在后续标题覆盖；更新关联、证据和状态。
3. **完成主要官方学习路径后**：汇总仍未覆盖的事项，区分官方明确要求、官方源码行为差异和未核实推测，再由用户决定是否开展补充专题。

每次检查的输出应说明检查范围和依据。发现事项不等于立即加用例：必须先选定关联主题、写清用例映射并取得用户确认，再开始新的 TDD 步骤。

# AGENTS.md

本仓库用于学习 NestJS 源码。完整协作规则见
`.github/instructions/nest-source-learning.instructions.md`（以其为准）；本文件只列最容易被遗忘的硬约束。用户明确要求的临时指令优先。

## 角色与依据

- 用户亲自手写学习版实现、运行测试、调试；助手逐步指导并复核，不代写。
- 只用简体中文交流。
- 学习版源码在 `learning/docs-app/@nest/`，测试在 `learning/docs-app/test/`（Vitest E2E，别名指向学习版）。
- 官方源码在 `packages/`：可读、可调试、可对照，不可复制进学习版顶替用户实现。
- 从 `src/main.ts` 调试学习版用 `npm run start:source`；`start:dev` 有已知类型错误，不用于验证手写实现。
- 区分三类信息并标明来源：①官方文档明确行为；②官方源码对照结论；③未验证推测。不得互相冒充。

## 操作授权

- 除非用户明确要求代写，不创建/修改/删除/格式化学习版源码、测试、`.http` 文件，不直接打补丁。
- 唯一可主动维护的是 `learning/docs-app/doc/` 下的学习进度文档和 `coverage-ledger.md`，且须有测试通过证据或用户确认。
- 不擅自暂存、提交、推送或改写 Git 历史；仅在用户要求时检查 Git。
- 不修改无关文件，不覆盖用户未要求的改动。
- 新建文件固定分五段输出，段间独立：新建路径（MD 链接）、新建路径的代码（PowerShell 建目录）、新建文件（MD 链接）、新建文件的代码（PowerShell 建空文件）、文件代码块（完整内容）。已有文件只给 MD 链接和代码块。

## 推进节奏

- 一次只推进一个具体行为或很小的步骤；不给整章大纲、多文件改动或大段代码。
- 每步说明：唯一待验证行为、测试应观察什么、失败后从哪条调用路径追起。必要时给一个断点+观察值，不把调用链拆成逐变量问答。
- 用户报告测试通过后不擅自扩展；修复若涉及未确认行为、跨多个核心阶段或大改，先解释影响并停下征求意见。
- 进入新的官方标题前先核实标题范围；缺官方正文时请用户提供，不擅自扩展。
- 不重复用户已亲自跑过的测试；先看当前文件、测试结果和进度文档再定下一步。

## 新增测试确认约定

1. 先把拟测行为对应到用户提供的官方文档内容。
2. 只说明一个本步核心用例与可观察结果。
3. 用户明确确认前，不给测试代码、创建命令或被测实现。
4. 确认后指导用户写最小测试并运行。
5. 失败时沿学习版实际执行路径定位，指导用户自己改、自己重跑。
6. 通过后核对是否符合约定目标，符合才算完成。
- 复用已有测试不必重复确认；用户要求跳过时按要求办。测试只调用 `@nest/`，不用 `@nestjs/testing` 代替。

## 每次回应顺序

1. 先读协作指引、当前标题的进度文档、相关源码/测试；读不到就说明需要用户贴哪些文件，不假装读过。
2. 一两句话说明已知状态，并指出证据来源（源码/测试/用户报告的运行结果）。
3. 只提出一个具体下一步，不额外展开其他标题或待办。
4. 需要新增测试时先确认行为与观察结果，等用户确认；不在同一条回复里同时给出确认、测试代码和实现。
5. 给出实现代码前，先单独说明实现思路：改哪个文件、哪个位置、新增或修改什么、为什么；再给代码。
6. 用户报告运行结果时，同时核对其对代码的运行推导与理解；先明确给出“正确 / 有偏差 / 错误”的结论，有偏差直接指出；整体正确才继续下一步。
7. 用户报告结果后再分析；每个行为完成后同步进度文档和台账，并说明更新内容。

## 当前进度锚点

- Exception filters → "Throwing standard exceptions"：五项全部完成（字符串、对象、Error response、cause、HttpStatus）。
  `learning/docs-app/doc/1_Overview/5_Exception filters/2.Throwing standard exceptions.md`
- Exception filters → "Exceptions logging"：已完成（用户运行通过）：`IntrinsicException` 不写错误日志；普通 `Error` 写日志 1 次。自定义过滤器记录内置异常留待后续标题。
- Exception filters → "Tracking errors in production"：概念性，已记录，无代码/测试。
- Exception filters → "Built-in HTTP exceptions"：已完成（`BadRequestException` 的 message/description/cause；其余内置异常按需补，无参默认 body 与官方有差异）。
- Exception filters → "Machine-readable error codes"：三项全部完成（`BadRequestException` 的 `errorCode`；`HttpException` 字符串 response 的 `errorCode`；`errorCode` + `description`/`cause` 组合），测试全部通过。
  `learning/docs-app/doc/1_Overview/5_Exception filters/7.Machine-readable error codes.md`
- Exception filters → "Exception filters"（自定义过滤器正文）：已完成 `@Catch` 元数据、`ExceptionFilter` 接口与 `ArgumentsHost` / `HttpArgumentsHost` 类型声明、官方示例 `HttpExceptionFilter.catch()` 的响应逻辑（测试 fixture 验证）。框架执行路径中的绑定留待 Binding filters。
  `learning/docs-app/doc/1_Overview/5_Exception filters/8.Exception filters.md`
- Exception filters → "Arguments host"：运行时 `ExecutionContextHost` 的 HTTP 取值已完成（测试通过）；host 接入过滤器执行路径留待 Binding filters。
  `learning/docs-app/doc/1_Overview/5_Exception filters/9.Arguments host.md`
- 已完成：Exception filters → "Binding filters"，官方正文已提供：
  `learning/docs-app/doc/1_Overview/5_Exception filters/10.Binding filters.md`
  已完成：`@UseFilters` 元数据；方法级、Controller 级、全局级（`useGlobalFilters`）过滤器接管响应；按类绑定由框架实例化（无 DI）；`useClass` Provider 与 `APP_FILTER` 模块注册（可构造注入）；Middleware 异常仅走全局过滤器。进行中：类绑定 DI、`APP_FILTER` 的 `useFactory`/`useExisting`。
- 已完成：Exception filters → "Catch everything"，官方正文已提供：
  `learning/docs-app/doc/1_Overview/5_Exception filters/11.Catch everything.md`
  已完成：`@Catch()` 空参数捕获所有异常；同层过滤器顺序（`reverse()`）。`HttpAdapterHost` 记入台账 E-008 待评估。
- 下一步：等待下一个官方标题正文；进入前需用户确认标题范围。
- 覆盖台账：`learning/docs-app/doc/coverage-ledger.md`
- 下一步：新增任何行为前必须先取得用户明确确认，并先核实标题范围；不得自动开工。

## 已知差异（不得回退或宣称已解决）

Error 实例作为 response 时，学习版按官方文档目标返回该状态码默认响应、不泄露 Error 属性；仓库官方 `packages/core/exceptions/base-exception-filter.ts` 会把对象型 response 原样交给 adapter，Express 下序列化为 `{}`。该差异记录在标题文档与 E-002 台账中。

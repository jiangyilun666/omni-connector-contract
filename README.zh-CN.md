# omni-connector-contract

[English README](README.md) · **中文说明**

**一句话定位：** 一份面向 AI Agent 连接器的“小契约”——规定连接器是什么、能声明哪些动作，并用**审批指纹**阻止“给人看的是一套参数、实际执行的是另一套参数”的旧审批重放（TOCTOU）。

## 它解决什么问题

一个能操作真实服务的 Agent，需要三件事对齐：

1. **连接器被允许是什么。** 连接器应该只是“哑协议适配器”：把一个已登记动作及其参数变成一次调用，并对结果分类。它不得自行决定该动作能不能执行，也不得去拿没交给它的凭据。
2. **连接器声明自己能做什么。** 宿主在判断风险之前，需要先拿到连接器的动作清单：什么类型、有多危险、可不可逆、是否会把用户内容带出机器。
3. **人类批准的到底是哪一份 payload。** “展示一份参数、稍后执行另一份”是经典的 TOCTOU 漏洞；审批必须绑定到展示过的参数的指纹，并在执行路径上复核。

本包提供：连接器协议类型、封闭错误词表与状态映射、经校验的动作清单（manifest）格式，以及审批快照指纹原语。**它不包含策略引擎，也没有任何网络代码**；策略、审批规则、审计、URL 安全与密钥请配合 [`omni-trust`](https://github.com/jiangyilun666/omni-trust)。

## 当前状态（请先读）

- **Preview `0.1.x`**（本包版本 `0.1.0`）：早期 API，从 Omni 提取并在此基础上扩展；manifest 格式与校验器是本包新增，不是 Omni 原有模块。
- **不是正式版，不是标准，也没有做过第三方安全审计。**
- 零运行时依赖，TypeScript 源码，Apache-2.0；在 Node ≥ 22.18 / 24 上利用内置类型剥离直接运行，无需构建、打包器或 `node_modules`。
- 实际运行 `node --test`：**30 个测试用例全部通过（0 失败）**。

## 术语表（专业词汇注释）

| 术语 | 白话解释 | 在本项目里的精确含义 |
| --- | --- | --- |
| 连接器契约（connector contract） | 宿主与连接器之间的“交接规范” | `ConnectorRequest` / `ConnectorResult` / `ConnectorContext` / `ConnectorAdapter` 类型；`transport`、`tokenRef`、`readSecret` 由宿主注入；结果用封闭错误码词表（10 个 `ConnectorErrorCode`）表达。 |
| 动作清单（manifest） | 连接器贴出来的“我能做这些事”的告示 | `ConnectorManifest`：`service`、`label`、`auth`（bearer/token/none）、`baseUrl` 类别（configured-base/public/none）与 `actions` 列表。`validateConnectorManifest` 对不可信输入逐条报告 `{ path, code, message }`，共 **21 种问题码**；结构合法 ≠ 安全，也 ≠ 可自动批准。 |
| 动作风险字段 | 描述每个动作“多危险、能不能撤回”的标签 | `type`（read/write/execute/send）、`riskLevel`（low/medium/high）、`reversibility`（reversible/compensable/irreversible）、`egress`（是否把内容带出机器）、`destructive`、`labelKey`。规则如：`send` 必须 `egress: true`；`read` 不得 destructive 且必须 reversible；destructive 必须 irreversible。 |
| 审批指纹（approval fingerprint） | 给人看过的那份参数算出来的 SHA-256 | `approvalFingerprint(params)` = `fingerprint(params)` = `sha256Hex(canonicalJson(params))`。对象键顺序不影响结果，数组顺序与嵌套会影响结果。**它不是签名/MAC**：任何人都能重算，只绑定参数，不绑定动作、服务、资源或批准人身份。 |
| TOCTOU-safe（执行前复核） | 批准后到执行前，再核对一次参数没变 | 展示参数时存下 `snapshotHash`；在真正产生副作用之前调用 `assertApprovalMatches(snapshotHash, currentParams)`；不一致抛出 `ApprovalMismatchError`（`code: 'APPR_SNAPSHOT_EXPIRED'`），必须停止并重新审批。 |
| 封闭错误码词表 | 一套固定的错误“词汇”，不允许临时造词 | `CONN_NOT_CONNECTED`、`CONN_TOKEN_EXPIRED`、`CONN_LIMIT_REACHED`、`CONN_FORBIDDEN`、`CONN_NOT_FOUND`、`CONN_BAD_RESPONSE`、`NET_OFFLINE`、`NET_TIMEOUT`、`NET_ERROR`、`SSRF_BLOCKED`。`classifyStatus` 只做 HTTP 状态码到错误码的映射（2xx → null；401/403/404/429；5xx → `NET_ERROR`；其余 → `CONN_BAD_RESPONSE`）。 |
| 规范 JSON（canonical JSON） | 让同一个值永远序列化成同一个字符串 | `canonicalJson`：对象键排序、数组保持顺序、对象里值为 `undefined` 的字段省略。只适用于 JSON 形态的值：类实例不走 `toJSON`，循环引用会栈溢出——先经 `JSON.parse` 或整理成普通对象。 |
| 哑适配器（dumb adapter） | 只干活、不做主的连接器 | 只实现 `service`、`supports(action)`、`execute(request, context)`；不判断放行与否，不解析/保存凭据，不自己发网络请求（请求由宿主的 `transport` 发出）。 |

## 示例说明

在本仓库内从 `./src/index.ts` 导入；发布后（见“诚实边界”中的打包说明）可写 `omni-connector-contract`。

### 1. 声明并校验一个连接器

```ts
import { defineConnectorManifest, validateConnectorManifest, manifestAction, isActionSupported } from 'omni-connector-contract';

const github = defineConnectorManifest({
  service: 'github', label: 'GitHub', auth: 'bearer', baseUrl: 'public',
  actions: [
    { id: 'repo.read', type: 'read', riskLevel: 'low', reversibility: 'reversible', egress: false, labelKey: 'action.repoRead' },
    { id: 'pr.comment', type: 'write', riskLevel: 'medium', reversibility: 'compensable', egress: true, labelKey: 'action.prComment' },
    { id: 'pr.merge', type: 'write', riskLevel: 'high', reversibility: 'compensable', egress: false, labelKey: 'action.prMerge' },
  ],
});

validateConnectorManifest(github); // { ok: true, issues: [] }
manifestAction(github, 'pr.comment')?.riskLevel; // 'medium'
isActionSupported(github, 'pr.delete'); // false

// 校验不可信输入：一次性报告所有问题（path + code），不是只报第一个，也不是裸 boolean
validateConnectorManifest({
  service: 'Acme_Inc', label: 'Acme', auth: 'bearer', baseUrl: 'none',
  actions: [{ id: 'files', type: 'send', riskLevel: 'low', reversibility: 'reversible', egress: false }],
});
// ok: false → $.service SERVICE_INVALID、$.baseUrl AUTH_BASE_URL_CONFLICT、
//                  $.actions[0].id ACTION_ID_INVALID、$.actions[0].egress SEND_WITHOUT_EGRESS
```

`defineConnectorManifest` 只是带类型的声明辅助函数（返回冻结副本，不校验）；`validateConnectorManifest` 才负责校验。

### 2. 把审批绑定到人类看到的 payload

```ts
import { approvalFingerprint, approvalMatches, assertApprovalMatches, ApprovalMismatchError } from 'omni-connector-contract';

// 预演时展示给人类的精确参数
const shown = { repo: 'acme/web', number: 73, body: 'looks good' };
const snapshotHash = approvalFingerprint(shown); // 与审批记录一起存到可信位置

// 即将执行前，对真正要运行的参数复核
assertApprovalMatches(snapshotHash, { repo: 'acme/web', number: 73, body: 'looks good' }); // 通过

try {
  assertApprovalMatches(snapshotHash, { repo: 'acme/web', number: 73, body: 'looks good!' });
} catch (error) {
  if (error instanceof ApprovalMismatchError) error.code; // 'APPR_SNAPSHOT_EXPIRED' —— 不要执行，重新审批
}

// 不抛异常的版本；对象键顺序无关
approvalMatches(snapshotHash, { number: 73, repo: 'acme/web', body: 'looks good' }); // true
```

### 3. 通过注册表路由调用

```ts
import { ConnectorRegistry, classifyStatus, failureResult, okResult, type ConnectorAdapter, type ConnectorContext } from 'omni-connector-contract';

type Ctx = ConnectorContext<{ get(path: string): Promise<{ status: number; body: unknown }> }>;

const github: ConnectorAdapter<Ctx> = {
  service: 'github',
  supports: (action) => action === 'repo.read',
  async execute(request, context) {
    if (!context.transport) return failureResult('CONN_NOT_CONNECTED', { summary: { reason: 'no-transport' } });
    const response = await context.transport.get(`/repos/${String(request.params.repo)}`);
    const errorCode = classifyStatus(response.status);
    return errorCode ? failureResult(errorCode, { status: response.status }) : okResult(response.body);
  },
};

const registry = new ConnectorRegistry<Ctx>({ adapters: [github] });
const result = await registry.execute(
  { service: 'github', action: 'repo.read', resource: 'acme/web', params: { repo: 'acme/web' } },
  { transport: { get: async () => ({ status: 200, body: { ok: true } }) } }, // 真实场景由宿主注入自己的 transport
);
// 没有对应适配器 → { ok: false, errorCode: 'CONN_NOT_CONNECTED', summary: { reason: 'no-adapter', ... } }
// 适配器不支持该动作 → { ok: false, errorCode: 'CONN_BAD_RESPONSE', summary: { reason: 'unsupported-action', ... } }
```

注册表自己不做策略判断，也不模拟：不支持的调用直接失败，不会“猜一个结果”。适配器异常会被收敛为有界的 `NET_ERROR`。

### 典型场景（白话）

用户在你的桌面应用里看到预演：“把 PR #73 的正文改成 `looks good!`”，点了批准。应用在执行前用“即将发送的参数”重算指纹，与批准时存的指纹比较：一致才真正调用 GitHub；如果中间任何一步把参数换成了别的 PR 或别的正文，指纹不一致，直接 `APPR_SNAPSHOT_EXPIRED` 拦下。注意：指纹只证明“参数没变”，谁批准的、有没有批准权限，要靠你的宿主持有可信快照并做审批流程。

## 诚实边界

- **不是策略引擎。** 没有权限检查、自动批准规则、红线、出口控制、急停、审批工作流或审计日志；这些由 `omni-trust` 覆盖。
- **没有网络代码，也不处理凭据。** 没有 HTTP 客户端、URL/SSRF 策略或重试逻辑；`transport`、`tokenRef`、`baseUrl`、`readSecret` 都是留给宿主的接缝，本包不解析、不密封、不存储 secret。
- **不做模拟回退。** 与 Omni 的注册表不同，缺少适配器是错误（`CONN_NOT_CONNECTED`），不是模拟成功。
- **指纹不是签名或 MAC。** 它只是校验和式的完整性绑定，任何人都能重算；谁、何时批准都没有被证明；存下的快照哈希必须由宿主保护。指纹覆盖范围恰好是传给 `approvalFingerprint` 的参数。
- **规范 JSON 只面向 JSON 形态的值。** 类实例不走 `toJSON`，循环引用会栈溢出；请先规范化 payload。方案依赖 SHA-256 的抗碰撞性（对可猜测的参数，指纹不是隐藏承诺——别指纹化秘密）。
- **注册表的摘要安全性取决于适配器。** 字符串形式的异常会被截断到 120 字符放进 `summary.message`；适配器不应抛出或返回秘密。返回的 `ConnectorResult` 原样透传，不做脱敏或再校验。
- **manifest 格式与校验器是本包新增的**，字段名与取值集合沿用 Omni 的 `ActionDef`；Omni 的策略内核可能施加额外约束，本校验器不能替代它。
- **打包现状：** `exports` 指向 TypeScript 源码，而 Node 对 `node_modules` 下的 `.ts` 拒绝做类型剥离（`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`）；因此目前 `npm install` 后直接裸 `import` 在 Node 上不能工作，需从 checkout / vendored 路径使用，或自行打包、转译，直到发布构建产物。
- **Preview `0.1.x`，未经审计。** 安全报告见 [`SECURITY.md`](SECURITY.md)。名称“Omni”独立使用，与 The Omni Group 无关联。

## 与兄弟项目的关系

以下仓库真实存在，均在 `github.com/jiangyilun666/` 下：

- **[Omni](https://github.com/jiangyilun666/omni)** —— 本协议、错误词表与指纹思路的来源；在 Omni 中同一套适配器协议驱动 GitHub、Gitea、Notion 与（经 OneBot 的）QQ 连接器。
- **[omni-trust](https://github.com/jiangyilun666/omni-trust)** —— 策略、审批规则、审计、SSRF 与保险库内核；本包定位为“哑契约”，策略放在那里。
- **[omni-guard](https://github.com/jiangyilun666/omni-guard)** —— 面向已有工具调用栈的“信任守卫”补丁。
- **[omni-model-sign](https://github.com/jiangyilun666/omni-model-sign)** —— 本地 AI 模型文件的来源签名。
- **[omni-receipt](https://github.com/jiangyilun666/omni-receipt)** —— 行动回执（format v1，预览）：可离线验证的双签证明。
- **[omni-evidence-demo](https://github.com/jiangyilun666/omni-evidence-demo)** —— 端到端证据链演示（`agent-supply` + `omni-guard` + `omni-receipt`）。**它不直接依赖本包**；用于说明同族项目的整体关系。

## 测试

```bash
node --test
```

本次实测（Node 24）：**30 个测试用例，30 通过 / 0 失败**（零依赖、无网络）。覆盖 `test/manifest.test.ts`（合法/非法 manifest 与 21 种问题码、冻结的 `defineConnectorManifest`、查找辅助）、`test/contract.test.ts`（`classifyStatus`、10 个错误码、结果辅助函数、`boundedErrorText`、注册表路由与异常收敛）、`test/fingerprint.test.ts`（规范 JSON、键序/数组序、SHA-256 已知向量与 `node:crypto` 对照、审批匹配与 `APPR_SNAPSHOT_EXPIRED`、TOCTOU 重放场景）。规范细节见 [`SPEC.md`](SPEC.md)。

## 来源与许可

从 [Omni](https://github.com/jiangyilun666/omni) 提取（Apache-2.0）。**沿用 Omni 语义：** 连接器协议类型、错误词表、`classifyStatus`、SHA-256 / 规范 JSON / `fingerprint`，以及审批快照指纹绑定（`snapshot.hash = fingerprint(step.input)`，不一致 → `APPR_SNAPSHOT_EXPIRED`）。**本包新增：** 动作清单与校验规则、结果辅助函数、审批辅助函数与错误类、注册表的“无适配器/不支持动作”失败映射，以及独立的泛型 `ConnectorContext`。

Apache-2.0. Copyright 2026 Omni contributors.

# shixunshi-form（实训室使用记录自动填报）

[![skills.sh](https://skills.sh/b/THEysh/shixunshi-form)](https://www.skills.sh/theysh/shixunshi-form/shixunshi-form)

一个 Agent Skill（`SKILL.md` 规范）：按**教师工号**从超星课表抓取课程，自动填写 WPS《实训室使用记录》表单。

- 默认只填线下课程，周次可指定（默认第 1–16 周，支持 `1-10`、`1-8,10-16` 等写法）
- 先查重（读取 WPS“填写记录”），只提交还没填的
- 提交前由 Agent 把摘要给你确认，**你同意后才提交**
- 中断可续跑，失败自动截图

> 默认配置为**贵州电子信息职业技术学院**（超星 `fid=9147`）**2026–2027 学年第 1 学期**的表单；其他学校/学期改 `config.json` 即可。

## 前置条件

- Windows + Chrome 或 Edge（macOS/Linux 理论可用，未测试）
- Node.js 18+（建议 20+）
- 一个能读取 `~/.agents/skills` 的 Agent 运行环境（DSH、Claude Code、Cursor、OpenCode 等均可）
- 超星账号（学习通密码）；首次用 WPS 表单时需在该浏览器里登录 WPS（微信扫码），用于查重
- 能访问 `kb.chaoxing.com` 与 `f.wps.cn`

## 安装

仓库：<https://github.com/THEysh/shixunshi-form>

把仓库克隆到 Agent 的全局技能目录（Windows）：

```powershell
git clone https://github.com/THEysh/shixunshi-form.git "$env:USERPROFILE\.agents\skills\shixunshi-form"
cd "$env:USERPROFILE\.agents\skills\shixunshi-form"
npm install --registry=https://registry.npmmirror.com
```

- 也可以 `npx skills add THEysh/shixunshi-form -g -y -a amp`（会装到 `~/.agents/skills/shixunshi-form`，装完仍需进该目录 `npm install`）。
- 装了 **find-skills** 之类的技能发现工具后，直接对 Agent 说“安装 shixunshi-form 这个 skill”，它会去 skills.sh 搜索并按名字找到本仓库安装（`npx skills find shixunshi-form`）。
- 已在 skills.sh 有收录页：[THEysh/shixunshi-form](https://www.skills.sh/theysh/shixunshi-form/shixunshi-form)（安装审计：Snyk 为 Warn——仅提示读取表单列表可能带来间接注入风险、仓库来源未验证；Socket 与 Gen Agent Trust Hub 为 Pass）。
- 国内 SkillHub（腾讯）也已发布：[实训室使用记录自动填报](https://skillhub.cn/skills/user_96fe978b/shixunshi-form)（可用 `skillhub install @user_96fe978b/shixunshi-form` 或按页面的 AI 安装提示安装）。
- 不用命令行：下载仓库 zip，解压到 `%USERPROFILE%\.agents\skills\shixunshi-form`，再在该目录 `npm install`。
- 国内镜像（Gitee）：暂未开通，开通后会在这里补链接；当前请使用 GitHub 源（npm 依赖已用 npmmirror）。

装好后 Agent 的技能列表里会出现 `shixunshi-form`（必要时重开会话/刷新）。之后直接对 Agent 说名字或描述任务即可：

> 用 shixunshi-form 填 20240021 的实训室使用记录，只填第 1–10 周

## 也可以直接跑脚本

```powershell
$S = "$env:USERPROFILE\.agents\skills\shixunshi-form\scripts"
node "$S\prepare.js" --teacher 20240021 --weeks 1-10   # 只读：摘要 + 查重
# 看过摘要、确认无误后：
node "$S\submit.js" --teacher 20240021                  # 逐条提交（可续跑）
```

- `--weeks`：`1-16`、`1,2,3`、`1-8,10-16` 或 `第1-16周`；不写时用 `config.json` 的 `weeks`。
- 超星未登录时，脚本会打开登录页、点“其他登录方式”、把工号填好并把光标放到密码框——**密码由你在浏览器里自己输入**；登录后重新运行 `prepare`。
- 第一次使用 WPS 表单前，请先在受控浏览器里打开 <https://www.wps.cn/> 或表单页登录 WPS（扫码），否则查重会返回退出码 6。

## 每学期 / 换学校要改的配置（`config.json`）

| 字段 | 说明 |
|---|---|
| `term` | 学期，如 `2026-2027学年第1学期`（必须与超星当前学期一致，否则退出码 5） |
| `weeks.from` / `weeks.to` | 默认周次（可被 `--weeks` 覆盖） |
| `form.formUrl` | 本学期表单链接（用户每学期提供） |
| `form.listUrl` | “填写记录”页：打开成功页点“填写记录”后地址栏里的 URL |
| `form.options` | 下拉选项（表单改版时更新） |
| `roomMapping` | 超星教室原文 → 表单“实训室名称”选项；`null` 表示不填（线上等） |
| `classSizes` | 班级 → 人数（超星没有人数，必须由老师提供） |
| `defaults` | 安全/卫生/设备默认值（默认 良好/良好/正常） |
| `browser.cdpPort` | 受控浏览器调试端口，默认 9333 |
| `browser.chromePath` | 可留空自动探测 Chrome/Edge |
| `browser.userDataDir` | 可留空，默认 `~/.shixunshi-form/browser-profile`（登录态存在这里） |

退出码：`0` 成功；`2` 周次参数有误；`3` 需要用户在浏览器登录超星；`4` 需要切换教师账号；`5` 学期不一致；`6` 查重不可用（WPS 未登录等）；`7` 教室/班级/节次映射缺失；`9` 指定周次没有课程。

## 运行状态

- `state\<工号>\prepare.json`：上次准备结果（记录数、待提交、已存在）
- `state\<工号>\submit_progress.json`：提交进度（续跑用）
- `state\<工号>\err_*.png`：失败截图
- 浏览器登录态在 `~/.shixunshi-form/browser-profile`

以上都不会进入 git（见 `.gitignore`）；仓库里也没有任何账号、密码、Cookie 或真实课表数据。

## 隐私与责任

- 本工具只在你本机的浏览器里操作你已登录的超星 / WPS，不向任何第三方服务器发送数据。
- 它代替你自动提交表单，请自行核对内容并遵守学校相关规定。

## 许可

MIT © 2026 THEysh

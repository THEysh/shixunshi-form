---
name: shixunshi-form
slug: shixunshi-form
displayName: 实训室使用记录自动填报
version: 1.0.0
summary: 按教师工号从超星课表生成并填写 WPS《实训室使用记录》表单（可指定周次、自动查重、确认后提交）。
license: MIT
homepage: https://github.com/theysh/shixunshi-form
tags: [实训室, 超星, 学习通, 课表, WPS, 表单, 教师, 自动化]
description: shixunshi-form：按教师工号从超星课表自动填写 WPS《实训室使用记录》表单（可指定周次，默认第1-16周；只填线下课程；先查重、用户确认后再提交）。当用户说“shixunshi-form”“实训室使用记录”“实训室填报”“用超星课表填表”“填实训室表单”，或给出教师工号并要求填写/补填实训室使用记录时使用。关键词：超星、学习通、课表、WPS、表单、实训室、教师、工号、周次。
---

# 实训室使用记录自动填报（shixunshi-form）

输入：用户提供的教师工号（如 20240021），可选周次（如“1-10周”，不指定则按 config.json 的默认周次）。本 skill 用受控 Chrome 从超星拉课表，把每个班每一节线下课程生成一条《实训室使用记录》，填进 config.json 指定的 WPS 表单。

调用方式：用户直接说“用 shixunshi-form 填…”或只描述任务（如“帮我填实训室使用记录，工号 2024xxxx”）都可触发；用户只说了名字时，照常询问工号与周次（周次未指定就用默认周次）。

## 重要原则

- **密码由用户在浏览器里自己输入**：绝不在聊天里索要、记录或保存密码，也不要替用户点登录。
- **提交前必须取得用户明确同意**：先运行 prepare（只读），把摘要给用户看，问“确认提交吗？”。用户没有明确同意，不得运行 submit.js。
- **不要关闭浏览器窗口**：脚本结束不会关浏览器，登录态和页面留给用户看。
- **周次可以改变**：用户说“只填第3到8周”“改成1-10周”等，用 `--weeks` 传给 prepare（见步骤 1）；用户没指定时用 config.json 的 `weeks.from` / `weeks.to`（默认 1-16）。
- 表单链接、周次、学期、教室映射、班级人数都在 config.json；每学期开始前让用户提供新的表单链接，并核对 term / weeks。

## 配置

`<skill 目录>\config.json`（Windows 默认 `C:\Users\<用户>\.agents\skills\shixunshi-form\config.json`）

- `term`：如 `2026-2027学年第1学期`（必须与超星当前学期一致）
- `weeks.from` / `weeks.to`：默认周次（默认 1 / 16）；可在命令里用 `--weeks` 覆盖
- `form.formUrl` / `form.listUrl`：本学期表单入口与“填写记录”页
- `form.fields` / `form.options`：表单控件顺序与下拉选项（与表单一致，一般不用改）
- `roomMapping`：超星教室原文 → 表单“实训室名称”选项；值为 `null` 表示该教室不填（线上等）
- `classSizes`：班级 → 班级人数（需维护；超星接口没有人数字段）
- `defaults`：安全/卫生/设备默认值
- `browser`：受控 Chrome 的调试端口 `cdpPort`（默认 9333）；`chromePath`（不填自动探测 Chrome/Edge）；`userDataDir`（不填默认 `~/.shixunshi-form/browser-profile`）；`playwrightPath`（不填用 skill 目录自带的 node_modules 或全局 playwright-core）

## 步骤 1：准备（只读，不提交）

```powershell
node "<skill 目录>\scripts\prepare.js" --teacher <工号> [--weeks 1-16]
```

- `--weeks` 写法：`1-16`、`1,2,3`、`1-8,10-16`，也可写“第1-16周”；必须都在表单“周次”选项内（默认 1-20 周）。
- 用户指定的周次与 config 默认不同时，一定要带 `--weeks`；提交前看摘要里的“周次”是否与用户要求一致，不一致就重跑。

按退出码处理：

- `0`：打印摘要（教师、学期、周次、记录数、已有/待提交数、按周分布），并写入 `state\<工号>\prepare.json`。进入步骤 2。
- `2` BAD_WEEKS：周次参数无法解析或不在表单选项里。按提示改正后重跑。
- `3` NEEDS_CHAOXING_LOGIN：浏览器已打开超星登录页并填好工号（学号/工号）。请用户自己在浏览器里输入学习通密码并点击登录（要统一认证/其他方式由用户自己在页面上完成），登录后重跑步骤 1。
- `4` ACCOUNT_SWITCH_REQUIRED：浏览器当前登录的是其他教师账号且自动切换失败。请用户在浏览器里退出并登录目标工号后重跑。
- `5` TERM_MISMATCH：超星当前学期与 `config.term` 不一致。让用户确认本学期表单链接，更新 config.json 的 `term`、`form.formUrl`、`form.listUrl` 后重跑。
- `6` DEDUPE_UNAVAILABLE：读不到 WPS“填写记录”（多半未登录 WPS 或页面改版）。请用户在浏览器登录 WPS（或打开 listUrl 确认），然后重跑；不要跳过查重直接提交。
- `7` MAPPING_ISSUES：列出未知教室 / 未配置人数的班级 / 不在选项里的节次。把这些补进 config.json（不确定的对应关系先问用户；人数必须由用户提供）后重跑。输出里的 `unknownRooms` 是超星教室原文。
- `9` NO_LESSONS：指定周次内没有课程，无需填报，直接告知用户。
- 其他非零：把错误原样告诉用户，不要自行改动数据重试。

## 步骤 2：向用户确认（必须）

把 prepare 摘要用中文告诉用户，至少包括：教师姓名与工号、学期、**周次范围**、待提交条数、按周分布。然后明确问“确认提交吗？”。只有用户明确同意才进入步骤 3。

用户如果要求改默认值（安全/卫生/设备）、改周次或只补部分：改 config.json（周次改 `weeks`，或用 `--weeks` 重跑 prepare），改完重跑步骤 1 再确认。

## 步骤 3：提交（有副作用，仅在用户确认后）

```powershell
node "<skill 目录>\scripts\submit.js" --teacher <工号>
```

- 提交的就是上一次 prepare 生成的 `state\<工号>\prepare.json` 里的记录（即上次指定的周次）；用户改了周次必须重跑 prepare。
- 逐条：进入表单（成功页点“再填一份”）→ 填 11 个字段 → 回读校验 → 提交并点“确认”→ 等提交成功页 → 记进度 `state\<工号>\submit_progress.json`。
- 中断后重跑会续跑；`prepare.json` 里已有的（WPS 已存在）记录不会重复提交。
- 失败时脚本在 `state\<工号>\` 下留 `err_*.png` 截图；把最后的日志和错误原样告诉用户。
- 完成后报告：本次提交数、累计数、是否还有剩余。

## 备注

- 查重依赖该浏览器 profile 在 WPS 表单的“填写记录”（我的答卷）；换浏览器或清 Cookie 会失去查重依据。
- 超星接口没有班级人数与表单教室正式名称：人数来自 `classSizes`，表单教室名来自 `roomMapping`；缺项必须停下来问用户，不要编造。
- 运行状态文件在 `state\<工号>\`：`prepare.json`、`submit_progress.json`、`err_*.png`。

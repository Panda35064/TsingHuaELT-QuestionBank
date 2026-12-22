# TsingHuaELT QuestionBank

配套 [TsingHuaELT-Workflow](https://github.com/Panda35064/TsingHuaELT-Workflow)（v0.6.0+）的静态云端题库仓库，按清华社英语在线全站统一教程 ID（`parentId`）组织答案索引。

> [!NOTE]
> 本仓库仅保存题目 ID、轻量指纹与客观/参考答案映射，**不包含**教材课文原文、图片、音频或任何个人账号信息。仅供脚本学习与技术研究交流使用。

## 目录结构

```text
index.json                 已收录教材索引（bookId → 书名 / 题数 / 更新时间）
banks/
  <bookId>.json            单本教程的答案索引（按 questionId 映射）
scripts/
  merge_bank.mjs           合并多份导出 JSON（自动拦截脏数据）并更新 index.json
  validate_bank.mjs        静态校验全库格式、随机词污染、隐私红线与索引一致性
.github/workflows/
  validate-bank.yml        Push / PR 自动 CI 校验工作流（无需重新编译主脚本）
```

## 如何补充 / 合并新教材题库

1. 在已刷完（或刷了大部分）的清华社课程学习页面，点击脚本面板「**导出题库**」，下载 `<bookId>.json`。
2. 克隆本仓库并运行合并脚本（可一次传入多个不同班级的导出文件自动去重取并集）：

```bash
node scripts/merge_bank.mjs path/to/2100147033769832449.json
```

3. 提交并推送（或发起 Pull Request），脚本客户端即可通过「题库模式」联网拉取该教程答案。

## 数据格式说明（`schemaVersion: 1`）

```json
{
  "schemaVersion": 1,
  "bookId": "2100147033769832449",
  "bookTitle": "新时代高职英语视听说智慧教程1",
  "questionBankId": 123,
  "bankVersion": "v1.0.0",
  "updatedAt": "2026-12-22",
  "questionCount": 505,
  "questions": {
    "60574": {
      "type": "choice_single",
      "answer": "MAfYhjYC",
      "hash": "396a5a4f",
      "verified": true
    }
  }
}
```

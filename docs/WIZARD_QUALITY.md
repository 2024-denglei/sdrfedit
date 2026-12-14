# 向导导出检查与人工审核

## 在界面上检查一个项目

1. 在 **Samples & Groups** 给两个样本分配不同的发育阶段。选好具体值后，可以在属性编辑器点击 **Lock AI edits for this field**。锁定作用于整列，仍可手动编辑。
2. 在 **Runs & Files** 关联原始文件。两个不同路径导出为同一文件名时，先解决名称冲突。一个文件按多个通道展开不算冲突。
3. 在 **Review & Create** 打开 **Sample and file mappings**，按样本名、混样成员、通道或文件名搜索。F 表示分级编号，T 表示技术重复编号。
4. 打开 **AI changes & evidence**，选择样本属性、文件映射或协议字段。展开已应用的操作，查看当时的前后值和随该操作提供的引用。若缺少直接引用，需要回到原始资料核对。点击 **Review in wizard** 回到对应步骤修改。
5. 通过 **Lock AI edits** 或 **Unlock AI edits** 控制后续 AI 写入。切换模板或调整样本数可能影响已锁定的字段，必要时先解锁。运行中若遇到锁定冲突，系统会停止本次写入，不要求模型尝试绕开锁定。
6. 点击 **Download review report** 下载包含校验状态、问题、模板、锁定项和已记录操作的 JSON。报告与 SDRF 分开保存。报告可能包含样本信息、引用片段和文件位置，请在分享前检查内容。创建表格或关闭向导之前保存报告。
7. 只有当前内容已通过导出一致性检查和后端完整校验，页面才会显示 **Ready to create SDRF**。有警告时仍应逐项复核。点击 **Show all** 展开八条以外的问题。

历史记录从本次功能上线后开始写入，随向导草稿保存。旧草稿不会补造证据。记录覆盖通过助手执行的样本属性、协议参数和映射变化，不是所有手工编辑或聊天内容的逐项日志。已有手动批准、拒绝和自动批次撤销入口保持可用。锁定和历史记录不写入标准 TSV。

混样按成员逐字段检查。所有成员的已知属性相同时可以保留共同值。发现差异时，只有模板允许且成员值齐全才输出 `pooled`，否则使用 `not available` 并交由模板检查。缺少成员时不猜测成员属性。模板不允许相应缺失值时，需重新审核，系统不会降低校验要求。

## 离线比较历史结果

在项目根目录运行以下命令。工具只读取已有文件，不下载论文、不请求模型、不向 PRIDE 提交内容。

```bash
python3 backend/scripts/compare_sdrf_batch.py \
  reports/pride-raw-eq5-first100-2026-09-26 \
  ../sdrf-annotated-datasets/datasets \
  reports/wizard-quality-review-2026-12-14
```

输入依次为批处理目录、按 PXD 编号分目录存放的参考集合、报告目录。重复执行会更新该报告目录下的 `comparison.csv` 和 `comparison.json`。CSV 用于筛选项目，JSON 保存差异明细。参考表缺失、存在多份参考表或文件和通道无法唯一对齐时保留跳过原因。

- 流程完成率用全部批次项目作分母，按原批次记录的 success 计数。
- 行按文件名与标记通道匹配。对 URL 中的文件名解码，通道接受纯文本和 NT 表达。文件范围不同时先核对缺少或额外的行。
- `same_source_pair_f1` 只比较共同文件和通道中，任意两行是否归到相同的来源。它不核对来源的真实身份，双方都没有同源行对时留空。
- `field_coverage` 是参考表中纳入比较的有值字段里，生成表也有值的比例。`field_agreement` 是这些双方都有值的字段中，去除首尾空白并忽略大小写后文本相同的比例。缺失、不可用和匿名占位符不作可判定的参考值。重复列按出现次序比较，不判断本体同义词。
- 社区表可能有错误，历史运行也可能读取过已有 SDRF。以上指标仅用于找差异。正式评估需要独立复核参考答案、隔离测试项目的已有 SDRF，并固定版本重跑。

## 复现测试

```bash
npm run test:wizard
node --test scripts/pride-batch-lib.test.mjs
(cd backend && .venv/bin/python -m pytest -q)
npm run build -- --configuration development --output-path /tmp/sdrf-quality-dev
node scripts/review-quality.browser-test.mjs
```

浏览器测试使用 Playwright 和 Chromium。可用 `PLAYWRIGHT_MODULE` 指向本地 Playwright 的 index.mjs，用 `PLAYWRIGHT_EXECUTABLE_PATH` 指向浏览器。测试通过 Angular 开发版调试接口设置合成样本，模拟外部服务，验证审核状态、映射搜索、引用、锁定、报告下载和自动注释最终检查。
